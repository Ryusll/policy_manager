import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { api, createTenant, createPolicyWithArticle, login, waitForApi } from './helpers';
import { requireRedis, type FakeLaw } from './lawgokr-seed';
import { sleepTrigger, sql, waitForSleep } from './race';
import { dropLaws, hangulName, quote, registerFakeLaw, seedVersions } from './evidence-seed';

/**
 * T-165 인용 찾기 보강 · T-156 시행 중인 판 읽기 (SRS LAW-25) — `POST /law-links/suggest` 통합.
 *
 * 막고 싶은 사고:
 * 1. 두 글자 제명('상법 제363조')·약칭·범위 인용을 놓치거나, 부모 법만 등록된 시행령 인용을 부모 법 조항에 잇는다
 * 2. 아직 승인되지 않은 초안의 인용으로 연결을 추천한다 — 시행 중인 판을 읽어야 한다(T-156)
 * 3. 조 번호 없는 언급(`law_mentions`)이 다시 훑을 때 쌓이거나 남는다. 같은 법령의 조 번호 인용이나 연결이 있다고 언급을 버려, 그
 *    법령의 다른 조항이 바뀔 때 알릴 길(T-240)이 사라진다. 사람이 연결을 직접 만들거나 지울 때 언급 행이 따라 바뀐다
 * 4. 다른 회사의 조문을 훑거나 다른 회사의 언급을 지운다, 열람자가 훑는다
 */
type Row = Parameters<typeof seedVersions>[1][number];

describe('T-165·T-156 법령 인용 찾기', () => {
  let t: Awaited<ReturnType<typeof createTenant>>;
  let o: Awaited<ReturnType<typeof createTenant>>;
  const lawIds: string[] = [];
  const fakes: FakeLaw[] = [];
  const L = { a: '', b: '', two: '' }; // 법령 id
  let la: Record<string, string> = {}; // 법령 A 의 조 번호 → 법령조항 id
  let twoLa: Record<string, string> = {};
  const P = { policy: '', chapter: '' };
  // 이름은 실행마다 다르다 — 묶음 DB 에 남은 다른 법령과 겹치지 않게. 두 글자 제명은 낱말이 되지 않는 음절로
  const nameA = hangulName('찾기');
  const abbrA = hangulName('줄임');
  const nameB = hangulName('언급');
  const two = `${['쀼', '뾰', '쮸', '뀨', '쓩', '쬬'][Date.now() % 6]}법`;
  const ghost = hangulName('없는').replace(/법$/, '진흥법');

  const post = (path: string, json?: unknown, token = t.token) => api(path, { method: 'POST', token, json });
  const scan = (articleId: string, token = t.token) => post('/law-links/suggest', { articleId }, token);
  const published = (content: string, id = randomUUID(), n = 1): Row => [id, n, 'published', '2024-01-01', content];
  const newArticle = async (number: number, rows: Row[], token = t.token, at = P) => {
    const res = await post(`/policies/${at.policy}/chapters/${at.chapter}/articles`, { number, title: `조문${number}`, content: '임시' }, token);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    seedVersions(res.body.id, rows);
    return res.body.id as string;
  };
  const linksOf = (articleId: string): { la: string; src: string; detail: any; state: string; rel: string; conf: number }[] =>
    JSON.parse(
      sql(`SELECT coalesce(json_agg(json_build_object('la', law_article_id, 'src', suggest_source, 'detail', suggest_detail, 'state', confirm_state,
             'rel', relation_type, 'conf', confidence) ORDER BY law_article_id), '[]') FROM law_links WHERE tenant_id='${t.user.tenantId}' AND article_id='${articleId}';`),
    );
  const mentionsOf = (articleId: string): { id: string; law: string; ev: string }[] =>
    JSON.parse(sql(`SELECT coalesce(json_agg(json_build_object('id', id, 'law', law_id, 'ev', evidence_text)), '[]') FROM law_mentions WHERE article_id='${articleId}';`));

  beforeAll(async () => {
    await waitForApi();
    t = await createTenant('lawfind');
    o = await createTenant('lawfind-o');
    requireRedis();
    const [a, b, short] = [await registerFakeLaw(t.token, '찾기시험법', 12), await registerFakeLaw(t.token, '언급시험법', 2), await registerFakeLaw(t.token, '두글자시험법', 5)];
    fakes.push(a.law, b.law, short.law);
    lawIds.push(a.lawId, b.lawId, short.lawId);
    Object.assign(L, { a: a.lawId, b: b.lawId, two: short.lawId });
    la = a.la;
    twoLa = short.la;
    sql(`UPDATE laws SET law_name='${nameA}', short_title='${abbrA}' WHERE id='${L.a}';
         UPDATE laws SET law_name='${nameB}' WHERE id='${L.b}';
         UPDATE laws SET law_name='${two}' WHERE id='${L.two}';`);
    const { policy, chapter } = await createPolicyWithArticle(t.token, `LF-${Date.now().toString(36)}`, '취업규칙');
    Object.assign(P, { policy: policy.id, chapter: chapter.id });
  }, 120_000);

  afterAll(() => {
    dropLaws(lawIds); // 언급은 법령을 지우면 함께 지워진다
    fakes.forEach((f) => f.cleanup());
  });

  describe('찾기 규칙이 추천 연결과 언급으로 저장된다', () => {
    let article = '';
    const version = randomUUID();
    const text = () =>
      [
        `주주총회 소집은 ${two} 제3조에 따라 통지한다.`,
        `연차휴가는 ${nameB}에 준하여 부여한다.`,
        `「${nameA}」 제5조부터 제7조까지와 ${abbrA} 제9조를 준용한다.`,
        `${nameA} 제10조는 적용하지 아니한다.`,
        `${nameA} 시행령 제2조와 ${ghost} 제1조에 따르고 「${ghost}」의 취지를 따른다.`,
      ].join(' ');

    it('두 글자 제명·범위·약칭·부정문·언급·미등록 법령 — 응답과 DB 의 suggest_source·suggest_detail (T-165)', async () => {
      article = await newArticle(2, [published(text(), version)]);
      const res = await scan(article);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(Object.keys(res.body).sort()).toEqual(['created', 'mentions', 'scanned', 'scannedVersion', 'unregistered']);
      expect(res.body.scanned).toBe(8); // 3조 / 5조 + 범위가 편 6·7조 + 9조 / 10조 / 미등록 시행령 2조·없는 법 1조
      expect(res.body.scannedVersion).toEqual({ id: version, versionNum: 1, basis: 'current' });
      expect(res.body.mentions).toEqual([{ lawId: L.b, lawName: nameB, evidenceText: `${nameB}에 준하여` }]);
      expect(res.body.unregistered).toEqual([
        { name: ghost, count: 2 },
        { name: `${nameA} 시행령`, count: 1 },
      ]);

      const by = new Map<string, any>(res.body.created.map((l: any) => [l.lawArticleId, l]));
      expect([...by.keys()].sort()).toEqual([twoLa['3'], la['5'], la['6'], la['7'], la['9'], la['10']].sort());
      // 부모 법만 등록된 시행령 인용은 부모 법 제2조에 잇지 않는다
      expect(by.has(la['2'])).toBe(false);
      expect(res.body.created.every((l: any) => l.confirmState === 'suggested' && l.suggestSource === 'pattern' && l.confirmMethod === null)).toBe(true);
      const want = (id: string, fields: Record<string, unknown>) => expect(by.get(id), id).toMatchObject(fields);
      want(twoLa['3'], { relationType: 'citation', confidence: 0.9, evidenceText: `${two} 제3조`, evidenceVersionId: version, evidenceFromBody: true, suggestDetail: { rule: 'article', via: 'name', explicit: true } });
      want(la['5'], { relationType: 'application', confidence: 0.9, evidenceText: `「${nameA}」 제5조`, suggestDetail: { rule: 'article', via: 'name', explicit: true } });
      for (const no of ['6', '7']) {
        want(la[no], { relationType: 'application', confidence: 0.7, evidenceText: `「${nameA}」 제5조부터 제7조까지`, suggestDetail: { rule: 'range', via: 'name', explicit: false } });
      }
      want(la['9'], { relationType: 'application', confidence: 0.9, evidenceText: `${abbrA} 제9조`, suggestDetail: { rule: 'article', via: 'abbr', explicit: true } });
      want(la['10'], { relationType: 'citation', confidence: 0.6, suggestDetail: { rule: 'article', via: 'name', explicit: false, negated: true } });

      const rows = linksOf(article);
      expect(rows).toHaveLength(6);
      expect(rows.every((r) => r.src === 'pattern' && r.state === 'suggested')).toBe(true);
      expect(rows.find((r) => r.la === la['6'])).toMatchObject({ detail: { rule: 'range', via: 'name', explicit: false }, rel: 'application', conf: 0.7 });
      expect(mentionsOf(article).map((m) => [m.law, m.ev])).toEqual([[L.b, `${nameB}에 준하여`]]);
    });

    it('다시 훑어도 이미 있는 연결은 — 반려한 것도 — 다시 만들지 않는다. 지운 연결만 다시 추천한다 (T-165)', async () => {
      const list = await api(`/law-links?articleId=${article}`, { token: t.token });
      const idOf = (lawArticleId: string) => list.body.find((l: any) => l.lawArticleId === lawArticleId).id as string;
      expect((await api(`/law-links/${idOf(la['5'])}`, { method: 'PATCH', token: t.token, json: { confirmState: 'rejected' } })).status).toBe(200);
      expect((await api(`/law-links/${idOf(twoLa['3'])}`, { method: 'DELETE', token: t.token })).status).toBe(200);
      const mentionId = mentionsOf(article)[0].id;

      const again = await scan(article);
      expect(again.status).toBe(201);
      expect(again.body.created.map((l: any) => l.lawArticleId)).toEqual([twoLa['3']]);
      expect(again.body.scanned).toBe(8);
      const rows = linksOf(article);
      expect(rows).toHaveLength(6);
      expect(rows.find((r) => r.la === la['5'])?.state).toBe('rejected');
      // 언급이 그대로면 다시 쓰지 않는다
      expect(again.body.mentions).toHaveLength(1);
      expect(mentionsOf(article).map((m) => m.id)).toEqual([mentionId]);
      expect((await scan(article)).body.created).toEqual([]);
    });
  });

  it('법령에서 사라진 조항은 추천하지 않는다 — 찾은 인용 수에는 센다 (T-165)', async () => {
    sql(`UPDATE law_articles SET deleted_at = now() WHERE id='${la['8']}';`);
    const article = await newArticle(13, [published(`「${nameA}」 제8조와 「${nameA}」 제9조에 따른다.`)]);
    const res = await scan(article);
    expect(res.body.created.map((l: any) => l.lawArticleId)).toEqual([la['9']]);
    expect(res.body.scanned).toBe(2);
  });

  describe('법령 단위 언급을 다시 쓴다', () => {
    it('다시 훑으면 그 조문의 언급을 지우고 새로 쓴다 — 바뀌면 바꾸고, 없어지면 지운다 (T-165)', async () => {
      const article = await newArticle(3, [published(`휴가는 ${nameB}에 준하여 정한다.`)]);
      expect((await scan(article)).body).toMatchObject({ created: [], scanned: 0, mentions: [{ lawId: L.b }] });
      expect(mentionsOf(article).map((m) => m.law)).toEqual([L.b]);

      seedVersions(article, [published(`휴가는 ${two}에 따른다.`)]);
      expect((await scan(article)).body.mentions).toEqual([{ lawId: L.two, lawName: two, evidenceText: `${two}에 따른다` }]);
      expect(mentionsOf(article).map((m) => m.law)).toEqual([L.two]);

      // 법령 이름이 하나도 없으면 인용 0건이어도 남은 언급을 지운다
      seedVersions(article, [published('법령을 언급하지 않는 문장이다.')]);
      expect((await scan(article)).body).toMatchObject({ created: [], scanned: 0, mentions: [], unregistered: [] });
      expect(mentionsOf(article)).toEqual([]);
    });

    it('같은 조문이 그 법령을 조 번호로도 인용해도 언급 한 행을 쓴다 — 그 연결을 반려한 뒤에도 (T-165, 12/20 결정)', async () => {
      const article = await newArticle(4, [published(`휴가는 ${two}에 따른다.`)]);
      await scan(article);
      expect(mentionsOf(article)).toHaveLength(1);

      // 조 번호 인용이 함께 있다 — 연결은 제4조에만 닿는다. 그 법령의 다른 조항이 바뀔 때 알릴 길은 언급이다
      seedVersions(article, [published(`휴가는 ${two}에 따르되 ${two} 제4조를 준용한다.`)]);
      const res = await scan(article);
      expect(res.body.created.map((l: any) => l.lawArticleId)).toEqual([twoLa['4']]);
      expect(res.body.mentions).toEqual([{ lawId: L.two, lawName: two, evidenceText: `${two}에 따르되` }]);
      expect(mentionsOf(article).map((m) => [m.law, m.ev])).toEqual([[L.two, `${two}에 따르되`]]);

      // 그 연결을 반려한 뒤에 다시 훑어도 언급 한 행 — 반려는 그 조항과의 연결을 물린 것이지 글의 언급을 지운 것이 아니다
      expect((await api(`/law-links/${res.body.created[0].id}`, { method: 'PATCH', token: t.token, json: { confirmState: 'rejected' } })).status).toBe(200);
      const after = await scan(article);
      expect(after.body.created).toEqual([]);
      expect(after.body.mentions).toEqual([{ lawId: L.two, lawName: two, evidenceText: `${two}에 따르되` }]);
      expect(mentionsOf(article).map((m) => m.law)).toEqual([L.two]);

      // 조 번호 인용을 본문에서 빼도(반려한 연결은 남아 있다) 언급 한 행
      seedVersions(article, [published(`휴가는 ${two}에 따른다.`)]);
      expect((await scan(article)).body.mentions).toEqual([{ lawId: L.two, lawName: two, evidenceText: `${two}에 따른다` }]);
      expect(mentionsOf(article).map((m) => [m.law, m.ev])).toEqual([[L.two, `${two}에 따른다`]]);
      expect(linksOf(article).map((r) => r.state)).toEqual(['rejected']);
    });

    it('연결을 직접 만들거나 지워도 언급 행은 그대로다 — 언급은 글에 조 번호 없는 언급이 있다는 사실만 담는다 (T-165, 12/20 결정)', async () => {
      const article = await newArticle(14, [published(`그 밖의 사항은 ${two}에 준하여 처리한다.`)]);
      expect((await scan(article)).body).toMatchObject({ created: [], mentions: [{ lawId: L.two, lawName: two, evidenceText: `${two}에 준하여` }] });
      const [before] = mentionsOf(article);
      expect(before).toMatchObject({ law: L.two, ev: `${two}에 준하여` });

      // 사람이 그 법령의 조항에 연결을 직접 만든다(바로 확정) — 언급 행은 같은 행 그대로다
      const made = await post('/law-links', { articleId: article, lawArticleId: twoLa['1'], relationType: 'citation' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      expect(linksOf(article).map((r) => [r.la, r.state])).toEqual([[twoLa['1'], 'confirmed']]);
      expect(mentionsOf(article)).toEqual([before]);
      // 확정된 연결이 있는 채로 다시 훑어도 그대로다 — 응답에도 싣고, 같은 행을 다시 쓰지 않는다
      expect((await scan(article)).body).toMatchObject({ created: [], mentions: [{ lawId: L.two }] });
      expect(mentionsOf(article)).toEqual([before]);

      // 그 연결을 지워도, 그 뒤에 다시 훑어도 그대로다
      expect((await api(`/law-links/${made.body.id}`, { method: 'DELETE', token: t.token })).status).toBe(200);
      expect(linksOf(article)).toEqual([]);
      expect(mentionsOf(article)).toEqual([before]);
      expect((await scan(article)).body.mentions).toHaveLength(1);
      expect(mentionsOf(article)).toEqual([before]);
    });

    it('같은 조문을 동시에 두 번 훑어도 500 없이 연결 하나·언급 한 행이다 (T-165)', async () => {
      const article = await newArticle(5, [published(`휴가는 ${nameB}에 준하여 정하고 ${two} 제5조에 따른다.`)]);
      // 앞 호출이 언급을 쓰다 멈춘 사이 뒤 호출을 보낸다 — 뒤 호출은 앞 호출이 만든 연결·언급을 아직 보지 못한다
      const drop = sleepTrigger('t165_men', 'law_mentions', 'BEFORE', 'INSERT', `NEW.article_id = '${article}'`, 2);
      try {
        const first = scan(article);
        await waitForSleep('t165_men');
        const [a, b] = await Promise.all([first, scan(article)]);
        expect([a.status, b.status], JSON.stringify([a.body, b.body])).toEqual([201, 201]);
        expect([...a.body.created, ...b.body.created].map((l: any) => l.lawArticleId)).toEqual([twoLa['5']]);
        expect(linksOf(article)).toHaveLength(1);
        expect(mentionsOf(article).map((m) => m.law)).toEqual([L.b]);
      } finally {
        drop();
      }
    }, 30_000);
  });

  describe('훑는 판 (T-156)', () => {
    it('시행 중인 판과 초안이 다르면 시행 중인 판만 읽는다 — 초안에만 있는 인용은 추천하지 않는다 (T-156)', async () => {
      const [v1, v2] = [randomUUID(), randomUUID()];
      const article = await newArticle(6, [published(`이 규정은 「${nameA}」 제1조에 따른다.`, v1), [v2, 2, 'draft', null, `이 규정은 「${nameA}」 제1조에 따른다. 「${nameA}」 제2조도 본다.`]]);
      const res = await scan(article);
      expect(res.body.scannedVersion).toEqual({ id: v1, versionNum: 1, basis: 'current' });
      expect(res.body.created.map((l: any) => l.lawArticleId)).toEqual([la['1']]);
      expect(res.body.scanned).toBe(1);
      expect(linksOf(article).map((r) => r.la)).toEqual([la['1']]);
    });

    it('시행 중인 판이 없으면 가장 최근 판을 읽고 basis 로 알린다 — 새 조문의 초안, 폐지된 조문 (T-156)', async () => {
      const draft = randomUUID();
      const fresh = await newArticle(7, [[draft, 1, 'draft', null, `「${nameA}」 제3조에 따른다.`]]);
      const res = await scan(fresh);
      expect(res.body.scannedVersion).toEqual({ id: draft, versionNum: 1, basis: 'latest' });
      expect(res.body.created.map((l: any) => l.lawArticleId)).toEqual([la['3']]);

      const [r1, r2] = [randomUUID(), randomUUID()];
      const repealed = await newArticle(8, [[r1, 1, 'published', '2024-01-01', `「${nameA}」 제4조에 따른다.`, '2025-01-01'], [r2, 2, 'draft', null, `「${nameA}」 제11조에 따른다.`]]);
      const gone = await scan(repealed);
      expect(gone.body.scannedVersion).toEqual({ id: r2, versionNum: 2, basis: 'latest' });
      expect(gone.body.created.map((l: any) => l.lawArticleId)).toEqual([la['11']]);
    });

    it('시행일이 미래인 판은 현재가 아니다 — 지금 시행 중인 앞 판을 읽는다 (T-156)', async () => {
      const [v1, v2] = [randomUUID(), randomUUID()];
      const article = await newArticle(9, [published(`「${nameA}」 제4조에 따른다.`, v1), [v2, 2, 'published', '2099-01-01', `「${nameA}」 제8조에 따른다.`]]);
      const res = await scan(article);
      expect(res.body.scannedVersion).toEqual({ id: v1, versionNum: 1, basis: 'current' });
      expect(res.body.created.map((l: any) => l.lawArticleId)).toEqual([la['4']]);
    });

    it('판이 하나도 없으면 scannedVersion 은 null — 관련 법령 메모의 인용은 찾는다 (T-156)', async () => {
      const article = await newArticle(10, [published('임시')]);
      sql(`DELETE FROM article_versions WHERE article_id='${article}'; UPDATE articles SET related_law_note=${quote(`「${nameA}」 제12조`)} WHERE id='${article}';`);
      const res = await scan(article);
      expect(res.body.scannedVersion).toBeNull();
      expect(res.body.created).toMatchObject([{ lawArticleId: la['12'], evidenceVersionId: null, evidenceFromBody: false }]);
    });
  });

  describe('회사 경계와 권한', () => {
    it('다른 회사의 조문은 404, 열람자는 403, 로그인 없이는 401', async () => {
      const article = await newArticle(11, [published(`「${nameA}」 제1조에 따른다.`)]);
      expect((await scan(article, o.token)).status).toBe(404);
      expect(linksOf(article)).toEqual([]);
      const email = `viewer-${Date.now().toString(36)}@example.test`;
      await post('/users', { email, password: t.password, name: '열람', role: 'viewer' });
      const viewer = await login(email, t.password, t.slug);
      expect((await scan(article, viewer.body.accessToken)).status).toBe(403);
      expect((await api('/law-links/suggest', { method: 'POST', json: { articleId: article } })).status).toBe(401);
      expect((await scan('00000000-0000-4000-8000-000000000000')).status).toBe(404);
    });

    it('언급은 회사마다 따로다 — 다른 회사의 언급을 지우지도, 응답에 싣지도 않는다', async () => {
      const theirs = await createPolicyWithArticle(o.token, `LFO-${Date.now().toString(36)}`, '취업규칙');
      const at = { policy: theirs.policy.id, chapter: theirs.chapter.id };
      const other = await newArticle(2, [published(`휴가는 ${nameB}에 준하여 정한다.`)], o.token, at);
      expect((await scan(other, o.token)).body.mentions).toHaveLength(1);

      const mine = await newArticle(12, [published(`휴가는 ${nameB}에 준하여 정한다.`)]);
      await scan(mine);
      seedVersions(mine, [published('법령을 언급하지 않는 문장이다.')]);
      expect((await scan(mine)).body.mentions).toEqual([]);
      expect(sql(`SELECT count(*) FROM law_mentions WHERE tenant_id='${o.user.tenantId}' AND article_id='${other}';`)).toBe('1');
      expect(sql(`SELECT count(*) FROM law_mentions WHERE tenant_id='${t.user.tenantId}' AND article_id='${mine}';`)).toBe('0');
    });
  });
});
