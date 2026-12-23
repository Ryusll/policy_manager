import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import { api, createTenant, createPolicyWithArticle, login, waitForApi } from './helpers';
import { FakeLaw, requireRedis, type FakeVersion } from './lawgokr-seed';
import { dropLaws, seedVersions } from './evidence-seed';
import { sleepTrigger, sql, waitForBlockedBy, waitForSleep } from './race';
import { mapLawDetail } from '../../apps/api/src/lawgokr/lawgokr.mapper';
import { lawDetailCacheKey } from '../../apps/api/src/lawgokr/lawgokr-cache-keys';

/**
 * 확정 전 연결이 걸린 법령 개정 알림 (T-240, SRS LAW-30).
 *
 * 법제처 없이 돈다 — 가짜 법령의 판(A → B → C)을 캐시(Redis)에 심고 동기화를 그 법령만 돌린다. 판 B 는 제1조·제2조·제60조제1항을,
 * 판 C 는 제2조를 바꾼다. 추천 연결과 언급(law_mentions)은 SQL 로 심는다 — 찾기(자동 추천)에 기대지 않는다.
 *
 * 막고 싶은 사고:
 * 1. 확정 연결이 없는 회사는 법령이 바뀌어도 아무 알림을 받지 못한다(고치기 전의 모습)
 * 2. 조항마다 알림이 가서 한 판에 여러 건이 쌓이거나, 동기화를 다시 돌릴 때·겹쳐 돌 때 또 간다
 * 3. 다른 회사의 연결·언급, 반려한 연결이 수에 섞인다
 * 4. 확인 알림을 보내면서 후보까지 만든다(후보는 확정 연결에서만 — ADR-0021)
 */
const ymd = (offset: number) => new Date(Date.now() + 9 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
const PW = 'IntegrationTest!234';
const TAG = '[법령 개정 · 확인 필요]';
const CONFIRM_LINE = '확정해야 개정 후보가 만들어집니다.';
const art = (no: string, title: string, body: string) => ({ no, title, body });

/** FakeLaw 는 조 단위 본문만 만든다 — 항이 둘인 제60조를 더한 본문으로 그 판의 캐시를 다시 쓴다(키는 seedAll 이 적어 둬 cleanup 이 지운다) */
function seedWithClauses(law: FakeLaw, v: FakeVersion, clauses: [string, string]) {
  const jo = (v.articles ?? []).map((a) => ({ 조문번호: a.no, 조문여부: '조문', 조문제목: a.title, 조문내용: `제${a.no}조(${a.title}) ${a.body}` }));
  const jo60 = { 조문번호: '60', 조문여부: '조문', 조문제목: '연차 유급휴가', 조문내용: '제60조(연차 유급휴가)', 항: clauses.map((c, i) => ({ 항번호: '①②'[i], 항내용: `${'①②'[i]} ${c}` })) };
  const detail = {
    기본정보: { 법령ID: law.lawId, 법령명_한글: law.name, 법종구분: { content: '법률' }, 공포일자: v.promulgated, 공포번호: v.promulgationNo, 시행일자: v.effective, 제개정구분: '일부개정' },
    조문: { 조문단위: [...jo, jo60] },
  };
  const out = execFileSync('docker', ['compose', 'exec', '-T', 'redis', 'redis-cli', '-x', 'SETEX', lawDetailCacheKey(v.mst), '3600'], {
    input: JSON.stringify(mapLawDetail(detail, v.mst)),
    encoding: 'utf8',
  }).trim();
  if (out !== 'OK') throw new Error(`캐시 심기 실패(${v.mst}): ${out}`);
}

describe('T-240 확정 전 연결이 걸린 법령 개정 알림', () => {
  const law = new FakeLaw('확인알림시험법');
  const P1 = '사용자는 1년간 80퍼센트 이상 출근한 근로자에게 15일의 유급휴가를 주어야 한다.';
  const P2 = '계속 근로 1년 미만이면 1개월 개근 시 1일의 유급휴가를 준다.';
  const A: FakeVersion = { mst: law.mst(1), promulgated: ymd(-200), promulgationNo: '201', effective: ymd(-190), articles: [art('1', '목적', 'a1'), art('2', '휴가', '사용자는 근로자에게 15일의 유급휴가를 주어야 한다.'), art('70', '보칙', 'c1')] };
  const B: FakeVersion = { mst: law.mst(2), promulgated: ymd(-10), promulgationNo: '202', effective: ymd(30), articles: [art('1', '목적', 'a2'), art('2', '휴가', '사용자는 근로자에게 20일의 유급휴가를 주어야 한다.'), art('70', '보칙', 'c1')] };
  const C: FakeVersion = { mst: law.mst(3), promulgated: ymd(-3), promulgationNo: '203', effective: ymd(60), articles: [art('1', '목적', 'a2'), art('2', '휴가', '사용자는 근로자에게 25일의 유급휴가를 주어야 한다.'), art('70', '보칙', 'c1')] };
  const CLAUSES: Record<string, [string, string]> = { [A.mst]: [P1, P2], [B.mst]: [P1.replace('15일', '16일'), P2], [C.mst]: [P1.replace('15일', '16일'), P2] };
  const seed = (versions: FakeVersion[]) => {
    law.seedAll(versions);
    for (const v of versions) seedWithClauses(law, v, CLAUSES[v.mst]);
  };

  type Tenant = Awaited<ReturnType<typeof createTenant>>;
  /** S 추천만 · M 언급만 · B 둘 다 · N 닿지 않는 추천 · R 반려와 남의 조문을 가리키는 잘못된 행 · C 확정 + 추천 · D 확정만 */
  const t = {} as Record<'pf' | 'S' | 'M' | 'B' | 'N' | 'R' | 'C' | 'D', Tenant>;
  const a = {} as Record<'s1' | 'm1' | 'm2' | 'b1' | 'b2' | 'n1' | 'r1' | 'c1' | 'c2' | 'd1', string>;
  const la: Record<string, string> = {};
  const lawIds: string[] = [];
  let lawId = '';
  let editorToken = '';
  let viewerToken = '';
  let sLink = '';

  const run = async () => {
    const res = await api('/platform-admin/law-sync/run', { method: 'POST', token: t.pf.token, json: { lawId } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const lawNotes = async (token: string) =>
    ((await api('/notifications', { token })).body as Array<{ kind: string; title: string; body: string; link: string }>).filter((n) => n.kind === 'law_amendment');
  const headsUps = async (token: string) => (await lawNotes(token)).filter((n) => n.title.startsWith(TAG));
  /** 그 판의 변경 id — 조항(nodeKey)으로 */
  const eventOf = (v: FakeVersion, nodeKey: string) =>
    sql(`SELECT e.id FROM law_change_events e JOIN law_versions lv ON lv.id = e.law_version_id WHERE lv.law_id='${lawId}' AND lv.mst='${v.mst}' AND e.node_key='${nodeKey}';`);
  /** 그 법령의 확인 알림 수 — 모든 회사·사람을 합쳐 */
  const sentTotal = () => sql(`SELECT count(*) FROM user_notifications WHERE link LIKE '/laws/${lawId}?change=%' AND title LIKE '${TAG}%';`);
  const suggest = (tenant: Tenant, lawArticleId: string, articleId: string, state = 'suggested') => {
    const id = randomUUID();
    sql(`INSERT INTO law_links (id, tenant_id, law_article_id, article_id, relation_type, confirm_state, updated_at) VALUES ('${id}', '${tenant.user.tenantId}', '${lawArticleId}', '${articleId}', 'citation', '${state}', now());`);
    return id;
  };
  const mention = (tenant: Tenant, articleId: string) =>
    sql(`INSERT INTO law_mentions (id, tenant_id, article_id, law_id, evidence_text, updated_at) VALUES ('${randomUUID()}', '${tenant.user.tenantId}', '${articleId}', '${lawId}', '${law.name}에 준하여', now());`);

  beforeAll(async () => {
    await waitForApi();
    requireRedis();
    for (const k of ['pf', 'S', 'M', 'B', 'N', 'R', 'C', 'D'] as const) t[k] = await createTenant(`hu-${k.toLowerCase()}`);
    sql(`UPDATE users SET platform_role='global_admin' WHERE id='${t.pf.user.id}';`);

    seed([A, B]);
    const reg = await api('/laws', { method: 'POST', token: t.pf.token, json: { mst: A.mst } });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    lawId = reg.body.id;
    lawIds.push(lawId);
    for (const row of sql(`SELECT node_key || '|' || id FROM law_articles WHERE law_id='${lawId}';`).split('\n')) la[row.split('|')[0]] = row.split('|')[1];
    expect(Object.keys(la).sort()).toEqual(['1//', '2//', '60/1/', '60/2/', '60//', '70//'].sort());

    // 회사마다 규정 하나. 조문 하나가 따라오고, 필요한 회사는 하나 더 만든다
    const policyOf = async (k: keyof typeof t, title: string, second?: string) => {
      const made = await createPolicyWithArticle(t[k].token, `HU-${k}-${Date.now().toString(36)}`, title);
      if (!second) return [made.article.id as string];
      const more = await api(`/policies/${made.policy.id}/chapters/${made.chapter.id}/articles`, { method: 'POST', token: t[k].token, json: { number: 2, title: second, content: `${second} 본문` } });
      expect(more.status, JSON.stringify(more.body)).toBeLessThan(300);
      return [made.article.id as string, more.body.id as string];
    };
    [a.s1] = await policyOf('S', '취업규칙');
    [a.m1, a.m2] = await policyOf('M', '복무규정', '휴일');
    [a.b1, a.b2] = await policyOf('B', '인사규정', '휴가');
    [a.n1] = await policyOf('N', '취업규칙');
    [a.r1] = await policyOf('R', '취업규칙');
    [a.c1, a.c2] = await policyOf('C', '취업규칙', '정의');
    [a.d1] = await policyOf('D', '취업규칙');

    // S: 관리자 말고 편집자·열람자를 한 명씩
    for (const role of ['editor', 'viewer'] as const) {
      const email = `${role}-${t.S.slug}@example.test`;
      const added = await api('/users', { method: 'POST', token: t.S.token, json: { email, password: PW, name: role, role } });
      expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
      const token = (await login(email, PW, t.S.slug)).body.accessToken as string;
      if (role === 'editor') editorToken = token;
      else viewerToken = token;
    }

    sLink = suggest(t.S, la['2//'], a.s1); // S — 바뀌는 제2조에 추천
    mention(t.M, a.m1); // M — 조문 둘이 법령을 언급만
    mention(t.M, a.m2);
    suggest(t.B, la['60//'], a.b1); // B — 조 머리(제60조)에 추천: 항 개정이 위 조항 연결에 닿는다. 같은 조문의 언급은 겹쳐 세지 않는다
    mention(t.B, a.b1);
    mention(t.B, a.b2);
    suggest(t.N, la['70//'], a.n1); // N — 바뀌지 않는 제70조에만 추천
    suggest(t.R, la['2//'], a.r1, 'rejected'); // R — 반려한 연결, 그리고 R 이름으로 남의 조문을 가리키는 잘못된 연결·언급(T-41 의 모양)
    suggest(t.R, la['1//'], a.s1);
    suggest(t.R, la['70//'], a.m2); // M 의 언급 조문을 가리키는 R 의 행 — M 의 언급 수에서 그 조문이 빠지면 안 된다
    mention(t.R, a.m1);
    // C·D — 확정 연결(사람이 만든 연결은 확정이다)과 시행 중인 본문. C 는 다른 조문에 추천이 하나 남아 있다
    for (const [k, articleId] of [['C', a.c1], ['D', a.d1]] as const) {
      seedVersions(articleId, [[randomUUID(), 1, 'published', '2020-01-01', '직원에게는 매년 15일의 연차휴가를 준다.']]);
      const made = await api('/law-links', { method: 'POST', token: t[k].token, json: { lawArticleId: la['2//'], articleId, relationType: 'delegation', evidenceText: '연차휴가 일수' } });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
    }
    suggest(t.C, la['1//'], a.c2);
  }, 240_000);

  afterAll(() => {
    dropLaws(lawIds);
    law.cleanup();
  });

  describe('동기화가 판 B(변경 셋)를 반영하면', () => {
    it('이벤트 셋이 한 판으로 생기고, 확인 알림은 회사·판마다 1건 — 받는 사람 수만큼만 쌓인다', async () => {
      const res = await run();
      expect(res.results[0]).toMatchObject({ outcome: 'updated', toMst: B.mst, events: 3 });
      expect(res.amendments).toMatchObject({ failed: 0 });
      expect(res.amendments.headsUps).toBeGreaterThanOrEqual(4);
      expect(sql(`SELECT count(*) FROM law_change_events WHERE law_id='${lawId}' AND amendments_processed_at IS NULL;`)).toBe('0');
      // S 관리자·편집자, M, B, C 의 관리자 — 변경이 셋이어도 사람마다 한 건
      expect(sentTotal()).toBe('5');
    });

    it('① 추천 연결만 있는 회사 — 관리자·편집자가 1건씩, 제목에 법령명, 이동은 추천이 닿는 그 변경. ⑨ 열람자는 받지 않는다', async () => {
      for (const token of [t.S.token, editorToken]) {
        const notes = await lawNotes(token);
        expect(notes).toHaveLength(1);
        expect(notes[0].title).toBe(`${TAG} ${law.name}`);
        expect(notes[0].link).toBe(`/laws/${lawId}?change=${eventOf(B, '2//')}`);
        expect(notes[0].body).toContain('바뀐 조항에 추천 연결이 걸린 우리 조문 1곳: 취업규칙 제1조(목적)');
        expect(notes[0].body).toContain(`법률 제${B.promulgationNo}호`);
        expect(notes[0].body).toContain(CONFIRM_LINE);
        expect(notes[0].body).not.toContain('언급');
      }
      expect(await lawNotes(viewerToken)).toEqual([]);
      // 알림이 가리키는 변경을 법령 화면이 '확인 필요 1'로 보인다 — 같은 규칙으로 센다
      const rows = (await api(`/law-changes?lawId=${lawId}`, { token: t.S.token })).body as Array<{ id: string; impact: { suggested: number } }>;
      expect(rows.find((r) => r.id === eventOf(B, '2//'))?.impact.suggested).toBe(1);
    });

    it('② 법령만 언급한 회사 — 언급 조문 수가 적히고, 이동은 그 판의 첫 변경(법령 화면 목록의 맨 위)', async () => {
      const notes = await lawNotes(t.M.token);
      expect(notes).toHaveLength(1);
      expect(notes[0].body).toContain('이 법령을 조 번호 없이 언급한 우리 조문 2곳: 복무규정 제1조(목적), 복무규정 제2조(휴일)');
      expect(notes[0].body).toContain(`법령 조항에 연결하고 ${CONFIRM_LINE}`);
      expect(notes[0].body).not.toContain('추천');
      const rows = (await api(`/law-changes?lawId=${lawId}`, { token: t.M.token })).body as Array<{ id: string }>;
      expect(notes[0].link).toBe(`/laws/${lawId}?change=${rows[0].id}`);
      expect(rows[0].id).toBe(eventOf(B, '1//'));
    });

    it('③ 둘 다 있으면 1건에 두 수 — 조 머리 연결이 항 개정을 받고, 추천이 걸린 조문의 언급은 겹쳐 세지 않는다', async () => {
      const notes = await lawNotes(t.B.token);
      expect(notes).toHaveLength(1);
      expect(notes[0].body).toContain('바뀐 조항에 추천 연결이 걸린 우리 조문 1곳: 인사규정 제1조(목적)');
      expect(notes[0].body).toContain('이 법령을 조 번호 없이 언급한 우리 조문 1곳: 인사규정 제2조(휴가)');
      expect(notes[0].body).toContain(`연결을 ${CONFIRM_LINE}`);
      expect(notes[0].link).toBe(`/laws/${lawId}?change=${eventOf(B, '60/1/')}`);
    });

    it('④ 닿지 않는 조항의 추천만 있으면 받지 않는다. ⑤ 반려한 연결·남의 조문을 가리키는 연결·언급은 세지 않는다', async () => {
      expect(await lawNotes(t.N.token)).toEqual([]);
      expect(await lawNotes(t.R.token)).toEqual([]);
    });

    it('⑥ 확정 연결이 있는 회사는 후보 알림을 받고, 남은 추천이 있으면 확인 알림도 받는다 — 확정만 있으면 후보 알림뿐', async () => {
      const candidateTitle = `[법령 개정] ${law.name} 제2조`;
      const c = await lawNotes(t.C.token);
      expect(c.map((n) => n.title).sort()).toEqual([`${TAG} ${law.name}`, candidateTitle].sort());
      const headsUp = c.find((n) => n.title.startsWith(TAG))!;
      expect(headsUp.body).toContain('바뀐 조항에 추천 연결이 걸린 우리 조문 1곳: 취업규칙 제2조(정의)');
      expect(headsUp.link).toBe(`/laws/${lawId}?change=${eventOf(B, '1//')}`);
      expect((await lawNotes(t.D.token)).map((n) => n.title)).toEqual([candidateTitle]);
    });

    it('⑧ 확인 알림은 후보를 만들지 않는다 — 후보는 확정 연결이 있는 C·D 에만', () => {
      const count = (k: keyof typeof t) => sql(`SELECT count(*) FROM amendment_candidates WHERE tenant_id='${t[k].user.tenantId}';`);
      expect((['S', 'M', 'B', 'N', 'R'] as const).map(count)).toEqual(['0', '0', '0', '0', '0']);
      expect([count('C'), count('D')]).toEqual(['1', '1']);
    });
  });

  describe('⑦ 다시 처리해도 더 생기지 않는다', () => {
    it('동기화를 다시 돌려도, 첫 변경이 아닌 이벤트가 다시 처리돼도 그대로다', async () => {
      await run();
      expect(sentTotal()).toBe('5');
      // 처리 표시가 풀린 이벤트(실패로 남았던 것과 같은 모양)를 다음 실행이 다시 처리한다 — 판의 첫 변경이 아니라 알림은 없다
      sql(`UPDATE law_change_events SET amendments_processed_at = NULL WHERE id IN ('${eventOf(B, '2//')}', '${eventOf(B, '60/1/')}');`);
      const res = await run();
      expect(res.amendments).toMatchObject({ failed: 0 });
      expect(sql(`SELECT count(*) FROM law_change_events WHERE law_id='${lawId}' AND amendments_processed_at IS NULL;`)).toBe('0');
      expect(sentTotal()).toBe('5');
    });

    it('이미 처리된 변경으로는 보내지 않는다 — 처리 뒤에 생긴 추천 연결, 추천을 확정한 뒤의 따라잡기', async () => {
      suggest(t.N, la['2//'], a.n1);
      const confirmed = await api(`/law-links/${sLink}`, { method: 'PATCH', token: t.S.token, json: { confirmState: 'confirmed' } });
      expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
      await run();
      expect(await lawNotes(t.N.token)).toEqual([]);
      expect(await headsUps(t.S.token)).toHaveLength(1);
      expect(sentTotal()).toBe('5');
    });
  });

  describe('새 판 C(제2조) — 판마다 다시 1건, 겹쳐 돌아도 1건', () => {
    it('동기화 둘이 같은 이벤트를 함께 처리해도 한 번만 간다 — 처리 표시와 알림이 한 트랜잭션, 표시는 비어 있을 때만', async () => {
      seed([A, B, C]);
      // 앞 실행이 M 의 알림을 쓰다가(처리 표시를 쥔 채) 멈춘 사이 뒤 실행이 같은 이벤트를 처리하려 한다
      const drop = sleepTrigger('t240_hu', 'user_notifications', 'BEFORE', 'INSERT', `NEW.user_id = '${t.M.user.id}' AND NEW.title LIKE '${TAG}%'`, 3);
      try {
        const first = run();
        await waitForSleep('t240_hu');
        const second = run();
        await waitForBlockedBy('t240_hu');
        const [r1, r2] = await Promise.all([first, second]);
        expect(r1.results[0]).toMatchObject({ outcome: 'updated', toMst: C.mst, events: 1 });
        expect([r1.amendments.failed, r2.amendments.failed]).toEqual([0, 0]);
      } finally {
        drop();
      }
      const link = `/laws/${lawId}?change=${eventOf(C, '2//')}`;
      const forC = async (token: string) => (await headsUps(token)).filter((n) => n.link === link);
      // 언급은 조 번호가 없어 판마다 대상이다(M·B). N 은 그 사이 제2조에 추천이 생겼다. S 는 확정했으니 후보 쪽이다
      expect(await forC(t.M.token)).toHaveLength(1);
      expect(await forC(t.B.token)).toHaveLength(1);
      expect(await forC(t.N.token)).toHaveLength(1);
      expect(await forC(t.S.token)).toEqual([]);
      expect(await forC(t.C.token)).toEqual([]);
      expect(sql(`SELECT count(*) FROM user_notifications WHERE link = '${link}' AND title LIKE '${TAG}%';`)).toBe('3');
      expect(sentTotal()).toBe('8');
    }, 60_000);
  });
});
