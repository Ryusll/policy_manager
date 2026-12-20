import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { api, createTenant, waitForApi } from './helpers';
import { candidatesOf, dropSeededLaws, linksOf, seedEvents, seedLaw, seedPolicy, type SeededLaw, type SeededPolicy } from './law-bulk-seed';
import { sql } from './race';

/**
 * T-166 규정 단위 찾기 — 앞 조문에서 정한 줄임말, 그리고 가져오기 뒤 자동 찾기 (SRS LAW-26).
 *
 * 막고 싶은 사고:
 * 1. 제1조에서 `○○법(이하 "법"이라 한다)` 로 정하고 뒤 조문에서 '법 제2조'라고 쓴 인용을 놓친다 — 사내 규정에서 가장 흔한 모양이다
 * 2. 그렇게 이은 추천이 한꺼번에 확정된다(정의와 인용이 다른 조문에 있어 덜 확실하다), 다른 규정의 줄임말이 넘어온다,
 *    뒤 조문이 다시 정한 줄임말을 무시한다, 조문 하나만 훑으면 결과가 다르다
 * 3. 가져오기를 확정해도 추천이 생기지 않는다 — 또는 찾기가 실패했다고 가져오기가 실패한다, 찾기가 연결을 확정하거나 후보를 만든다
 * 4. 규정 여럿을 한 번에 가져오면 앞 규정의 줄임말이 뒤 규정으로 넘어간다
 * 5. 긴 공백이 든 조문 하나를 가져오면 저절로 도는 찾기가 몇 초씩 서버를 세운다 — 찾기는 요청을 받는 줄기에서 돈다(모든 회사가 멈춘다)
 */
const FIXTURE = join(__dirname, '..', 'fixtures', 'regulation-sample.pdf');
const IMPORT_TYPE = 'application/vnd.policy-import+json';

describe('T-166 앞 조문에서 정한 줄임말 · 가져오기 뒤 자동 찾기', () => {
  let t: Awaited<ReturnType<typeof createTenant>>;
  let tenantId = '';
  let N: SeededLaw; // 제1조가 '법'으로 줄여 부르는 법령
  let M: SeededLaw; // 제3조가 '법'을 다시 정하는 법령
  let P: SeededPolicy;
  let seq = 0;

  const post = (path: string, json: unknown) => api(path, { method: 'POST', token: t.token, json });
  const bodies = () => [
    `이 규정은 ${N.name}(이하 "법"이라 한다)에 따라 정한다.`,
    '연차휴가는 법 제2조에 따른다.',
    `주주총회는 ${M.name}(이하 "법"이라 한다) 제1조와 법 제3조를 따른다.`,
    '소집 절차는 법 제2조를 준용한다.',
  ];
  const uniq = (prefix: string) => `${prefix}-${Date.now().toString(36)}${(seq += 1)}`;
  const CARRIED = { rule: 'article', via: 'alias', explicit: false, carried: true };
  /** 조문의 연결을 '법령조항 id → 세부'로 */
  const found = (articleId: string) => Object.fromEntries(linksOf(tenantId, [articleId]).map((l) => [l.la, { detail: l.detail, conf: l.conf, state: l.state }]));
  const suggestedOf = async (policyId: string) => (await api(`/law-links/suggested?policyId=${policyId}`, { token: t.token })).body.suggestions as any[];
  /** 가져오기 뒤 찾기는 기다리지 않고 돈다 — 추천이 n 줄이 될 때까지 본다 */
  const waitForSuggestions = async (policyId: string, n: number) => {
    for (let i = 0; i < 50; i += 1) {
      const rows = await suggestedOf(policyId);
      if (rows.length >= n) return rows;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`가져온 규정 ${policyId} 에 추천이 ${n}줄 생기지 않았다`);
  };
  type ImportedArticle = { number: number; title: string; content: string };
  const importText = (code: string, articles?: ImportedArticle[]) =>
    api('/policies/import', {
      method: 'POST',
      token: t.token,
      headers: { 'Content-Type': IMPORT_TYPE },
      body: JSON.stringify({
        code,
        title: `가져온 규정 ${code}`,
        effectiveDate: '2024-01-01',
        chapters: [
          {
            number: 1,
            title: '',
            suppressHeader: true,
            articles: articles ?? [
              { number: 1, title: '목적', content: `이 규정은 ${N.name}(이하 "법"이라 한다) 제1조에 따라 정한다.` },
              { number: 2, title: '휴가', content: '연차휴가는 법 제2조에 따른다.' },
            ],
          },
        ],
        log: { sourceName: 'manual-import', parseProfile: 'korean', articleCount: articles?.length ?? 2 },
      }),
    });
  /** 다른 요청(/health)이 얼마나 기다리는지 — `ms` 동안 잇달아 보내 가장 오래 걸린 한 번 */
  const worstHealth = async (ms: number) => {
    let worst = 0;
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const started = Date.now();
      const res = await api('/health');
      expect(res.status).toBe(200);
      worst = Math.max(worst, Date.now() - started);
      await new Promise((r) => setTimeout(r, 20));
    }
    return worst;
  };

  beforeAll(async () => {
    await waitForApi();
    t = await createTenant('find-policy');
    tenantId = t.user.tenantId;
    // 규정을 여섯 넘게 만든다 — 스타터 상한(5건)에 걸리지 않게
    sql(`UPDATE tenants SET plan='enterprise' WHERE id='${tenantId}';`);
    N = seedLaw('줄임', 3);
    M = seedLaw('다시', 3);
    P = seedPolicy(tenantId, uniq('ALS'), '줄임말 규정', bodies());
    // 가져온 규정의 추천이 닿는 창 안 변경 — 찾기가 추천까지만 만드는지(후보를 만들지 않는지) 본다
    seedEvents(N, [['1/1/', 10], ['2/1/', 10]]);
  }, 120_000);

  afterAll(() => dropSeededLaws([N, M].filter(Boolean)));

  it('규정 전체 찾기 — 앞 조문의 줄임말을 뒤 조문에 잇고, 뒤 조문이 다시 정하면 그 뒤로는 새 뜻이다. 이은 추천은 명시 인용이 아니다', async () => {
    const res = await post('/law-links/suggest-policy', { policyId: P.policyId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ articles: 4, created: 4, scanned: 4, unregistered: [], truncated: false });
    const [, a2, a3, a4] = P.articleIds;
    // 제2조 '법 제2조' → 제1조가 정한 법령. 조문 안 줄임말(0.8)보다 낮은 신뢰도
    expect(found(a2)).toEqual({ [N.la['2//']]: { detail: CARRIED, conf: 0.7, state: 'suggested' } });
    // 제3조 — 이름 바로 뒤의 조는 명시 인용, 그 조문에서 정하고 쓴 줄임말은 넘어온 것이 아니다
    expect(found(a3)).toEqual({
      [M.la['1//']]: { detail: { rule: 'article', via: 'name', explicit: true }, conf: 0.9, state: 'suggested' },
      [M.la['3//']]: { detail: { rule: 'article', via: 'alias', explicit: false }, conf: 0.8, state: 'suggested' },
    });
    // 제4조 '법 제2조' → 제3조가 다시 정한 법령(제1조의 법령이 아니다)
    expect(found(a4)).toEqual({ [M.la['2//']]: { detail: CARRIED, conf: 0.7, state: 'suggested' } });
    const rows = res.body.suggestions as any[];
    expect(rows.map((s) => [s.articleOrder, s.lawName, s.lawArticleLabel, s.explicit])).toEqual([
      [2, N.name, '제2조', false],
      [3, M.name, '제1조', true],
      [3, M.name, '제3조', false],
      [4, M.name, '제2조', false],
    ]);
    expect(rows[3]).toMatchObject({ relationType: 'application', evidenceText: '법 제2조' });
    // 한꺼번에 확정할 수 있는 것은 이름을 적은 인용 하나뿐이다
    const preview = await post('/law-links/confirm-bulk/preview', { linkIds: rows.map((s) => s.id) });
    expect(preview.body).toMatchObject({ confirmable: 1, skipped: 3, skippedDetail: { notExplicit: 3, notSuggested: 0, notFound: 0 } });
  });

  it('다른 규정의 줄임말은 넘어오지 않는다 — 같은 회사의 규정이어도', async () => {
    const lone = seedPolicy(tenantId, uniq('LONE'), '줄임말 정의가 없는 규정', ['이 규정은 따로 정한다.', '연차휴가는 법 제2조에 따른다.']);
    const res = await post('/law-links/suggest-policy', { policyId: lone.policyId });
    expect(res.body).toMatchObject({ articles: 2, created: 0, scanned: 0, suggestions: [] });
    const one = await post('/law-links/suggest', { articleId: lone.articleIds[1] });
    expect(one.body).toMatchObject({ created: [], scanned: 0 });
    expect(linksOf(tenantId, lone.articleIds)).toEqual([]);
  });

  it('조문 하나만 훑어도 같은 규정의 앞 조문에서 정한 줄임말을 잇는다 — 규정 전체를 훑을 때와 같은 결과다', async () => {
    const fresh = seedPolicy(tenantId, uniq('ONE'), '조문 하나씩 훑는 규정', bodies());
    const [a1, a2, a3, a4] = fresh.articleIds;
    const second = await post('/law-links/suggest', { articleId: a2 });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.created.map((l: any) => [l.lawArticleId, l.suggestDetail, l.confidence])).toEqual([[N.la['2//'], CARRIED, 0.7]]);
    // 제4조 — 제3조의 재정의가 이긴다. 제3조를 훑지 않았어도 그 정의를 읽는다
    const fourth = await post('/law-links/suggest', { articleId: a4 });
    expect(fourth.body.created.map((l: any) => [l.lawArticleId, l.suggestDetail])).toEqual([[M.la['2//'], CARRIED]]);
    // 앞 조문이 없는 제1조는 그대로다(조 번호 없는 언급뿐)
    const first = await post('/law-links/suggest', { articleId: a1 });
    expect(first.body).toMatchObject({ created: [], scanned: 0, mentions: [{ lawId: N.id }] });
    expect(linksOf(tenantId, [a3])).toEqual([]);
  });

  it('텍스트 가져오기 뒤 저절로 찾는다 — 추천까지만 만들고(확정·후보 없음), 앞 조문의 줄임말도 잇는다', async () => {
    const res = await importText(uniq('IMP'));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const rows = await waitForSuggestions(res.body.id, 2);
    expect(rows.map((s) => [s.articleOrder, s.lawArticleId, s.explicit, s.suggestSource])).toEqual([
      [1, N.la['1//'], true, 'pattern'],
      [2, N.la['2//'], false, 'pattern'],
    ]);
    expect(rows[1].suggestDetail).toEqual(CARRIED);
    // 창 안 변경이 두 조항에 다 있어도 후보는 없다 — 확정은 사람이 한다
    expect(sql(`SELECT count(*) FROM law_links WHERE tenant_id='${tenantId}' AND confirm_state <> 'suggested';`)).toBe('0');
    expect(candidatesOf(tenantId)).toEqual([]);
  });

  it('긴 공백이 든 조문을 가져와도 저절로 도는 찾기가 다른 요청을 세우지 않는다 — 조문 하나 찾기도 금방 끝난다 (T-165 검토 반영)', async () => {
    // 예전 정규식 둘이 이 꼴에서 길이의 제곱으로 느려졌다: 줄임말 정의가 열리다 만 뒤의 긴 공백(공백 12,000자에 약 3초),
    // 두 법령 이름 사이의 긴 공백(공백 60,000자에 약 3.5초). 여기서는 30,000자·150,000자 — 그대로라면 수십 초 동안 서버가 멈춘다
    const res = await importText(uniq('LONG'), [
      { number: 1, title: '목적', content: `이 규정은 회사(이하 "${' '.repeat(30_000)}x 제1조에 따른다.` },
      { number: 2, title: '적용', content: `${N.name} 제1조${' '.repeat(150_000)}x ${M.name} 제2조에 따른다.` },
      { number: 3, title: '휴가', content: `연차휴가는 ${N.name} 제3조에 따른다.` },
    ]);
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(201);
    // 가져오기 응답 직후부터 찾기가 돈다 — 그동안 다른 요청이 기다린 시간. 느린 장비에서 흔들리지 않게 넉넉히 잡는다(고치기 전에는 수십 초)
    const worst = await worstHealth(3_000);
    console.log(`[T-165 긴 공백] 가져오기 뒤 /health 최대 지연 ${worst}ms`);
    expect(worst).toBeLessThan(2_000);
    // 찾기는 긴 조문 둘을 지나 셋째 조문의 인용까지 찾았다
    const rows = await waitForSuggestions(res.body.id, 3);
    expect(rows.map((s) => `${s.articleOrder} ${s.lawArticleId}`).sort()).toEqual([`2 ${N.la['1//']}`, `2 ${M.la['2//']}`, `3 ${N.la['3//']}`].sort());
    // 조문 하나 찾기 — 앞 조문(긴 공백)에 줄임말 정의가 있는지부터 읽고 이 조문을 훑는다
    const articleId = rows.find((s) => s.articleOrder === 2).articleId as string;
    const started = Date.now();
    let scanMs = 0;
    const scanning = post('/law-links/suggest', { articleId }).then((r) => {
      scanMs = Date.now() - started;
      return r;
    });
    const [one, during] = await Promise.all([scanning, worstHealth(500)]);
    console.log(`[T-165 긴 공백] 공백 150,000자 조문 찾기 ${scanMs}ms, 그동안 /health 최대 지연 ${during}ms`);
    expect(one.status, JSON.stringify(one.body).slice(0, 300)).toBe(201);
    expect(one.body).toMatchObject({ created: [], scanned: 2 });
    expect(during).toBeLessThan(2_000);
    expect(scanMs).toBeLessThan(5_000);
  }, 120_000);

  it('가져온 뒤의 찾기가 실패해도 가져오기는 성공한다 — 규정은 저장되고, 나중에 규정 전체 찾기로 다시 돌릴 수 있다', async () => {
    // 이 회사의 연결 쓰기를 실패시킨다. 실패한 트랜잭션은 되돌려지므로, 시도했다는 흔적은 되돌려지지 않는 시퀀스로 남긴다
    sql(`
      CREATE SEQUENCE IF NOT EXISTS t166_find_fail_seq;
      CREATE OR REPLACE FUNCTION t166_find_fail() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        IF NEW.tenant_id = '${tenantId}' THEN
          PERFORM nextval('t166_find_fail_seq');
          RAISE EXCEPTION 'T-166 시험: 찾기 실패';
        END IF;
        RETURN NEW;
      END $f$;
      DROP TRIGGER IF EXISTS t166_find_fail ON law_links;
      CREATE TRIGGER t166_find_fail BEFORE INSERT ON law_links FOR EACH ROW EXECUTE FUNCTION t166_find_fail();
    `);
    let policyId: string;
    try {
      const res = await importText(uniq('IMPF'));
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      policyId = res.body.id;
      expect(res.body).toMatchObject({ articleCount: 2, published: 2 });
      // 찾기가 실제로 돌다가 실패했다
      for (let i = 0; i < 50 && sql(`SELECT is_called FROM t166_find_fail_seq;`) !== 't'; i += 1) await new Promise((r) => setTimeout(r, 200));
      expect(sql(`SELECT is_called FROM t166_find_fail_seq;`)).toBe('t');
    } finally {
      sql(`DROP TRIGGER IF EXISTS t166_find_fail ON law_links; DROP FUNCTION IF EXISTS t166_find_fail(); DROP SEQUENCE IF EXISTS t166_find_fail_seq;`);
    }
    expect(sql(`SELECT count(*) FROM articles a JOIN chapters c ON c.id = a.chapter_id WHERE c.policy_id='${policyId}';`)).toBe('2');
    expect(await suggestedOf(policyId)).toEqual([]);
    const again = await post('/law-links/suggest-policy', { policyId });
    expect(again.body).toMatchObject({ articles: 2, created: 2 });
  });

  it('원문(PDF) 가져오기를 확정해도 저절로 찾는다', async () => {
    const form = new FormData();
    form.append('file', new Blob([readFileSync(FIXTURE)], { type: 'application/pdf' }), '찾기 시험.pdf');
    let s = (await api('/regulation-parse/upload', { method: 'POST', token: t.token, body: form })).body;
    for (let i = 0; i < 30 && s.status === 'processing'; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
      s = (await api(`/regulation-parse/${s.id}`, { token: t.token })).body;
    }
    expect(s.status, JSON.stringify(s).slice(0, 300)).toBe('ready');
    const node = (articleNumber: string, articleTitle: string, content: string, sortOrder: number) => ({
      id: `n${sortOrder}`,
      articleNumber,
      articleTitle,
      content,
      parentId: null,
      depth: 0,
      pageNumber: null,
      sortOrder,
      children: [],
    });
    const roots = [node('L1', '목적', `이 규정은 ${N.name}(이하 "법"이라 한다) 제1조에 따라 정한다.`, 1), node('L2', '휴가', '연차휴가는 법 제3조에 따른다.', 2)];
    expect((await api(`/regulation-parse/${s.id}/tree`, { method: 'PATCH', token: t.token, json: { roots } })).status).toBe(200);
    const code = uniq('PDF');
    const res = await post(`/regulation-parse/${s.id}/commit`, { code, title: `확정 시험 ${code}`, effectiveDate: '2024-01-01' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.articleCount).toBe(2);
    const rows = await waitForSuggestions(res.body.policyId, 2);
    expect(rows.map((r) => [r.articleOrder, r.lawArticleId, r.explicit])).toEqual([
      [1, N.la['1//'], true],
      [2, N.la['3//'], false],
    ]);
    expect(candidatesOf(tenantId)).toEqual([]);
  }, 60_000);

  it('일괄 가져오기로 만든 규정들도 저절로 찾는다 — 규정마다 따로 훑어 앞 규정의 줄임말이 뒤 규정으로 넘어가지 않는다', async () => {
    const policy = (code: string, articles: [title: string, content: string][]) => ({
      code,
      title: `일괄 ${code}`,
      effectiveDate: '2024-01-01',
      articles: articles.map(([title, content], i) => ({ number: i + 1, title, content, publish: true })),
    });
    const res = await post('/admin/import/policies', {
      policies: [
        policy(uniq('BK'), [
          ['목적', `이 규정은 ${N.name}(이하 "법"이라 한다) 제1조에 따라 정한다.`],
          ['휴가', '연차휴가는 법 제2조에 따른다.'],
        ]),
        // 둘째 규정은 '법'을 정하지 않았다
        policy(uniq('BK'), [
          ['휴가', '연차휴가는 법 제2조에 따른다.'],
          ['절차', `${N.name} 제3조에 따른다.`],
        ]),
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const [first, second] = res.body.policyIds as string[];
    // 규정을 차례로 훑는다 — 둘째 규정의 추천이 보이면 첫째는 끝났다
    const later = await waitForSuggestions(second, 1);
    const earlier = await suggestedOf(first);
    expect(earlier.map((s) => [s.articleOrder, s.lawArticleId, s.explicit])).toEqual([
      [1, N.la['1//'], true],
      [2, N.la['2//'], false],
    ]);
    expect(earlier[1].suggestDetail).toEqual(CARRIED);
    expect(later.map((s) => [s.articleOrder, s.lawArticleId, s.explicit])).toEqual([[2, N.la['3//'], true]]);
    expect(sql(`SELECT count(*) FROM law_links WHERE tenant_id='${tenantId}' AND confirm_state <> 'suggested';`)).toBe('0');
    expect(candidatesOf(tenantId)).toEqual([]);
  });
});
