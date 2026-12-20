import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { api, createTenant, login, waitForApi } from './helpers';
import { hangulName, quote, seedVersions } from './evidence-seed';
import { candidatesOf, dropSeededLaws, lawNotes, linksOf, seedEvents, seedLaw, seedPolicy, type SeededLaw, type SeededPolicy } from './law-bulk-seed';
import { sql } from './race';

/**
 * T-166 규정 단위 찾기·한꺼번에 확정 (SRS LAW-26).
 *
 * 막고 싶은 사고:
 * 1. 한꺼번에 확정이 명시 인용이 아닌 추천(열거·부정문·세부 없는 옛 추천)·반려한 연결·다른 회사의 연결까지 확정한다 — 확정된 연결은 개정 후보의 입력이다
 * 2. 미리 본 '후보 N건'과 실제로 만든 수가 다르다, 미리 보기가 무언가를 쓴다
 * 3. 여러 건을 확정했는데 알림이 변경마다·연결마다 쏟아진다, 다시 눌렀을 때 후보·알림이 또 생긴다
 * 4. 다른 회사의 규정을 훑거나 목록을 본다, 열람자가 찾거나 확정한다
 * 5. 연결에 추천 출처·확정 방식이 남지 않는다(후보 근거 기록 포함)
 * 6. 조문이 개정돼 본문에서 인용이 빠진 옛 추천이 '명시 인용'으로 한꺼번에 확정된다 — 사람 눈을 거치지 않고 개정 후보의 입력이 된다
 * 7. 조문 행이 수백 개인 규정의 뒤쪽 조문이 훑이지 않는다(뒤쪽을 훑을 다른 길이 없다)
 */
describe('T-166 규정 단위 찾기·한꺼번에 확정', () => {
  let t: Awaited<ReturnType<typeof createTenant>>;
  let o: Awaited<ReturnType<typeof createTenant>>;
  let viewerToken = '';
  let tenantId = '';
  let A: SeededLaw; // 조 번호로 인용하는 법령
  let C: SeededLaw; // 조 번호 없이 언급만 하는 법령
  const ghost = hangulName('미등록'); // 등록하지 않은 법령
  let P: SeededPolicy;
  let other: SeededPolicy;
  const L = { a1: '', a2: '', list: '', negated: '', old: '', rejected: '', other: '' }; // 연결 id
  const events: string[] = [];

  const post = (path: string, json: unknown, token = t.token) => api(path, { method: 'POST', token, json });
  const scanPolicy = (policyId = P.policyId, token = t.token) => post('/law-links/suggest-policy', { policyId }, token);
  const listed = (policyId = P.policyId, token = t.token) => api(`/law-links/suggested?policyId=${policyId}`, { token });
  const shape = (rows: any[]) => rows.map((s) => [s.articleOrder, s.lawArticleLabel, s.explicit, s.isNew]);
  const states = () => Object.fromEntries(linksOf(tenantId, P.articleIds).map((l) => [l.id, `${l.state}/${l.method ?? '-'}`]));

  beforeAll(async () => {
    await waitForApi();
    t = await createTenant('bulk');
    o = await createTenant('bulk-o');
    tenantId = t.user.tenantId;
    const email = `viewer-${Date.now().toString(36)}@bulk.test`;
    const added = await api('/users', { method: 'POST', token: t.token, json: { email, password: 'Viewer-pass-1234', name: '열람자', role: 'viewer' } });
    expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
    viewerToken = (await login(email, 'Viewer-pass-1234', t.slug)).body.accessToken;

    A = seedLaw('일괄', 6);
    C = seedLaw('언급', 1);
    P = seedPolicy(tenantId, `BLK-${Date.now().toString(36)}`, '취업규칙', [
      `이 규정은 ${A.name} 제1조에 따라 정한다.`,
      `${A.name} 제2조 및 제3조를 따른다. 「${ghost}」 제9조도 지킨다.`,
      `그 밖의 사항은 ${C.name}에 준하여 처리한다.`,
      `${A.name} 제4조는 적용하지 아니한다.`,
      `${A.name} 제5조에 따른다.`,
    ]);
    // 다른 회사의 규정 — 제2조 인용은 아직 추천이 없다(이 회사가 남의 규정을 훑으면 여기 연결이 생긴다)
    other = seedPolicy(o.user.tenantId, `BLK-O-${Date.now().toString(36)}`, '다른 회사 규정', [`${A.name} 제1조에 따른다. ${A.name} 제2조도 따른다.`]);
    // 전부터 있던 것 — 제5조의 반려한 연결(다시 추천하지 않는다), 세부가 없는 옛 추천(이 기능 전에 만든 것), 다른 회사의 명시 인용 추천
    L.rejected = randomUUID();
    L.old = randomUUID();
    L.other = randomUUID();
    const explicit = quote(JSON.stringify({ rule: 'article', via: 'name', explicit: true }));
    sql(`
      INSERT INTO law_links (id, tenant_id, law_article_id, article_id, relation_type, confirm_state, suggest_source, suggest_detail, updated_at) VALUES
        ('${L.rejected}', '${tenantId}', '${A.la['5//']}', '${P.articleIds[4]}', 'citation', 'rejected', 'pattern', ${explicit}::jsonb, now()),
        ('${L.old}', '${tenantId}', '${A.la['6//']}', '${P.articleIds[4]}', 'citation', 'suggested', NULL, NULL, now()),
        ('${L.other}', '${o.user.tenantId}', '${A.la['1//']}', '${other.articleIds[0]}', 'citation', 'suggested', 'pattern', ${explicit}::jsonb, now());
    `);
    // 창 안: 제1조에 둘(조·항), 제2조에 하나, 제3조·제4조에 하나씩(확정하지 않을 연결). 창 밖(40일 전): 제2조제1항
    events.push(...seedEvents(A, [['1/1/', 10], ['1//', 12], ['2//', 5], ['3/1/', 3], ['4/1/', 7], ['2/1/', -40]]));
  }, 120_000);

  afterAll(() => dropSeededLaws([A, C].filter(Boolean)));

  it('규정의 조문을 순서대로 훑어 추천을 만들고, 그 규정의 확정 전 추천을 한 목록으로 준다 — 반려한 것은 빼고 전부터 있던 것은 싣는다', async () => {
    const res = await scanPolicy();
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { suggestions, ...summary } = res.body;
    // 찾은 인용: 제1조 1 + 제2조 3(열거 둘·미등록 하나) + 제4조 1 + 제5조 1. 새 추천은 넷(제5조는 반려한 연결이 있다)
    expect(summary).toEqual({ policyId: P.policyId, articles: 5, created: 4, scanned: 6, mentions: 1, unregistered: [{ name: ghost, count: 1 }], truncated: false });
    expect(shape(suggestions)).toEqual([
      [1, '제1조', true, true],
      [2, '제2조', true, true],
      [2, '제3조', false, true], // 열거로 이어진 번호 — 하나씩 확정
      [4, '제4조', false, true], // 부정문
      [5, '제6조', false, false], // 세부가 없는 옛 추천
    ]);
    expect(suggestions[0]).toMatchObject({
      articleId: P.articleIds[0],
      articleLabel: '제1조(조문1)',
      lawId: A.id,
      lawName: A.name,
      lawArticleId: A.la['1//'],
      evidenceText: `${A.name} 제1조`,
      scope: null,
      confidence: 0.9,
      suggestSource: 'pattern',
      suggestDetail: { rule: 'article', via: 'name', explicit: true },
    });
    expect(suggestions[3].suggestDetail).toMatchObject({ explicit: false, negated: true });
    expect(suggestions[4]).toMatchObject({ id: L.old, suggestSource: null, suggestDetail: null });
    [L.a1, L.a2, L.list, L.negated] = suggestions.slice(0, 4).map((s: any) => s.id);
    // 추천까지만 — 확정된 연결도 후보도 없다
    expect(Object.values(states()).filter((s) => s.startsWith('confirmed'))).toEqual([]);
    expect(candidatesOf(tenantId)).toEqual([]);
  });

  it('다시 훑어도 새로 만들지 않는다. 목록만 보기는 다시 훑지 않는다', async () => {
    const again = await scanPolicy();
    expect(again.body).toMatchObject({ articles: 5, created: 0, scanned: 6 });
    expect(shape(again.body.suggestions).map((r) => r[3])).toEqual([false, false, false, false, false]);
    // 제3조 본문이 법령 A 제6조를 인용하게 바뀌었다 — 목록만 볼 때는 새 추천이 생기지 않는다
    seedVersions(P.articleIds[2], [[randomUUID(), 1, 'published', '2020-01-01', `${A.name} 제6조에 따른다.`]]);
    const before = await listed();
    expect(before.status).toBe(200);
    expect(before.body.truncated).toBe(false);
    expect(before.body.suggestions.map((s: any) => s.id)).toEqual([L.a1, L.a2, L.list, L.negated, L.old]);
    expect(before.body.suggestions.every((s: any) => s.isNew === false)).toBe(true);
    const rescanned = await scanPolicy();
    expect(rescanned.body).toMatchObject({ created: 1, mentions: 0 });
    expect(shape(rescanned.body.suggestions)[2]).toEqual([2, '제3조', false, false]);
    expect(shape(rescanned.body.suggestions)[3]).toEqual([3, '제6조', true, true]);
  });

  it('다른 회사의 규정은 404(훑지 않는다), 열람자는 403, 모양이 틀린 요청은 400', async () => {
    for (const res of [await scanPolicy(other.policyId), await listed(other.policyId), await scanPolicy(randomUUID())]) {
      expect(res.status, JSON.stringify(res.body)).toBe(404);
      expect(res.body.message).toBe('규정을 찾을 수 없습니다.');
    }
    expect(sql(`SELECT string_agg(id, ',') FROM law_links WHERE article_id='${other.articleIds[0]}';`)).toBe(L.other);
    const ids = { linkIds: [L.a1] };
    for (const res of [
      await scanPolicy(P.policyId, viewerToken),
      await listed(P.policyId, viewerToken),
      await post('/law-links/confirm-bulk/preview', ids, viewerToken),
      await post('/law-links/confirm-bulk', ids, viewerToken),
    ]) {
      expect(res.status, JSON.stringify(res.body)).toBe(403);
    }
    const tooMany = { linkIds: Array.from({ length: 201 }, () => randomUUID()) };
    for (const path of ['/law-links/confirm-bulk/preview', '/law-links/confirm-bulk']) {
      const over = await post(path, tooMany);
      expect(over.status).toBe(400);
      expect(JSON.stringify(over.body.message)).toContain('한 번에 200건까지 확정할 수 있습니다.');
      expect((await post(path, { linkIds: [] })).status).toBe(400);
      expect((await post(path, { linkIds: ['not-a-uuid'] })).status).toBe(400);
      expect((await post(path, {})).status).toBe(400);
    }
    expect((await post('/law-links/suggest-policy', { policyId: 'x' })).status).toBe(400);
    expect((await api('/law-links/suggested', { token: t.token })).status).toBe(400);
    expect(Object.values(states()).filter((s) => s.startsWith('confirmed'))).toEqual([]);
  });

  // 명시 인용 둘 + 열거·부정문·옛 추천(명시 인용 아님) + 반려한 연결 + 다른 회사의 연결 + 없는 id
  const picked = () => [L.a1, L.a2, L.list, L.negated, L.old, L.rejected, L.other, randomUUID()];
  const SKIPPED = { notExplicit: 3, notSuggested: 1, notFound: 2 };

  it('미리 보기 — 확정될 수, 건너뛸 수와 까닭, 생길 후보 수를 세기만 한다(연결·후보·알림 모두 그대로)', async () => {
    const before = states();
    const res = await post('/law-links/confirm-bulk/preview', { linkIds: picked() });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // 후보: 제1조 연결에 닿는 창 안 변경 둘(조·항) + 제2조 연결에 하나. 창 밖 변경과, 확정하지 않을 연결(제3조·제4조)의 변경은 세지 않는다
    expect(res.body).toEqual({ confirmable: 2, skipped: 6, skippedDetail: SKIPPED, candidates: 3 });
    expect(states()).toEqual(before);
    expect(candidatesOf(tenantId)).toEqual([]);
    expect(await lawNotes(t.token)).toEqual([]);
  });

  it('한꺼번에 확정 — 명시 인용만 확정하고(방식 bulk), 후보는 미리 본 수만큼 만들고, 알림은 1건이다', async () => {
    const res = await post('/law-links/confirm-bulk', { linkIds: picked() });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ confirmed: 2, skipped: 6, skippedDetail: SKIPPED, candidates: 3, failed: false });
    const rows = linksOf(tenantId, P.articleIds);
    for (const id of [L.a1, L.a2]) {
      const row = rows.find((l) => l.id === id)!;
      expect(row).toMatchObject({ state: 'confirmed', method: 'bulk', by: t.user.id, src: 'pattern' });
      expect(row.at).toBeTruthy();
    }
    const st = states();
    expect([st[L.list], st[L.negated], st[L.old], st[L.rejected]]).toEqual(['suggested/-', 'suggested/-', 'suggested/-', 'rejected/-']);
    expect(linksOf(o.user.tenantId, other.articleIds)[0]).toMatchObject({ id: L.other, state: 'suggested', method: null });
    // 후보 — 제1조에 둘, 제2조에 하나. 근거 기록에 추천 출처·세부·확정 방식이 실린다
    const made = candidatesOf(tenantId);
    expect(made.map((c) => [c.article, c.event]).sort()).toEqual(
      [[P.articleIds[0], events[0]], [P.articleIds[0], events[1]], [P.articleIds[1], events[2]]].sort(),
    );
    for (const c of made) expect(c.link).toMatchObject({ suggestSource: 'pattern', suggestDetail: { rule: 'article', via: 'name', explicit: true }, confirmMethod: 'bulk' });
    const notes = await lawNotes(t.token);
    expect(notes).toHaveLength(1);
    expect(notes[0].link).toBe('/amendments');
    expect(candidatesOf(o.user.tenantId)).toEqual([]);
  });

  it('같은 연결을 다시 확정하면 건너뛴다 — 후보도 알림도 더 생기지 않는다', async () => {
    const again = await post('/law-links/confirm-bulk', { linkIds: [L.a1, L.a2] });
    expect(again.body).toEqual({ confirmed: 0, skipped: 2, skippedDetail: { notExplicit: 0, notSuggested: 2, notFound: 0 }, candidates: 0, failed: false });
    const preview = await post('/law-links/confirm-bulk/preview', { linkIds: [L.a1, L.a2] });
    expect(preview.body).toMatchObject({ confirmable: 0, candidates: 0 });
    expect(candidatesOf(tenantId)).toHaveLength(3);
    expect(await lawNotes(t.token)).toHaveLength(1);
    // 확정된 연결은 확정 전 목록에서 빠진다
    expect((await listed()).body.suggestions.map((s: any) => s.id)).not.toContain(L.a1);
  });

  it('하나씩 확정은 single, 반려하면 비우고, 직접 만든 연결은 출처가 사람이다 — 후보 근거 기록에도 남는다', async () => {
    const one = await api(`/law-links/${L.list}`, { method: 'PATCH', token: t.token, json: { confirmState: 'confirmed' } });
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body).toMatchObject({ confirmState: 'confirmed', confirmMethod: 'single', suggestSource: 'pattern' });
    const viaList = candidatesOf(tenantId).find((c) => c.event === events[3]);
    expect(viaList?.link).toMatchObject({ id: L.list, confirmMethod: 'single', suggestSource: 'pattern', suggestDetail: { rule: 'list', explicit: false } });
    const rejected = await api(`/law-links/${L.list}`, { method: 'PATCH', token: t.token, json: { confirmState: 'rejected' } });
    expect(rejected.body).toMatchObject({ confirmState: 'rejected', confirmMethod: null });
    // 한꺼번에 확정한 연결의 관계 유형·적용 범위를 고쳐도 확정 방식은 그대로다
    const edited = await api(`/law-links/${L.a1}`, { method: 'PATCH', token: t.token, json: { relationType: 'application', scope: '정규직에 한함' } });
    expect(edited.body).toMatchObject({ relationType: 'application', scope: '정규직에 한함', confirmMethod: 'bulk' });

    const manual = await post('/law-links', { lawArticleId: A.la['6//'], articleId: P.articleIds[0], relationType: 'reference' });
    expect(manual.status, JSON.stringify(manual.body)).toBe(201);
    expect(manual.body).toMatchObject({ confirmState: 'confirmed', suggestSource: 'person', confirmMethod: 'single', suggestDetail: null });
    const shown = await api(`/law-links?articleId=${P.articleIds[0]}`, { token: t.token });
    expect(shown.body.map((l: any) => [l.suggestSource, l.confirmMethod]).sort()).toEqual([['pattern', 'bulk'], ['person', 'single']].sort());
  });

  it('본문에서 인용이 빠진 옛 추천은 명시 인용이어도 한꺼번에 확정하지 않는다 — 미리 보기와 확정이 같게 가른다 (T-166 검토 반영)', async () => {
    // 제1조는 법령 A 제3조를, 제2조는 제4조를 인용한다 — 둘 다 창 안 변경이 하나씩 있는 조항이다(확정하면 후보가 생긴다)
    const stale = seedPolicy(tenantId, `STL-${Date.now().toString(36)}`, '개정된 규정', [`${A.name} 제3조에 따른다.`, `${A.name} 제4조에 따른다.`]);
    const found = await scanPolicy(stale.policyId);
    expect(shape(found.body.suggestions)).toEqual([[1, '제3조', true, true], [2, '제4조', true, true]]);
    const [gone, kept] = found.body.suggestions.map((s: any) => s.id as string);

    // 제1조가 개정됐다 — 인용이 있던 1판은 지나간 판이 되고, 시행 중인 2판에는 인용이 없다
    seedVersions(stale.articleIds[0], [
      [randomUUID(), 1, 'archived', '2020-01-01', `${A.name} 제3조에 따른다.`],
      [randomUUID(), 2, 'published', '2024-01-01', '법령을 인용하지 않는 문장이다.'],
    ]);
    // 다시 훑어도 이미 있는 추천은 그대로 남는다 — 명시 인용이라는 기록도 그대로다(목록의 explicit 은 찾을 때 적은 값이다)
    const again = await scanPolicy(stale.policyId);
    expect(again.body).toMatchObject({ created: 0, scanned: 1 });
    expect(shape(again.body.suggestions)).toEqual([[1, '제3조', true, false], [2, '제4조', true, false]]);

    const before = { candidates: candidatesOf(tenantId).length, notes: (await lawNotes(t.token)).length };
    const SKIP = { notExplicit: 1, notSuggested: 0, notFound: 0 };
    const preview = await post('/law-links/confirm-bulk/preview', { linkIds: [gone, kept] });
    expect(preview.body).toEqual({ confirmable: 1, skipped: 1, skippedDetail: SKIP, candidates: 1 });
    const res = await post('/law-links/confirm-bulk', { linkIds: [gone, kept] });
    expect(res.body).toEqual({ confirmed: 1, skipped: 1, skippedDetail: SKIP, candidates: 1, failed: false });
    const rows = Object.fromEntries(linksOf(tenantId, stale.articleIds).map((l) => [l.id, `${l.state}/${l.method ?? '-'}`]));
    expect([rows[gone], rows[kept]]).toEqual(['suggested/-', 'confirmed/bulk']);
    // 후보는 인용이 남아 있는 조문에만 생겼다
    const made = candidatesOf(tenantId).filter((c) => stale.articleIds.includes(c.article));
    expect(made.map((c) => c.article)).toEqual([stale.articleIds[1]]);
    expect(candidatesOf(tenantId)).toHaveLength(before.candidates + 1);
    expect(await lawNotes(t.token)).toHaveLength(before.notes + 1);

    // 사람이 보고 하나씩 확정할 수는 있다
    const one = await api(`/law-links/${gone}`, { method: 'PATCH', token: t.token, json: { confirmState: 'confirmed' } });
    expect(one.body).toMatchObject({ confirmState: 'confirmed', confirmMethod: 'single' });
  });

  it('근거 문구가 남아 있는지는 찾기가 읽는 글로 잰다 — 시행 중인 판이 없으면 가장 최근 판(가져온 초안), 그리고 관련 법령 메모 (T-166 검토 반영)', async () => {
    const drafts = seedPolicy(tenantId, `DRF-${Date.now().toString(36)}`, '초안뿐인 규정', [`${A.name} 제5조에 따른다.`, '본문에는 인용이 없다.', `${A.name} 제5조에 따른다.`]);
    // 제1조: 초안 하나뿐(시행 중인 판이 없다). 제2조: 인용이 관련 법령 메모에만 있다. 제3조: 시행 중인 판에는 인용이 있고, 그 뒤 초안에서 뺐다
    seedVersions(drafts.articleIds[0], [[randomUUID(), 1, 'draft', null, `${A.name} 제5조에 따른다.`]]);
    sql(`UPDATE articles SET related_law_note=${quote(`${A.name} 제6조`)} WHERE id='${drafts.articleIds[1]}';`);
    seedVersions(drafts.articleIds[2], [
      [randomUUID(), 1, 'published', '2020-01-01', `${A.name} 제5조에 따른다.`],
      [randomUUID(), 2, 'draft', null, '초안에서는 인용을 뺐다.'],
    ]);
    const found = await scanPolicy(drafts.policyId);
    expect(shape(found.body.suggestions)).toEqual([[1, '제5조', true, true], [2, '제6조', true, true], [3, '제5조', true, true]]);
    const ids = found.body.suggestions.map((s: any) => s.id as string);
    const preview = await post('/law-links/confirm-bulk/preview', { linkIds: ids });
    expect(preview.body).toMatchObject({ confirmable: 3, skipped: 0, skippedDetail: { notExplicit: 0, notSuggested: 0, notFound: 0 } });

    // 초안이 고쳐져 인용이 빠지고, 메모가 지워졌다. 제3조는 시행 중인 판이 그대로다(초안은 읽지 않는다)
    seedVersions(drafts.articleIds[0], [[randomUUID(), 1, 'draft', null, '인용을 뺀 초안이다.']]);
    sql(`UPDATE articles SET related_law_note=NULL WHERE id='${drafts.articleIds[1]}';`);
    const after = await post('/law-links/confirm-bulk', { linkIds: ids });
    expect(after.body).toMatchObject({ confirmed: 1, skipped: 2, skippedDetail: { notExplicit: 2, notSuggested: 0, notFound: 0 } });
    const byArticle = Object.fromEntries(linksOf(tenantId, drafts.articleIds).map((l) => [l.article, `${l.state}/${l.method ?? '-'}`]));
    expect(drafts.articleIds.map((id) => byArticle[id])).toEqual(['suggested/-', 'suggested/-', 'confirmed/bulk']);
  });

  it('근거 문구의 글자가 남아 있어도 찾기가 지금 그 글에서 같은 조항의 명시 인용을 읽지 않으면 한꺼번에 확정하지 않는다 — 제4조 → 제4조의2, 이름과 조 번호 사이 줄바꿈, 부정문 (T-166 재검토 반영)', async () => {
    const drift = seedPolicy(tenantId, `DFT-${Date.now().toString(36)}`, '고쳐 쓴 규정', [
      `회사는 ${A.name} 제4조에 따른다.`,
      `회사는 ${A.name} 제3조에 따른다.`,
      `회사는 ${A.name} 제4조에 따른다.`,
      `회사는 ${A.name} 제3조에 따른다.`,
    ]);
    const found = await scanPolicy(drift.policyId);
    expect(shape(found.body.suggestions)).toEqual([[1, '제4조', true, true], [2, '제3조', true, true], [3, '제4조', true, true], [4, '제3조', true, true]]);
    const ids = found.body.suggestions.map((s: any) => s.id as string);
    const [branch, newline, negated, spaced] = ids;
    // 고치기 전에는 넷 다 확정할 수 있다 — 제3조·제4조에는 창 안 변경이 하나씩 있다
    expect((await post('/law-links/confirm-bulk/preview', { linkIds: ids })).body).toMatchObject({ confirmable: 4, skipped: 0, candidates: 4 });

    // 본문을 고친다. 네 조문 모두 옛 근거 문구('○○법 제N조')의 글자는 그대로 들어 있다(근거 문구는 공백을 빼고 견준다)
    const rewrite = (i: number, content: string) => seedVersions(drift.articleIds[i], [[randomUUID(), 1, 'published', '2020-01-01', content]]);
    rewrite(0, `회사는 ${A.name} 제4조의2에 따른다.`); // 다른 조(가지 조)를 인용한다
    rewrite(1, `회사는 ${A.name}\n제3조에 따른다.`); // 이름과 조 번호 사이에서 줄이 바뀌었다 — 찾기는 줄을 넘겨 잇지 않는다
    rewrite(2, `회사는 ${A.name} 제4조는 적용하지 아니한다.`); // 부정문이 됐다
    rewrite(3, `회사는  ${A.name}   제3조에\n따른다.`); // 공백만 달라졌다 — 그대로 명시 인용이다

    // 다시 훑어도 옛 추천은 그대로 남는다(법령에 제4조의2 가 없어 새 추천도 없다). 줄이 바뀐 조문은 조 번호 없는 언급으로 읽힌다
    const again = await scanPolicy(drift.policyId);
    expect(again.body).toMatchObject({ created: 0, scanned: 3, mentions: 1 });
    expect(shape(again.body.suggestions)).toEqual([[1, '제4조', true, false], [2, '제3조', true, false], [3, '제4조', true, false], [4, '제3조', true, false]]);

    const before = { candidates: candidatesOf(tenantId).length, notes: (await lawNotes(t.token)).length };
    const SKIP = { notExplicit: 3, notSuggested: 0, notFound: 0 };
    const preview = await post('/law-links/confirm-bulk/preview', { linkIds: ids });
    expect(preview.body).toEqual({ confirmable: 1, skipped: 3, skippedDetail: SKIP, candidates: 1 });
    const res = await post('/law-links/confirm-bulk', { linkIds: ids });
    expect(res.body).toEqual({ confirmed: 1, skipped: 3, skippedDetail: SKIP, candidates: 1, failed: false });
    const rows = Object.fromEntries(linksOf(tenantId, drift.articleIds).map((l) => [l.id, `${l.state}/${l.method ?? '-'}`]));
    expect([rows[branch], rows[newline], rows[negated], rows[spaced]]).toEqual(['suggested/-', 'suggested/-', 'suggested/-', 'confirmed/bulk']);
    // 후보는 공백만 달라진 조문에만 생겼다 — 제4조를 더는 인용하지 않는 조문에 제4조 변경의 후보가 생기지 않는다
    expect(candidatesOf(tenantId).filter((c) => drift.articleIds.includes(c.article)).map((c) => c.article)).toEqual([drift.articleIds[3]]);
    expect(candidatesOf(tenantId)).toHaveLength(before.candidates + 1);
    expect(await lawNotes(t.token)).toHaveLength(before.notes + 1);

    // 건너뛴 추천도 사람이 보고 하나씩 확정할 수는 있다
    const one = await api(`/law-links/${newline}`, { method: 'PATCH', token: t.token, json: { confirmState: 'confirmed' } });
    expect(one.body).toMatchObject({ confirmState: 'confirmed', confirmMethod: 'single' });
  });

  it('조문 행이 300개를 넘어도 규정의 조문을 모두 훑는다. 추천이 500줄을 넘으면 조문 순서로 500줄만 싣고 truncated 로 알린다 (T-166 검토 반영)', async () => {
    const big = seedPolicy(tenantId, `BIG-${Date.now().toString(36)}`, '큰 규정', Array.from({ length: 301 }, (_, i) => (i === 300 ? `${A.name} 제1조에 따른다.` : '인용이 없는 조문')));
    const started = Date.now();
    const scanned = await scanPolicy(big.policyId);
    console.log(`[T-166 응답 시간] 조문 301행(인용 1건) 규정 전체 찾기 ${Date.now() - started}ms`);
    // 301번째 조문의 인용까지 훑었다 — 자르지 않았다
    expect(scanned.body).toMatchObject({ articles: 301, created: 1, scanned: 1, truncated: false });
    expect(shape(scanned.body.suggestions)).toEqual([[301, '제1조', true, true]]);
    sql(`INSERT INTO law_links (id, tenant_id, law_article_id, article_id, relation_type, confirm_state, updated_at)
         SELECT gen_random_uuid()::text, '${tenantId}', la.id, a.id, 'citation'::"LawRelationType", 'suggested'::"LawLinkState", now()
         FROM articles a CROSS JOIN (VALUES ('${A.la['1//']}'), ('${A.la['2//']}')) AS la(id) WHERE a.chapter_id='${big.chapterId}' ORDER BY a.number, la.id LIMIT 501;`);
    const res = await listed(big.policyId);
    expect(res.body.truncated).toBe(true);
    expect(res.body.suggestions).toHaveLength(500);
    expect(res.body.suggestions[0]).toMatchObject({ articleOrder: 1, articleLabel: '제1조(조문1)' });
    expect(res.body.suggestions[499].articleOrder).toBe(250);
    const orders = res.body.suggestions.map((s: any) => s.articleOrder);
    expect(orders).toEqual([...orders].sort((x: number, y: number) => x - y));
    // 다시 훑어도 목록이 잘렸다고 알린다 — 훑기는 끝까지 했다
    const rescanned = await scanPolicy(big.policyId);
    expect(rescanned.body).toMatchObject({ articles: 301, created: 0, truncated: true });
    expect(rescanned.body.suggestions).toHaveLength(500);
  }, 60_000);

  it('조문 행이 3,000개를 넘는 규정만 앞에서부터 3,000행을 훑고 truncated 로 알린다 — 걸린 시간을 남긴다 (T-166 검토 반영)', async () => {
    // 3,001번째 조문에만 인용이 있다. 조문 500행마다 조 번호 없는 언급을 하나씩 둔다(저장이 섞인다)
    const contents = Array.from({ length: 3_001 }, (_, i) => (i === 3_000 ? `${A.name} 제2조에 따른다.` : i % 500 === 0 ? `그 밖의 사항은 ${C.name}에 준하여 처리한다.` : '인용이 없는 조문'));
    const huge = seedPolicy(tenantId, `HUGE-${Date.now().toString(36)}`, '아주 큰 규정', contents);
    const started = Date.now();
    const res = await scanPolicy(huge.policyId);
    const ms = Date.now() - started;
    console.log(`[T-166 응답 시간] 조문 3,001행 규정 전체 찾기(앞 3,000행) ${ms}ms`);
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(201);
    expect(res.body).toMatchObject({ articles: 3_000, created: 0, scanned: 0, mentions: 6, suggestions: [], truncated: true });
    // 한 요청이 끝없이 길어지지 않는다 — 느린 장비에서 흔들리지 않게 여유를 둔다
    expect(ms).toBeLessThan(60_000);
    // 3,001번째 조문은 조문 하나 찾기로 훑을 수 있다
    const last = await post('/law-links/suggest', { articleId: huge.articleIds[3_000] });
    expect(last.body.created.map((l: any) => l.lawArticleId)).toEqual([A.la['2//']]);
    // 그 추천을 한꺼번에 확정하려면 지금 글로 다시 잰다 — 앞 조문 3,000개가 정한 줄임말까지 읽는 가장 먼 경우다. 걸린 시간을 남긴다
    const previewStarted = Date.now();
    const preview = await post('/law-links/confirm-bulk/preview', { linkIds: [last.body.created[0].id] });
    const previewMs = Date.now() - previewStarted;
    console.log(`[T-166 응답 시간] 조문 3,001행 규정의 맨 끝 조문 추천 한 건 미리 보기 ${previewMs}ms`);
    expect(preview.body).toMatchObject({ confirmable: 1, skipped: 0 });
    expect(previewMs).toBeLessThan(30_000);
  }, 180_000);
});
