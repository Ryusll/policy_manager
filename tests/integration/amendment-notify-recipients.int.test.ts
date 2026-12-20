import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { api, createTenant, createPolicyWithArticle, waitForApi } from './helpers';
import { FakeLaw, requireRedis, type FakeVersion } from './lawgokr-seed';
import { dropLaws, seedVersions } from './evidence-seed';
import { sql } from './race';

/**
 * 개정 후보 알림 받는 사람·묶음 (T-159, SRS LAW-6a ②).
 *
 * 법제처 없이 돈다 — 가짜 법령의 판(A → B)을 캐시(Redis)에 심고 동기화를 그 법령만 돌린다. 판 B 는 제1조·제2조·제3조를 바꾼다.
 * 회사마다 규정의 '개정 알림 팀·개인' 설정이 다르다(아래 t). 알림은 받는 사람 id 로 DB 에서 읽는다 — 편집자·열람자까지 한 번에 본다.
 *
 * 막고 싶은 사고:
 * 1. 한 판에서 조항 여럿이 바뀌면 조항마다 알림이 가서 묻힌다(고치기 전의 모습 — 조항 30개면 30건)
 * 2. 규정에 정해 둔 알림 팀·개인을 보지 않고 관리자·편집자 전원에게 간다
 * 3. 후보 화면을 열 수 없는 직원에게 가거나, 지정한 사람이 직원뿐이라 아무도 받지 못한다
 * 4. 규정 설정에 든 다른 회사 사용자 id 로 그 회사 사람에게 우리 알림이 간다
 * 5. 확인 알림(T-240)과 합쳐지거나, 다시 돌릴 때 또 간다
 * 6. 알림 쓰기가 한 번 실패했다고 그 판의 알림이 빠지거나, 한 회사의 실패 때문에 다른 회사가 같은 판의 알림을 또 받는다
 */
const ymd = (offset: number) => new Date(Date.now() + 9 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
const PW = 'IntegrationTest!234';
const HEADSUP = '[법령 개정 · 확인 필요]';
const BASE_TEXT = '직원에게는 매년 15일의 연차휴가를 준다.';
const art = (no: string, title: string, body: string) => ({ no, title, body });
type Note = { tenantId: string; title: string; body: string; link: string | null };

describe('T-159 개정 후보 알림 받는 사람·묶음', () => {
  const law = new FakeLaw('알림묶음시험법');
  const body = (days: number) => `사용자는 근로자에게 ${days}일의 유급휴가를 주어야 한다.`;
  const A: FakeVersion = { mst: law.mst(1), promulgated: ymd(-200), promulgationNo: '301', effective: ymd(-190), articles: [art('1', '휴가', body(15)), art('2', '병가', body(10)), art('3', '경조', body(5)), art('70', '보칙', 'z1')] };
  const B: FakeVersion = { mst: law.mst(2), promulgated: ymd(-10), promulgationNo: '302', effective: ymd(30), articles: [art('1', '휴가', body(20)), art('2', '병가', body(12)), art('3', '경조', body(7)), art('70', '보칙', 'z1')] };

  type Tenant = Awaited<ReturnType<typeof createTenant>>;
  /**
   * one 설정 없음(조문 셋이 제1·2·3조에, 넷째 조문은 제2조에 추천만) · named 편집자를 개인으로 지정 · vonly 직원만 지정 ·
   * two 취업규칙은 팀(편집자 X)으로 지정, 복무규정은 지정 없음 · other 다른 회사(one) 관리자와 자기 편집자를 지정 · pf 연결 없음(동기화를 돌리는 플랫폼 관리자)
   */
  const t = {} as Record<'pf' | 'one' | 'named' | 'vonly' | 'two' | 'other', Tenant>;
  const u = {} as Record<'oneEditor' | 'oneViewer' | 'namedEditor' | 'vonlyEditor' | 'vonlyViewer' | 'twoX' | 'otherEditor', string>;
  const la: Record<string, string> = {};
  const lawIds: string[] = [];
  let lawId = '';
  let named = { policyId: '', chapterId: '' };

  const admin = (k: keyof typeof t) => t[k].user.id as string;
  const run = async () => {
    const res = await api('/platform-admin/law-sync/run', { method: 'POST', token: t.pf.token, json: { lawId } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  /** 그 사람의 법령 개정 알림 전부 — 후보 알림과 확인 알림(T-240)이 함께 든다 */
  const notes = (userId: string) =>
    JSON.parse(
      sql(`SELECT coalesce(jsonb_agg(jsonb_build_object('tenantId', tenant_id, 'title', title, 'body', body, 'link', link) ORDER BY created_at, title), '[]'::jsonb)
             FROM user_notifications WHERE user_id='${userId}' AND kind='law_amendment';`),
    ) as Note[];
  /** 동기화 끝의 후보 알림 — 제목 머리 `[법령 개정] 법령명`, 이동은 법령 화면 */
  const candidateNotes = (userId: string) => notes(userId).filter((n) => n.title.startsWith(`[법령 개정] ${law.name}`));
  const head = (n: Note) => n.body.split('\n').slice(0, 2);
  const eventOf = (nodeKey: string, v: FakeVersion = B) =>
    sql(`SELECT e.id FROM law_change_events e JOIN law_versions lv ON lv.id = e.law_version_id WHERE lv.law_id='${lawId}' AND lv.mst='${v.mst}' AND e.node_key='${nodeKey}';`);
  /** 그 법령의 후보 알림 수 — 모든 회사·사람을 합쳐 */
  const sentTotal = () => sql(`SELECT count(*) FROM user_notifications WHERE link LIKE '/laws/${lawId}?change=%' AND title NOT LIKE '${HEADSUP}%';`);
  /** 그 법령의 변경으로 만든 후보 수 — 모든 회사를 합쳐 */
  const candidateCount = () => sql(`SELECT count(*) FROM amendment_candidates c JOIN law_change_events e ON e.id = c.change_event_id WHERE e.law_id='${lawId}';`);
  /** 그 법령의 처리하지 않은 변경 — '공포번호:조항' 을 판 순서로 */
  const unprocessed = () =>
    sql(`SELECT coalesce(string_agg(lv.promulgation_no || ':' || e.node_key, ',' ORDER BY lv.order_key, e.node_key), '') FROM law_change_events e JOIN law_versions lv ON lv.id = e.law_version_id WHERE e.law_id='${lawId}' AND e.amendments_processed_at IS NULL;`);
  /** 그 판의 후보 알림만 — 본문의 판 표기(공포번호)로 가른다 */
  const versionNotes = (userId: string, v: FakeVersion) => candidateNotes(userId).filter((n) => n.body.includes(`법률 제${v.promulgationNo}호`));

  /**
   * 시험용 트리거 — 한 판의 일부만 실패하는 경우를 실제 DB 로 만든다(이 시험의 회사·법령에만 걸린다). 끝나면 지운다.
   * 순번(sequence)은 트랜잭션이 되돌려져도 돌아가지 않으므로 '첫 번째 쓰기만 실패'를 만들 수 있다
   */
  const FAIL = { candidate: 't159_candidate_fail', notice: 't159_notice_fail', seq: 't159_notice_seq' };
  const dropFails = () =>
    sql(`DROP TRIGGER IF EXISTS ${FAIL.candidate} ON amendment_candidates; DROP FUNCTION IF EXISTS ${FAIL.candidate}();
         DROP TRIGGER IF EXISTS ${FAIL.notice} ON user_notifications; DROP FUNCTION IF EXISTS ${FAIL.notice}(); DROP SEQUENCE IF EXISTS ${FAIL.seq};`);
  /** 그 회사가 그 법령 조항의 변경으로 후보를 만들 때 실패한다 */
  const failCandidates = (tenantId: string, nodeKey: string) =>
    sql(`
      CREATE OR REPLACE FUNCTION ${FAIL.candidate}() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        IF NEW.tenant_id = '${tenantId}' AND EXISTS (SELECT 1 FROM law_change_events e WHERE e.id = NEW.change_event_id AND e.law_id = '${lawId}' AND e.node_key = '${nodeKey}') THEN
          RAISE EXCEPTION 't159 시험 — 후보 생성 실패';
        END IF;
        RETURN NEW;
      END $f$;
      DROP TRIGGER IF EXISTS ${FAIL.candidate} ON amendment_candidates;
      CREATE TRIGGER ${FAIL.candidate} BEFORE INSERT ON amendment_candidates FOR EACH ROW EXECUTE FUNCTION ${FAIL.candidate}();
    `);
  /** 이 법령의 후보 알림 쓰기 — once 회사는 첫 번째 쓰기만, always 회사는 늘 실패한다 */
  const failNotices = (o: { once: string; always: string }) =>
    sql(`
      DROP SEQUENCE IF EXISTS ${FAIL.seq};
      CREATE SEQUENCE ${FAIL.seq};
      CREATE OR REPLACE FUNCTION ${FAIL.notice}() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        IF NEW.title LIKE '[법령 개정] ${law.name}%' THEN
          IF NEW.tenant_id = '${o.always}' THEN
            RAISE EXCEPTION 't159 시험 — 알림 쓰기 실패(늘)';
          END IF;
          IF NEW.tenant_id = '${o.once}' THEN
            IF nextval('${FAIL.seq}') = 1 THEN
              RAISE EXCEPTION 't159 시험 — 알림 쓰기 실패(한 번)';
            END IF;
          END IF;
        END IF;
        RETURN NEW;
      END $f$;
      DROP TRIGGER IF EXISTS ${FAIL.notice} ON user_notifications;
      CREATE TRIGGER ${FAIL.notice} BEFORE INSERT ON user_notifications FOR EACH ROW EXECUTE FUNCTION ${FAIL.notice}();
    `);

  const addUser = async (k: keyof typeof t, role: 'editor' | 'viewer') => {
    const added = await api('/users', { method: 'POST', token: t[k].token, json: { email: `${role}-${t[k].slug}@example.test`, password: PW, name: role, role } });
    expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
    return added.body.id as string;
  };
  /** 시행 중인 본문을 심고 법령 조항에 연결한다 — 사람이 만든 연결은 확정이다 */
  const linkTo = async (k: keyof typeof t, articleId: string, lawNo: string) => {
    seedVersions(articleId, [[randomUUID(), 1, 'published', '2020-01-01', BASE_TEXT]]);
    const made = await api('/law-links', { method: 'POST', token: t[k].token, json: { lawArticleId: la[`${lawNo}//`], articleId, relationType: 'delegation', evidenceText: '연차휴가 일수' } });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
  };
  const addArticle = async (k: keyof typeof t, p: { policyId: string; chapterId: string }, number: number) => {
    const more = await api(`/policies/${p.policyId}/chapters/${p.chapterId}/articles`, { method: 'POST', token: t[k].token, json: { number, title: `조문 ${number}`, content: `${number} 본문` } });
    expect(more.status, JSON.stringify(more.body)).toBeLessThan(300);
    return more.body.id as string;
  };
  /** 규정 하나 — 조문마다 법령 조항 하나에 확정 연결 */
  const policyOf = async (k: keyof typeof t, title: string, lawNos: string[]) => {
    const made = await createPolicyWithArticle(t[k].token, `NR-${k}-${randomUUID().slice(0, 8)}`, title);
    const p = { policyId: made.policy.id as string, chapterId: made.chapter.id as string };
    await linkTo(k, made.article.id as string, lawNos[0]);
    for (const [i, no] of lawNos.slice(1).entries()) await linkTo(k, await addArticle(k, p, i + 2), no);
    return p;
  };
  /** 규정의 '개정 알림 팀·개인' — 화면과 같은 API 로 저장한다(사용자 id 는 검사하지 않는다) */
  const designate = async (k: keyof typeof t, policyId: string, userIds: string[], groupIds: string[] = []) => {
    const res = await api(`/policies/${policyId}`, { method: 'PUT', token: t[k].token, json: { revisionNotify: { enabled: true, userIds, groupIds } } });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  };

  beforeAll(async () => {
    await waitForApi();
    requireRedis();
    for (const k of ['pf', 'one', 'named', 'vonly', 'two', 'other'] as const) t[k] = await createTenant(`nr-${k}`);
    sql(`UPDATE users SET platform_role='global_admin' WHERE id='${admin('pf')}';`);
    u.oneEditor = await addUser('one', 'editor');
    u.oneViewer = await addUser('one', 'viewer');
    u.namedEditor = await addUser('named', 'editor');
    u.vonlyEditor = await addUser('vonly', 'editor');
    u.vonlyViewer = await addUser('vonly', 'viewer');
    u.twoX = await addUser('two', 'editor');
    u.otherEditor = await addUser('other', 'editor');

    law.seedAll([A, B]);
    const reg = await api('/laws', { method: 'POST', token: t.pf.token, json: { mst: A.mst } });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    lawId = reg.body.id;
    lawIds.push(lawId);
    for (const row of sql(`SELECT node_key || '|' || id FROM law_articles WHERE law_id='${lawId}';`).split('\n')) la[row.split('|')[0]] = row.split('|')[1];

    const one = await policyOf('one', '취업규칙', ['1', '2', '3']);
    // 넷째 조문은 제2조에 추천 연결만 — 확인 알림(T-240)의 대상이다
    const extra = await addArticle('one', one, 4);
    sql(`INSERT INTO law_links (id, tenant_id, law_article_id, article_id, relation_type, confirm_state, updated_at)
           VALUES ('${randomUUID()}', '${t.one.user.tenantId}', '${la['2//']}', '${extra}', 'citation', 'suggested', now());`);

    named = await policyOf('named', '복무규정', ['1']);
    await designate('named', named.policyId, [u.namedEditor]);
    await designate('vonly', (await policyOf('vonly', '인사규정', ['1'])).policyId, [u.vonlyViewer]);

    const team = await api('/notification-groups', { method: 'POST', token: t.two.token, json: { name: '노무팀', userIds: [u.twoX] } });
    expect(team.status, JSON.stringify(team.body)).toBeLessThan(300);
    await designate('two', (await policyOf('two', '취업규칙', ['1'])).policyId, [], [team.body.id as string]);
    await policyOf('two', '복무규정', ['2']);

    await designate('other', (await policyOf('other', '보안규정', ['3'])).policyId, [admin('one'), u.otherEditor]);
  }, 240_000);

  afterAll(() => {
    dropFails();
    dropLaws(lawIds);
    law.cleanup();
  });

  describe('동기화가 판 B(조항 셋)를 반영하면', () => {
    it('① 조항 셋이 바뀌어도 사람마다 1건 — 제목에 첫 조항과 나머지 수, 본문에 조문 수와 규정, 이동은 첫 변경', async () => {
      const res = await run();
      expect(res.results[0]).toMatchObject({ outcome: 'updated', toMst: B.mst, events: 3 });
      expect(res.amendments).toMatchObject({ failed: 0 });
      expect(sql(`SELECT count(*) FROM amendment_candidates WHERE tenant_id='${t.one.user.tenantId}';`)).toBe('3');
      for (const userId of [admin('one'), u.oneEditor]) {
        const mine = candidateNotes(userId);
        expect(mine.map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제1조 외 2개 조항`]);
        expect(mine[0].link).toBe(`/laws/${lawId}?change=${eventOf('1//')}`);
        expect(head(mine[0])).toEqual(['우리 조문 3곳에 개정 후보를 만들었습니다.', '규정: 취업규칙']);
        expect(mine[0].body).toContain(`법률 제${B.promulgationNo}호`);
      }
      expect(notes(u.oneViewer)).toEqual([]);
      // 알림 목록 API 로도 한 건이다
      const seen = ((await api('/notifications', { token: t.one.token })).body as Array<{ kind: string; title: string }>).filter((n) => n.kind === 'law_amendment' && !n.title.startsWith(HEADSUP));
      expect(seen).toHaveLength(1);
    });

    it('② 개인을 지정한 규정 — 지정된 편집자만 받고 관리자는 받지 않는다', () => {
      expect(candidateNotes(u.namedEditor).map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제1조`]);
      expect(notes(admin('named'))).toEqual([]);
    });

    it('③ 지정한 사람이 직원(열람자)뿐이면 관리자·편집자 전원이 받는다 — 직원은 받지 않는다', () => {
      expect(candidateNotes(admin('vonly'))).toHaveLength(1);
      expect(candidateNotes(u.vonlyEditor)).toHaveLength(1);
      expect(notes(u.vonlyViewer)).toEqual([]);
    });

    it('④ 취업규칙은 팀으로 지정, 복무규정은 지정 없음 — 팀의 X 는 둘 다, 관리자 Y 는 복무규정만 센다', () => {
      const [x, y] = [candidateNotes(u.twoX), candidateNotes(admin('two'))];
      expect(x.map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제1조 외 1개 조항`]);
      expect(head(x[0])).toEqual(['우리 조문 2곳에 개정 후보를 만들었습니다.', '규정 2개: 복무규정, 취업규칙']);
      expect(y.map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제2조`]);
      expect(head(y[0])).toEqual(['우리 조문 1곳에 개정 후보를 만들었습니다.', '규정: 복무규정']);
      // 이동은 자기 몫 후보가 있는 첫 변경이다 — Y 에게 제1조(취업규칙 몫)를 펼쳐 보이지 않는다
      expect(y[0].link).toBe(`/laws/${lawId}?change=${eventOf('2//')}`);
    });

    it('⑤ 다른 회사 사용자 id 를 지정해도 그 사람에게 가지 않는다 — 연결이 없는 회사는 아무것도 받지 않는다', () => {
      // other 의 지정: one 의 관리자(다른 회사)와 자기 편집자 → 편집자만. 관리자는 지정되지 않아 받지 않는다
      expect(candidateNotes(u.otherEditor).map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제3조`]);
      expect(notes(admin('other'))).toEqual([]);
      // 알림의 회사와 받는 사람의 회사가 어긋난 행이 없다
      expect(sql(`SELECT count(*) FROM user_notifications n JOIN users r ON r.id = n.user_id WHERE n.link LIKE '/laws/${lawId}?change=%' AND r.tenant_id <> n.tenant_id;`)).toBe('0');
      expect(notes(admin('one')).every((n) => n.tenantId === t.one.user.tenantId)).toBe(true);
      expect(notes(admin('pf'))).toEqual([]);
    });

    it('⑧ 확인 알림(T-240)은 그대로 간다 — 같은 판에 확정 연결과 추천 연결이 함께 있으면 각각 1건', () => {
      for (const userId of [admin('one'), u.oneEditor]) {
        expect(notes(userId).map((n) => n.title).sort()).toEqual([`${HEADSUP} ${law.name}`, `[법령 개정] ${law.name} 제1조 외 2개 조항`]);
      }
      // 후보 알림은 사람마다 1건씩 — one 2 · named 1 · vonly 2 · two 2 · other 1
      expect(sentTotal()).toBe('8');
    });
  });

  describe('그 뒤', () => {
    it('⑥ 동기화를 다시 돌려도, 처리 표시가 지워져 같은 변경을 다시 처리해도 더 가지 않는다', async () => {
      const res = await run();
      expect(res.amendments).toMatchObject({ failed: 0 });
      expect(sentTotal()).toBe('8');
      expect(candidateNotes(admin('one'))).toHaveLength(1);
      // 판 B 의 변경 셋을 처리 전으로 되돌린다 — 다시 처리하지만 조문마다 이미 후보가 있어 새로 만든 것이 없고, 알릴 것도 없다
      const before = candidateCount();
      sql(`UPDATE law_change_events SET amendments_processed_at = NULL WHERE law_version_id = (SELECT id FROM law_versions WHERE law_id='${lawId}' AND mst='${B.mst}');`);
      expect(unprocessed()).toBe(`${B.promulgationNo}:1//,${B.promulgationNo}:2//,${B.promulgationNo}:3//`);
      const again = await run();
      expect(again.amendments).toMatchObject({ failed: 0 });
      expect(again.amendments.events).toBeGreaterThanOrEqual(3);
      expect(unprocessed()).toBe('');
      expect(candidateCount()).toBe(before);
      expect(sentTotal()).toBe('8');
    });

    it('⑦ 연결을 확정할 때의 묶음 알림도 같은 규칙 — 지정된 편집자만 받는다', async () => {
      // named 의 둘째 조문을 제2조에 연결한다 — 이미 반영된 판 B 의 제2조 개정으로 후보 1건이 그 자리에서 생긴다(T-149)
      await linkTo('named', await addArticle('named', named, 2), '2');
      const bundles = (userId: string) => notes(userId).filter((n) => n.link === '/amendments').map((n) => n.title);
      expect(bundles(u.namedEditor)).toEqual(['[법령 개정] 개정 후보 1건']);
      expect(bundles(admin('named'))).toEqual([]);
      expect(sentTotal()).toBe('8');
    });
  });

  describe('새 판 C(제1조·제2조·제3조) — 한 판의 일부가 실패할 때', () => {
    const C: FakeVersion = { mst: law.mst(3), promulgated: ymd(-3), promulgationNo: '303', effective: ymd(60), articles: [art('1', '휴가', body(25)), art('2', '병가', body(14)), art('3', '경조', body(9)), art('70', '보칙', 'z1')] };
    const tenantId = (k: keyof typeof t) => t[k].user.tenantId as string;

    it('⑨ 알림 쓰기가 한 번 실패해도 그 자리에서 다시 써서 사람마다 1건이다 — 실패로 세지 않는다', async () => {
      law.seedAll([A, B, C]);
      // two 는 제2조의 후보 생성이 실패하고, one 은 후보 알림의 첫 번째 쓰기만, other 는 후보 알림 쓰기가 늘 실패한다
      failCandidates(tenantId('two'), '2//');
      failNotices({ once: tenantId('one'), always: tenantId('other') });
      // 트리거는 이 동기화 한 번에만 건다 — 단언이 실패해도 남지 않게 여기서 바로 지운다
      const { res, writes } = await (async () => {
        try {
          const body = await run();
          return { res: body, writes: sql(`SELECT last_value FROM ${FAIL.seq};`) };
        } finally {
          dropFails();
        }
      })();
      expect(res.results[0]).toMatchObject({ outcome: 'updated', toMst: C.mst, events: 3 });
      // one 의 알림 행을 쓰려 한 횟수 — 1 은 실패한 첫 쓰기, 2·3 은 다시 쓴 두 행(관리자·편집자)
      expect(writes).toBe('3');
      // 실패는 둘로 갈라 센다 — two 의 후보 생성(제2조)은 다음 실행이 다시 처리하는 실패(failed), other 의 알림 쓰기(두 번 다)는
      // 다시 가지 않는 알림 실패(noticeFailed, 회사·판마다 1). one 의 알림은 다시 써서 갔으므로 어디에도 세지 않는다
      expect(res.amendments).toMatchObject({ failed: 1, noticeFailed: 1 });
      for (const userId of [admin('one'), u.oneEditor]) {
        const mine = versionNotes(userId, C);
        expect(mine.map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제1조 외 2개 조항`]);
        expect(mine[0].link).toBe(`/laws/${lawId}?change=${eventOf('1//', C)}`);
        expect(head(mine[0])).toEqual(['우리 조문 3곳에 개정 후보를 만들었습니다.', '규정: 취업규칙']);
      }
      // 판 B 의 알림은 그대로 한 건씩이다
      expect(versionNotes(admin('one'), B)).toHaveLength(1);
    });

    it('⑩ 알림을 두 번 다 쓰지 못한 회사 — 알림 실패로 따로 세고, 후보는 남고 변경은 처리된 것으로 남는다', () => {
      expect(versionNotes(u.otherEditor, C)).toEqual([]);
      // 후보는 판 B 와 판 C 의 제3조로 하나씩 — 개정 후보 목록·배너·배지에는 보인다
      expect(sql(`SELECT count(*) FROM amendment_candidates WHERE tenant_id='${tenantId('other')}';`)).toBe('2');
      expect(sql(`SELECT amendments_processed_at IS NOT NULL FROM law_change_events WHERE id='${eventOf('3//', C)}';`)).toBe('t');
    });

    it('⑪ 한 회사의 한 변경이 실패한 판 — 그 회사는 만든 것만 담아 받고, 실패한 변경만 처리 전으로 남는다', () => {
      // two: 취업규칙(팀 X 지정)의 제1조는 만들었고, 복무규정(지정 없음)의 제2조는 실패했다
      const x = versionNotes(u.twoX, C);
      expect(x.map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제1조`]);
      expect(head(x[0])).toEqual(['우리 조문 1곳에 개정 후보를 만들었습니다.', '규정: 취업규칙']);
      expect(versionNotes(admin('two'), C)).toEqual([]);
      expect(unprocessed()).toBe(`${C.promulgationNo}:2//`);
      // 다른 회사는 제2조까지 다 받았다 — named 는 ⑦ 에서 제2조에 연결한 조문까지 한 건에
      expect(versionNotes(u.namedEditor, C).map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제1조 외 1개 조항`]);
      expect(versionNotes(admin('named'), C)).toEqual([]);
      // one 2 · named 1 · vonly 2 · two 1(X) · other 0 — 판 B 의 8건에 더해
      expect(sentTotal()).toBe('14');
    });

    it('⑫ 다음 동기화가 실패한 변경을 마저 처리하면 새로 만든 후보만 담은 알림이 한 번 더 간다 — 다른 회사는 또 받지 않는다', async () => {
      const res = await run();
      expect(res.amendments).toMatchObject({ failed: 0, noticeFailed: 0 });
      expect(unprocessed()).toBe('');
      // X 는 같은 판으로 두 번째 알림을 받는다 — 이번에 만든 복무규정의 제2조만 담겼다. 관리자 Y 는 이 판의 첫 알림이다
      const [x, y] = [versionNotes(u.twoX, C), versionNotes(admin('two'), C)];
      expect(x.map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제1조`, `[법령 개정] ${law.name} 제2조`]);
      expect(head(x[1])).toEqual(['우리 조문 1곳에 개정 후보를 만들었습니다.', '규정: 복무규정']);
      expect(x[1].link).toBe(`/laws/${lawId}?change=${eventOf('2//', C)}`);
      expect(y.map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제2조`]);
      // 같은 변경(제2조)을 다시 처리한 one·named 는 이미 후보가 있어 또 받지 않는다
      expect(versionNotes(admin('one'), C)).toHaveLength(1);
      expect(versionNotes(u.oneEditor, C)).toHaveLength(1);
      expect(versionNotes(u.namedEditor, C)).toHaveLength(1);
      expect(sentTotal()).toBe('16');
      // 한 번 더 돌려도 그대로다
      expect((await run()).amendments).toMatchObject({ failed: 0 });
      expect(sentTotal()).toBe('16');
    });
  });
});
