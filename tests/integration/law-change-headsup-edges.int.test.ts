import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'child_process';
import { randomUUID } from 'crypto';
import { api, createTenant, createPolicyWithArticle, waitForApi } from './helpers';
import { FakeLaw, requireRedis, type FakeVersion } from './lawgokr-seed';
import { art, dropLaws, seedVersions } from './evidence-seed';
import { sql } from './race';

/**
 * 확정 전 연결이 걸린 법령 개정 알림 (T-240, SRS LAW-30) — 검토에서 나온 경계. 가짜 법제처(캐시 심기)로 돈다.
 * 주 경로(추천만·언급만·둘 다·확정+추천·재실행·겹친 실행)는 law-change-headsup.int.test.ts 가 본다.
 *
 * 막고 싶은 사고:
 * 1. 법령을 언급한 조문에 그 법령의 바뀌지 않은 조항 연결이 함께 걸려 있다는 까닭으로 회사가 아무 알림도 못 받는다
 * 2. 알림 쓰기가 실패했는데 처리 표시만 남아 그 판의 알림이 영영 가지 않는다(또는 다음 실행에서 두 번 간다)
 * 3. 동기화 한 번이 판 둘을 반영했는데 알림이 한 건으로 뭉치거나 판마다 여러 건이 간다
 * 4. 법령 언급만 있는 법령을 다시 걸어(--rebaseline --reset) 같은 판의 확인 알림이 한 번 더 가고, 앞 알림은 지워진 변경을 가리킨다
 */
const ymd = (offset: number) => new Date(Date.now() + 9 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
const TAG = '[법령 개정 · 확인 필요]';
const MENTION_LINE = '이 법령을 조 번호 없이 언급한 우리 조문 1곳: 취업규칙 제1조(목적)';

const CLI = process.env.LAW_SYNC_CLI || 'docker compose exec -T api node dist/laws/law-sync.cli.js';
function cli(args: string): { code: number; out: string } {
  try {
    return { code: 0, out: execSync(`${CLI} ${args}`, { encoding: 'utf8', stdio: 'pipe' }) };
  } catch (e: any) {
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

type Tenant = Awaited<ReturnType<typeof createTenant>>;
type Note = { kind: string; title: string; body: string; link: string };

describe('T-240 확인 알림의 경계 (검토 반영)', () => {
  let pf: Tenant;
  const lawIds: string[] = [];
  const fakes: FakeLaw[] = [];
  const fake = (prefix: string) => {
    const f = new FakeLaw(prefix);
    fakes.push(f);
    return f;
  };

  const run = async (lawId: string) => {
    const res = await api('/platform-admin/law-sync/run', { method: 'POST', token: pf.token, json: { lawId } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as { results: Array<{ outcome: string; versions?: Array<{ events: number }> }>; amendments: { events: number; failed: number; headsUps: number } };
  };
  const headsUps = async (tenant: Tenant) =>
    ((await api('/notifications', { token: tenant.token })).body as Note[]).filter((n) => n.kind === 'law_amendment' && n.title.startsWith(TAG));
  const tenantOf = async (tag: string) => {
    const tenant = await createTenant(tag);
    const made = await createPolicyWithArticle(tenant.token, `HE-${tag}-${Date.now().toString(36)}`, '취업규칙');
    return { tenant, articleId: made.article.id as string };
  };
  const mention = (tenant: Tenant, articleId: string, lawId: string, lawName: string) =>
    sql(`INSERT INTO law_mentions (id, tenant_id, article_id, law_id, evidence_text, updated_at) VALUES ('${randomUUID()}', '${tenant.user.tenantId}', '${articleId}', '${lawId}', '${lawName}에 준하여', now());`);
  const lawArticles = (lawId: string) => {
    const la: Record<string, string> = {};
    for (const row of sql(`SELECT node_key || '|' || id FROM law_articles WHERE law_id='${lawId}';`).split('\n')) la[row.split('|')[0]] = row.split('|')[1];
    return la;
  };
  /** 그 법령의 처리하지 않은 변경 — '공포번호:조항' 을 판 순서로 */
  const unprocessed = (lawId: string) =>
    sql(`SELECT coalesce(string_agg(lv.promulgation_no || ':' || e.node_key, ',' ORDER BY lv.order_key, e.node_key), '') FROM law_change_events e JOIN law_versions lv ON lv.id = e.law_version_id WHERE e.law_id='${lawId}' AND e.amendments_processed_at IS NULL;`);
  const sentTotal = (lawId: string) => sql(`SELECT count(*) FROM user_notifications WHERE link LIKE '/laws/${lawId}?change=%' AND title LIKE '${TAG}%';`);
  const eventOf = (lawId: string, v: FakeVersion, nodeKey: string) =>
    sql(`SELECT e.id FROM law_change_events e JOIN law_versions lv ON lv.id = e.law_version_id WHERE lv.law_id='${lawId}' AND lv.mst='${v.mst}' AND e.node_key='${nodeKey}';`);

  /** 그 사람에게 가는 확인 알림 쓰기를 실패시키는 시험용 트리거 — 지우는 함수를 돌려준다 */
  const FAIL = 't240_headsup_fail';
  const dropFail = () => sql(`DROP TRIGGER IF EXISTS ${FAIL} ON user_notifications; DROP FUNCTION IF EXISTS ${FAIL}();`);
  const failNotice = (userId: string) => {
    sql(`
      CREATE OR REPLACE FUNCTION ${FAIL}() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        IF NEW.user_id = '${userId}' AND NEW.title LIKE '${TAG}%' THEN
          RAISE EXCEPTION 't240 시험 — 알림 쓰기 실패';
        END IF;
        RETURN NEW;
      END $f$;
      DROP TRIGGER IF EXISTS ${FAIL} ON user_notifications;
      CREATE TRIGGER ${FAIL} BEFORE INSERT ON user_notifications FOR EACH ROW EXECUTE FUNCTION ${FAIL}();
    `);
    return dropFail;
  };

  beforeAll(async () => {
    await waitForApi();
    requireRedis();
    pf = await createTenant('he-pf');
    sql(`UPDATE users SET platform_role='global_admin' WHERE id='${pf.user.id}';`);
  }, 90_000);

  afterAll(() => {
    dropFail();
    dropLaws(lawIds);
    for (const f of fakes) f.cleanup();
  });

  describe('한 실행이 판 둘(B: 제1조·제2조, C: 제2조)을 반영한다 — 알림 쓰기 실패, 한 조문의 언급과 연결', () => {
    const law = fake('확인알림경계법');
    const A: FakeVersion = { mst: law.mst(1), promulgated: ymd(-200), promulgationNo: '301', effective: ymd(-190), articles: [art('1', '목적', 'a1'), art('2', '휴가', '사용자는 근로자에게 15일의 유급휴가를 주어야 한다.'), art('70', '보칙', 'c1')] };
    const B: FakeVersion = { mst: law.mst(2), promulgated: ymd(-10), promulgationNo: '302', effective: ymd(30), articles: [art('1', '목적', 'a2'), art('2', '휴가', '사용자는 근로자에게 20일의 유급휴가를 주어야 한다.'), art('70', '보칙', 'c1')] };
    const C: FakeVersion = { mst: law.mst(3), promulgated: ymd(-3), promulgationNo: '303', effective: ymd(60), articles: [art('1', '목적', 'a2'), art('2', '휴가', '사용자는 근로자에게 25일의 유급휴가를 주어야 한다.'), art('70', '보칙', 'c1')] };
    /** W 언급만 · X 언급 + 바뀌지 않는 제70조 추천(같은 조문) · Y 언급 + 제70조 확정(같은 조문) · K 언급 + 바뀌는 제2조 확정(같은 조문) */
    const t = {} as Record<'W' | 'X' | 'Y' | 'K', Tenant>;
    let lawId = '';
    let second: Awaited<ReturnType<typeof run>>;

    beforeAll(async () => {
      law.seedAll([A, B, C]);
      const reg = await api('/laws', { method: 'POST', token: pf.token, json: { mst: A.mst } });
      expect(reg.status, JSON.stringify(reg.body)).toBe(200);
      lawId = reg.body.id;
      lawIds.push(lawId);
      const la = lawArticles(lawId);
      expect(Object.keys(la).sort()).toEqual(['1//', '2//', '70//']);

      const a = {} as Record<keyof typeof t, string>;
      for (const k of ['W', 'X', 'Y', 'K'] as const) {
        const made = await tenantOf(`he-${k.toLowerCase()}`);
        t[k] = made.tenant;
        a[k] = made.articleId;
        mention(t[k], a[k], lawId, law.name);
      }
      sql(`INSERT INTO law_links (id, tenant_id, law_article_id, article_id, relation_type, confirm_state, updated_at) VALUES ('${randomUUID()}', '${t.X.user.tenantId}', '${la['70//']}', '${a.X}', 'citation', 'suggested', now());`);
      // 사람이 만든 연결은 확정이다. K 는 후보가 만들어지게 시행 중인 본문을 둔다
      seedVersions(a.K, [[randomUUID(), 1, 'published', '2020-01-01', '직원에게는 매년 15일의 연차휴가를 준다.']]);
      for (const [k, key] of [['Y', '70//'], ['K', '2//']] as const) {
        const made = await api('/law-links', { method: 'POST', token: t[k].token, json: { lawArticleId: la[key], articleId: a[k], relationType: 'delegation', evidenceText: '연차휴가 일수' } });
        expect(made.status, JSON.stringify(made.body)).toBe(201);
      }
    }, 240_000);

    it('알림 쓰기가 실패한 실행 — 판마다 첫 변경만 미처리로 남고(표시가 되돌려진다) 아무도 확인 알림을 받지 않는다', async () => {
      const drop = failNotice(t.W.user.id);
      try {
        const res = await run(lawId);
        expect(res.results[0]).toMatchObject({ outcome: 'updated' });
        expect(res.results[0].versions?.map((v) => v.events)).toEqual([2, 1]);
        // 판 B 의 첫 변경(제1조)과 판 C 의 첫 변경(제2조) — 한 회사(W)의 쓰기 실패로 그 판의 알림 쓰기가 통째로 되돌려졌다
        expect(res.amendments).toMatchObject({ failed: 2, headsUps: 0 });
      } finally {
        drop();
      }
      expect(unprocessed(lawId)).toBe(`${B.promulgationNo}:1//,${C.promulgationNo}:2//`);
      expect(sentTotal(lawId)).toBe('0');
    });

    it('실패가 풀린 다음 실행 — 미뤄진 알림이 판마다 한 번씩만 간다', async () => {
      second = await run(lawId);
      expect(second.amendments).toMatchObject({ failed: 0 });
      expect(unprocessed(lawId)).toBe('');
      const notes = await headsUps(t.W);
      expect(notes).toHaveLength(2);
      const of = (v: FakeVersion) => notes.filter((n) => n.body.includes(`법률 제${v.promulgationNo}호`));
      // 언급뿐인 회사의 이동은 그 판의 첫 변경이다
      expect(of(B).map((n) => n.link)).toEqual([`/laws/${lawId}?change=${eventOf(lawId, B, '1//')}`]);
      expect(of(C).map((n) => n.link)).toEqual([`/laws/${lawId}?change=${eventOf(lawId, C, '2//')}`]);
      for (const n of notes) expect(n.body).toContain(MENTION_LINE);
    });

    it('언급한 조문에 바뀌지 않은 조항(제70조)의 연결이 함께 걸려 있어도 받는다 — 추천(X)이든 확정(Y)이든', async () => {
      for (const k of ['X', 'Y'] as const) {
        const notes = await headsUps(t[k]);
        expect(notes.map((n) => n.title), k).toEqual([`${TAG} ${law.name}`, `${TAG} ${law.name}`]);
        for (const n of notes) {
          expect(n.body, k).toContain(MENTION_LINE);
          expect(n.body, k).not.toContain('추천 연결');
        }
        expect(notes.map((n) => n.body.split('\n')[0]).sort(), k).toEqual([B, C].map((v) => expect.stringContaining(`법률 제${v.promulgationNo}호`)));
      }
      // W·X·Y 가 판마다 한 건 — K 는 없다
      expect(second.amendments.headsUps).toBe(6);
      expect(sentTotal(lawId)).toBe('6');
    });

    it('언급한 조문에 바뀐 조항(제2조)의 확정 연결이 걸려 있으면 확인 알림 없이 개정 후보로 간다', async () => {
      expect(await headsUps(t.K)).toEqual([]);
      const titles = ((await api('/notifications', { token: t.K.token })).body as Note[]).filter((n) => n.kind === 'law_amendment').map((n) => n.title);
      expect(titles).toContain(`[법령 개정] ${law.name} 제2조`);
      expect(Number(sql(`SELECT count(*) FROM amendment_candidates WHERE tenant_id='${t.K.user.tenantId}';`))).toBeGreaterThanOrEqual(1);
      // 확인 알림은 후보를 만들지 않는다
      expect((['W', 'X', 'Y'] as const).map((k) => sql(`SELECT count(*) FROM amendment_candidates WHERE tenant_id='${t[k].user.tenantId}';`))).toEqual(['0', '0', '0']);
    });

    it('다시 돌려도 더 가지 않는다', async () => {
      const res = await run(lawId);
      expect(res.amendments).toMatchObject({ failed: 0, headsUps: 0 });
      expect(sentTotal(lawId)).toBe('6');
    });
  });

  describe('다시 걸기(--rebaseline --reset) — 법령 언급만 있는 법령', () => {
    // law-base-version.int.test.ts 의 보정 사례와 같은 모양: S 로 등록돼 B 가 묻혔고 동기화가 T 까지 걸었다
    const FUTURE = '20991127';
    const law = fake('확인알림다시걸기법');
    const P: FakeVersion = { mst: law.mst(1), promulgated: '20250110', promulgationNo: '911', effective: '20250201', articles: [art('1', '휴가', '휴가는 2일로 한다.')] };
    const B: FakeVersion = { mst: law.mst(2), promulgated: '20250310', promulgationNo: '912', effective: FUTURE, articles: [art('1', '휴가', '휴가는 4일로 한다.')] };
    const S: FakeVersion = { mst: law.mst(3), promulgated: '20250410', promulgationNo: '913', effective: '20250501', articles: [art('1', '휴가', '휴가는 4일로 한다.')] };
    const T: FakeVersion = { mst: law.mst(4), promulgated: '20250610', promulgationNo: '914', effective: '20250701', articles: [art('1', '휴가', '휴가는 4일로 한다.'), art('2', '신설', '새 조문.')] };
    let w: Tenant;
    let lawId = '';
    const state = () => sql(`SELECT l.external_id || '|' || (SELECT count(*) FROM law_change_events e WHERE e.law_id = l.id) FROM laws l WHERE l.id='${lawId}';`);

    it('언급만 있는 회사가 동기화가 반영한 판(T)의 확인 알림을 1건 받는다', async () => {
      law.seedAll([P, S], S);
      const reg = await api('/laws', { method: 'POST', token: pf.token, json: { mst: S.mst } });
      expect(reg.status, JSON.stringify(reg.body)).toBe(200);
      lawId = reg.body.id;
      lawIds.push(lawId);
      expect(reg.body.externalId).toBe(S.mst);
      const made = await tenantOf('he-rb');
      w = made.tenant;
      mention(w, made.articleId, lawId, law.name);

      law.seedAll([P, B, S, T], T);
      const res = await run(lawId);
      expect(res.results[0], JSON.stringify(res.results[0])).toMatchObject({ outcome: 'updated' });
      expect(res.amendments).toMatchObject({ failed: 0, headsUps: 1 });
      const notes = await headsUps(w);
      expect(notes).toHaveLength(1);
      expect(notes[0].body).toContain(`법률 제${T.promulgationNo}호`);
      expect(state()).toBe(`${T.mst}|1`);
    });

    it('계획(--reset)부터 막힌다 — 까닭에 법령 언급 수가 적힌다', () => {
      const r = cli(`--rebaseline ${lawId} --reset`);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain('법령 언급 1건');
      expect(r.out).toContain('다시 걸지 않습니다');
    });

    it('적용(--reset --apply)도 아무것도 지우지 않는다 — 알림이 가리키는 변경이 그대로 있고, 다음 동기화가 같은 판의 알림을 또 보내지 않는다', async () => {
      const r = cli(`--rebaseline ${lawId} --reset --apply`);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain('법령 언급 1건');
      expect(state()).toBe(`${T.mst}|1`);

      const res = await run(lawId);
      expect(res.amendments).toMatchObject({ failed: 0, headsUps: 0 });
      const notes = await headsUps(w);
      expect(notes).toHaveLength(1);
      const eventId = notes[0].link.split('change=')[1];
      expect(sql(`SELECT count(*) FROM law_change_events WHERE id='${eventId}';`)).toBe('1');
    });
  });
});
