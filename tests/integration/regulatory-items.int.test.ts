import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { api, createPolicyWithArticle, createTenant, login, waitForApi } from './helpers';
import { sleepTrigger, sql, waitForBlockedBy, waitForSleep } from './race';
import { RegulatorySeed, dayFromToday, randomWord, reviewItemCount, trendNoticeCount } from './regulatory-match-seed';

/**
 * 입법 동향 고객사 API (T-242, SRS LAW-33·34) — 요약, 전체 동향 목록, 관심 키워드, 검토 항목(직접 담기·상태·메모).
 * 문서는 수집이 저장하는 모양대로 심는다. 맞추기(변경 기록 → 검토 항목·알림)는 `regulatory-match.int.test.ts` 가 본다.
 *
 * 막고 싶은 사고:
 * 1. 다른 회사의 검토 항목·키워드를 읽거나 고친다, 열람자가 연다
 * 2. 요약의 숫자와 그 숫자를 누른 목록의 건수가 어긋난다, '최근 7일'·'시행 예정'의 경계가 하루 밀린다
 * 3. 기호뿐인 키워드가 등록돼 모든 문서가 검토 항목이 된다, 30개 상한을 동시에 눌러 넘긴다
 * 4. 키워드를 더했는데 최근 문서에 맞춰 보지 않거나, 그때 알림이 간다, '해당 없음'으로 둔 항목이 되살아난다
 * 5. 직접 담기를 두 번 눌러 항목이 둘 생긴다
 */

type Tenant = Awaited<ReturnType<typeof createTenant>>;
interface Item {
  id: string;
  state: string;
  suggestedAction: string;
  matchReasons: Array<Record<string, unknown>>;
  memo: string | null;
  stageChangedAt: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: { id: string; name: string } | null;
  document: { id: string; title: string };
}
interface DocRow {
  id: string;
  docType: string;
  title: string;
  stageDate: string | null;
  proposedDate: string | null;
  promulgatedDate: string | null;
  itemId: string | null;
}

const PW = 'Trend-pass-1234';
const BUSY = '입법 동향 검토 항목을 다른 작업이 고치는 중입니다';

describe('입법 동향 고객사 API (T-242)', () => {
  const seed = new RegulatorySeed();
  const T = seed.tag; // 요약·목록 시험 문서의 꼬리표
  const W = randomWord(); // 키워드 소급 시험 문서의 낱말(꼬리표와 겹치지 않는다)
  const LAW_A = `항목시험 근로법 ${randomWord()}`;
  const KEYWORD = `소급${W}`;

  let a: Tenant;
  let b: Tenant;
  let editor = { id: '', token: '' };
  let viewer = { id: '', token: '' };
  let lawA: { id: string; articles: string[] };
  let keywordId = '';
  const doc = {} as Record<
    'nb1' | 'nb2' | 'nb3' | 'nb4' | 'fb1' | 'pp1' | 'pp2' | 'pp3' | 'pp4' | 'pr1' | 'pr2' | 'pr3' | 'pr4' | 'en1' | 'k1' | 'k2' | 'k3' | 'k4' | 'k5' | 'k6',
    string
  >;

  const tid = (t: Tenant) => t.user.tenantId as string;
  const get = async (path: string, token = a.token) => {
    const res = await api(path, { token });
    expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200);
    return res.body;
  };
  const docs = async (query: string, token = a.token): Promise<{ documents: DocRow[]; total: number; page: number; limit: number }> => get(`/regulatory/documents?${query}`, token);
  const items = async (query = 'limit=100', token = a.token): Promise<{ items: Item[]; total: number; page: number; limit: number; counts: Record<string, number> }> =>
    get(`/regulatory/items?${query}`, token);
  const itemOf = async (documentId: string, state = 'active', token = a.token) => (await items(`state=${state}&limit=100`, token)).items.find((i) => i.document.id === documentId);
  const patch = (id: string, json: unknown, token = a.token) => api(`/regulatory/items/${id}`, { method: 'PATCH', token, json });
  const addItem = (documentId: unknown, token = a.token) => api('/regulatory/items', { method: 'POST', token, json: { documentId } });
  const addKeyword = (keyword: unknown, token = a.token) => api('/regulatory/keywords', { method: 'POST', token, json: { keyword } });
  const ids = (rows: DocRow[]) => rows.map((r) => r.id).sort();
  const pick = (...keys: Array<keyof typeof doc>) => keys.map((k) => doc[k]).sort();
  const q = encodeURIComponent(T);

  beforeAll(async () => {
    await waitForApi();
    a = await createTenant('reg-items-a');
    b = await createTenant('reg-items-b');
    const member = async (role: 'editor' | 'viewer') => {
      const email = `${role}-${a.slug}@example.test`;
      const made = await api('/users', { method: 'POST', token: a.token, json: { email, password: PW, name: role === 'editor' ? '편집 담당' : '열람 직원', role } });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const session = await login(email, PW, a.slug);
      return { id: session.body.user.id as string, token: session.body.accessToken as string };
    };
    editor = await member('editor');
    viewer = await member('viewer');
    const { article } = await createPolicyWithArticle(a.token, `RI-${Date.now().toString(36)}`, '입법동향항목시험규정');

    lawA = seed.registerLaw(LAW_A, seed.lawIdNo());
    seed.link(tid(a), lawA.articles[0], article.id as string, 'confirmed');

    // 요약·목록 — 제목에 꼬리표(T). 날짜는 오늘에서 n 일
    const t = (name: string) => `요약시험 ${T} ${name}`;
    doc.nb1 = seed.bill({ title: t('오늘 제안 법률안'), proposed: 0 });
    doc.nb2 = seed.bill({ title: t('엿새 전 제안 법률안'), proposed: -6 });
    doc.nb3 = seed.bill({ title: t('이레 전 제안 법률안'), proposed: -7 });
    doc.nb4 = seed.bill({ title: t('어제 제안했다 철회한 법률안'), proposed: -1, stage: 'discarded', result: '철회' });
    doc.fb1 = seed.bill({ title: t('단계 날짜가 빈 법률안'), proposed: -3, stageDay: null });
    doc.pp1 = seed.bill({ title: t('엿새 전 본회의 통과'), proposed: -40, stage: 'plenary_passed', stageDay: -6, plenary: -6 });
    doc.pp2 = seed.bill({ title: t('어제 통과해 공포까지 간 법률안'), proposed: -50, stage: 'promulgated', stageDay: -1, plenary: -1, promulgated: -1 });
    doc.pp3 = seed.bill({ title: t('이레 전 본회의 통과'), proposed: -45, stage: 'transferred', stageDay: -7, plenary: -7 });
    doc.pp4 = seed.bill({ title: t('어제 본회의에서 부결'), proposed: -30, stage: 'discarded', stageDay: -1, plenary: -1, result: '부결' });
    doc.pr1 = seed.law({ title: t('오늘 공포 내일 시행 법'), promulgated: 0, effective: 1 });
    doc.pr2 = seed.law({ title: t('엿새 전 공포 삼십일 뒤 시행 법'), promulgated: -6, effective: 30 });
    doc.pr3 = seed.law({ title: t('이레 전 공포 오늘 시행 법'), promulgated: -7, effective: 0 });
    doc.pr4 = seed.law({ title: t('스무날 전 공포 서른하루 뒤 시행 법'), promulgated: -20, effective: 31 });
    doc.en1 = seed.bill({ title: t('새 산업 진흥법안'), lawName: `요약시험 ${T} 새 산업 진흥법`, revisionType: '제정', proposed: -15, stage: 'committee', stageDay: -12 });
    // 키워드 소급 — 제목에 낱말(W). 기준 날짜가 오늘을 포함한 90일 안인 것만
    doc.k1 = seed.bill({ title: `소급${W} 관리법 일부개정법률안`, proposed: -89 });
    doc.k2 = seed.bill({ title: `소급${W} 지원법 일부개정법률안`, proposed: -90 });
    doc.k3 = seed.bill({ title: `소급${W} 폐기된 법률안`, proposed: -5, stage: 'discarded', result: '대안반영폐기' });
    doc.k4 = seed.law({ title: `소급 ${W} 특별법`, revisionType: '제정', promulgated: -3, effective: 20 });
    doc.k5 = seed.bill({ title: `「소급${W.toUpperCase()}」 촉진법 일부개정법률안`, proposed: -10, stageDay: null });
    doc.k6 = seed.bill({ title: `${LAW_A} 일부개정법률안(소급${W} 관련)`, lawName: LAW_A, proposed: -4 });
    seed.flush();
  }, 180_000);

  afterAll(() => seed.cleanup());

  it('⑬ 열람자는 모든 경로 403, 로그인 없으면 401 — 편집자는 연다', async () => {
    const id = randomUUID();
    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/regulatory/summary'],
      ['GET', '/regulatory/items'],
      ['PATCH', `/regulatory/items/${id}`, { state: 'done' }],
      ['POST', '/regulatory/items', { documentId: doc.nb1 }],
      ['GET', '/regulatory/documents'],
      ['GET', '/regulatory/keywords'],
      ['POST', '/regulatory/keywords', { keyword: `열람자${W}` }],
      ['DELETE', `/regulatory/keywords/${id}`],
    ];
    for (const [method, path, json] of routes) {
      expect((await api(path, { method, token: viewer.token, json })).status, `열람자 ${method} ${path}`).toBe(403);
      expect((await api(path, { method, json })).status, `로그인 없이 ${method} ${path}`).toBe(401);
    }
    expect([reviewItemCount(tid(a)), (await get('/regulatory/keywords')).keywords.length], '거절된 요청이 아무것도 남기지 않는다').toEqual([0, 0]);
    expect((await api('/regulatory/summary', { token: editor.token })).status).toBe(200);
  });

  it('요약 — 최근 7일 숫자, 원천별 수집 상태, 우리 회사 검토 항목 수와 키워드 수', async () => {
    const s = await get('/regulatory/summary');
    expect(Object.keys(s).sort()).toEqual(['briefing', 'items', 'keywords', 'sources']);
    expect(Object.keys(s.briefing).sort()).toEqual(['days', 'newBills', 'plenaryPassed', 'promulgated', 'upcoming']);
    expect(s.briefing.days).toBe(7);
    expect(s.items).toEqual({ open: 0, reviewing: 0 });
    expect(s.keywords).toBe(0);
    expect((s.sources as Array<{ code: string }>).map((x) => x.code).sort()).toEqual(['assembly_bill', 'moleg_law']);
    for (const src of s.sources) expect(Object.keys(src).sort()).toEqual(['attribution', 'code', 'configured', 'documents', 'lastSuccessAt', 'name', 'stale']);
  });

  it('⑭ 요약 숫자와 preset 목록의 건수가 같다 — 경계: 오늘 포함 7일, 폐기·부결 제외, 내일부터 30일', async () => {
    const s = await get('/regulatory/summary');
    const expected = {
      newBills: pick('nb1', 'nb2', 'fb1'), // 이레 전(nb3)과 철회(nb4)는 빠진다
      plenaryPassed: pick('pp1', 'pp2'), // 이레 전(pp3)과 부결(pp4)은 빠진다. 공포까지 간 것(pp2)은 의결일로 센다
      promulgated: pick('pr1', 'pr2'), // 법령만 — 공포된 법률안(pp2)은 아니다
      upcoming: pick('pr1', 'pr2'), // 오늘 시행(pr3)과 서른하루 뒤(pr4)는 빠진다
    };
    for (const [preset, mine] of Object.entries(expected)) {
      const all = await docs(`preset=${preset}&limit=1`);
      expect(all.total, `${preset}: 요약 숫자와 목록 건수`).toBe(s.briefing[preset]);
      const tagged = await docs(`preset=${preset}&q=${q}&limit=100`);
      expect(ids(tagged.documents), preset).toEqual(mine);
      expect(tagged.total, preset).toBe(mine.length);
      expect(s.briefing[preset], preset).toBeGreaterThanOrEqual(mine.length);
      // preset 은 type·days 를 무시한다
      expect((await docs(`preset=${preset}&q=${q}&type=${preset === 'upcoming' ? 'bill' : 'law'}&days=90&limit=100`)).total, preset).toBe(mine.length);
    }
  });

  it('전체 동향 — 기간(오늘 포함 N일, 기준 날짜는 단계 날짜 → 제안일 → 공포일)·종류·검색어로 거르고 기준 날짜 내림차순', async () => {
    const all = await docs(`q=${q}&limit=100`);
    expect({ total: all.total, page: all.page, limit: all.limit }).toEqual({ total: 14, page: 1, limit: 100 });
    const week = await docs(`q=${q}&days=7&limit=100`);
    expect(ids(week.documents)).toEqual(pick('nb1', 'nb2', 'nb4', 'fb1', 'pp1', 'pp2', 'pp4', 'pr1', 'pr2'));
    expect((await docs(`q=${q}&days=90&limit=100`)).total).toBe(14);
    expect(ids((await docs(`q=${q}&type=law&limit=100`)).documents)).toEqual(pick('pr1', 'pr2', 'pr3', 'pr4'));
    expect(ids((await docs(`q=${q}&type=bill&days=7&limit=100`)).documents)).toEqual(pick('nb1', 'nb2', 'nb4', 'fb1', 'pp1', 'pp2', 'pp4'));

    const base = all.documents.map((d) => d.stageDate ?? d.proposedDate ?? d.promulgatedDate ?? '');
    expect(base).toEqual([...base].sort().reverse());
    expect(base[0]).toBe(dayFromToday(0));
    expect(all.documents.find((d) => d.id === doc.fb1)).toMatchObject({ stageDate: null, proposedDate: dayFromToday(-3), itemId: null });

    // 검색어는 공백·기호·대소문자를 무시한다
    expect((await docs(`q=${encodeURIComponent(`요약 시험${T.toUpperCase()} 「오늘」제안`)}&limit=100`)).documents.map((d) => d.id)).toEqual([doc.nb1]);
    expect((await docs(`q=${encodeURIComponent(`없는말${T}`)}`)).total).toBe(0);

    // 쪽 나누기 — 겹치지도 빠지지도 않는다
    const pages = [await docs(`q=${q}&limit=5&page=1`), await docs(`q=${q}&limit=5&page=2`), await docs(`q=${q}&limit=5&page=3`)];
    expect(pages.map((p) => p.documents.length)).toEqual([5, 5, 4]);
    expect(pages.flatMap((p) => p.documents.map((d) => d.id))).toEqual(all.documents.map((d) => d.id));
  });

  it('목록 거르기 값이 틀리면 400 — 빈 값은 주지 않은 것으로 본다', async () => {
    for (const bad of ['days=15', 'days=abc', 'type=notice', 'preset=all', 'page=0', 'page=1.5', 'limit=0', 'limit=101', 'limit=abc', `q=${'가'.repeat(101)}`, 'sort=title']) {
      expect((await api(`/regulatory/documents?${bad}`, { token: a.token })).status, bad).toBe(400);
    }
    for (const bad of ['state=all', 'state=open&state=done', 'page=0', 'limit=101']) {
      expect((await api(`/regulatory/items?${bad}`, { token: a.token })).status, bad).toBe(400);
    }
    const blank = await docs(`type=&q=&days=&preset=&page=&limit=`);
    expect({ page: blank.page, limit: blank.limit }).toEqual({ page: 1, limit: 20 });
    expect((await items('state=&page=&limit=')).limit).toBe(20);
  });

  it('① ⑤ 관심 키워드를 더하면 최근 90일 문서에 바로 맞춘다 — 알림은 없다', async () => {
    const res = await addKeyword(`  소급${W}  `);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(['keyword', 'matched']);
    expect(res.body.keyword).toMatchObject({ keyword: KEYWORD });
    expect(Object.keys(res.body.keyword).sort()).toEqual(['createdAt', 'id', 'keyword']);
    expect(res.body.matched, '89일 전·공포 법령·단계 날짜가 빈 것·연결 법령의 법률안 — 90일 전과 폐기는 빠진다').toBe(4);
    keywordId = res.body.keyword.id as string;

    const mine = await items();
    expect(mine.items.map((i) => i.document.id).sort()).toEqual(pick('k1', 'k4', 'k5', 'k6'));
    expect(mine.counts).toEqual({ open: 4, reviewing: 0, done: 0, dismissed: 0 });
    const of = (id: string) => mine.items.find((i) => i.document.id === id)!;
    expect(of(doc.k1)).toMatchObject({ state: 'open', suggestedAction: 'check', matchReasons: [{ type: 'keyword', keyword: KEYWORD }], updatedBy: null, stageChangedAt: null });
    expect(of(doc.k4)).toMatchObject({ suggestedAction: 'enact', matchReasons: [{ type: 'keyword', keyword: KEYWORD }] }); // 제정 법령
    expect(of(doc.k5).matchReasons).toEqual([{ type: 'keyword', keyword: KEYWORD }]); // 제목의 기호·대소문자가 달라도
    // 키워드로 닿은 문서가 우리가 연결한 법령의 법률안이면 그 까닭도 함께 — 개정 검토
    expect(of(doc.k6)).toMatchObject({ suggestedAction: 'amend', matchReasons: [{ type: 'law', lawId: lawA.id, lawName: LAW_A, links: 1, mentions: 0 }, { type: 'keyword', keyword: KEYWORD }] });

    expect(trendNoticeCount(tid(a)), '키워드 소급은 알리지 않는다').toBe(0);
    expect(await get('/regulatory/keywords')).toEqual({ keywords: [res.body.keyword], max: 30 });
    expect(await get('/regulatory/summary')).toMatchObject({ items: { open: 4, reviewing: 0 }, keywords: 1 });
    // 전체 동향의 줄에 이미 담은 항목 id 가 실린다
    const rows = (await docs(`q=${encodeURIComponent(W)}&days=90&limit=100`)).documents;
    expect(rows.find((d) => d.id === doc.k1)?.itemId).toBe(of(doc.k1).id);
    expect(rows.find((d) => d.id === doc.k3)?.itemId).toBeNull();
  });

  it('① 키워드 검증 — 2~30자, 기호뿐이면 400, 표기만 다른 같은 키워드는 409', async () => {
    const dup = await addKeyword(`소 급·${W.toUpperCase()}`);
    expect(dup.status, JSON.stringify(dup.body)).toBe(409);
    expect(dup.body).toMatchObject({ code: 'KEYWORD_DUPLICATE', statusCode: 409 });
    expect(String(dup.body.message)).toContain(KEYWORD);
    for (const bad of ['· ·', '( )', '법', '「법」', '가'.repeat(31), '', '   ', undefined, null, ['연차'], { keyword: '연차' }]) {
      const res = await addKeyword(bad);
      expect(res.status, `${JSON.stringify(bad)} → ${JSON.stringify(res.body)}`).toBe(400);
    }
    expect((await api('/regulatory/keywords', { method: 'POST', token: a.token, json: { keyword: `정상${W}`, tenantId: tid(b) } })).status, '모르는 칸').toBe(400);
    expect((await get('/regulatory/keywords')).keywords.length).toBe(1);
    expect(reviewItemCount(tid(a))).toBe(4);
  });

  it('③ 직접 담기 — 새로 담으면 201, 다시 담으면 같은 항목 200. 제정안은 제정 검토', async () => {
    const first = await addItem(doc.nb1);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body).toMatchObject({ state: 'open', suggestedAction: 'check', matchReasons: [{ type: 'manual' }], memo: null, stageChangedAt: null, updatedBy: { id: a.user.id } });
    expect(first.body.document).toMatchObject({ id: doc.nb1, docType: 'bill', certainty: 'proposal' });
    const again = await addItem(doc.nb1);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(again.body.matchReasons).toEqual([{ type: 'manual' }]);

    const enact = await addItem(doc.en1, editor.token);
    expect(enact.status).toBe(201);
    expect(enact.body).toMatchObject({ suggestedAction: 'enact', updatedBy: { id: editor.id, name: '편집 담당' } });
    // 폐기된 법률안도 사람이 고르면 담긴다(저절로 맞추는 쪽만 거른다)
    expect((await addItem(doc.nb4)).status).toBe(201);

    expect((await addItem(randomUUID())).status, '없는 문서').toBe(404);
    for (const bad of ['not-a-uuid', '', undefined, 12]) expect((await addItem(bad)).status, JSON.stringify(bad)).toBe(400);
    expect(reviewItemCount(tid(a))).toBe(7);
    expect(trendNoticeCount(tid(a))).toBe(0);
  });

  it('③ 상태·메모 고치기 — 고친 사람을 적고 단계 바뀜 표시를 지운다', async () => {
    const item = (await itemOf(doc.k1))!;
    sql(`UPDATE regulatory_review_items SET stage_changed_at = now() WHERE id = '${item.id}';`);
    expect((await itemOf(doc.k1))!.stageChangedAt).not.toBeNull();

    const res = await patch(item.id, { state: 'reviewing', memo: '  인사팀에 확인 요청  ' }, editor.token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ id: item.id, state: 'reviewing', memo: '인사팀에 확인 요청', stageChangedAt: null, updatedBy: { id: editor.id, name: '편집 담당' } });
    expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.parse(item.updatedAt));
    expect(res.body.matchReasons).toEqual(item.matchReasons);

    // 메모만 — 상태는 그대로. 빈 문자열이면 지운다
    expect((await patch(item.id, { memo: '' })).body).toMatchObject({ state: 'reviewing', memo: null, updatedBy: { id: a.user.id } });
    expect((await patch(item.id, { memo: '다시 적은 메모' })).body.memo).toBe('다시 적은 메모');
    expect((await patch(item.id, { memo: null })).body.memo, 'null 도 지움으로 읽는다').toBeNull();
    expect((await patch(item.id, { state: 'done' })).body).toMatchObject({ state: 'done', memo: null });
    expect((await patch(item.id, { state: 'reviewing', memo: '가'.repeat(2000) })).status).toBe(200);

    for (const bad of [{ state: 'closed' }, { memo: '가'.repeat(2001) }, { memo: 12 }, { memo: ['메모'] }, {}, { state: null }, { state: 'done', tenantId: tid(b) }]) {
      expect((await patch(item.id, bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    expect((await patch(randomUUID(), { state: 'done' })).status).toBe(404);
    expect((await patch('not-a-uuid', { state: 'done' })).status).toBe(404);
    expect((await itemOf(doc.k1))!).toMatchObject({ state: 'reviewing', memo: '가'.repeat(2000) });
  });

  it("③ ⑪ '해당 없음' 항목을 다시 담으면 확인 전으로 돌아오고 직접 담음 까닭이 붙는다 — 키워드 소급은 되살리지 않는다", async () => {
    const k5 = (await itemOf(doc.k5))!;
    const k4 = (await itemOf(doc.k4))!;
    expect((await patch(k5.id, { state: 'dismissed', memo: '우리와 무관' })).body.state).toBe('dismissed');
    expect((await patch(k4.id, { state: 'dismissed' })).body.state).toBe('dismissed');

    // 같은 문서들에 맞는 다른 키워드를 더한다 — 이미 있는 항목은 새로 세지 않고, 해당 없음은 그대로 둔다
    const second = await addKeyword(W);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.matched).toBe(0);
    expect(await itemOf(doc.k5, 'dismissed')).toMatchObject({ state: 'dismissed', memo: '우리와 무관', matchReasons: [{ type: 'keyword', keyword: KEYWORD }] });
    expect((await itemOf(doc.k6))!.matchReasons).toEqual([
      { type: 'law', lawId: lawA.id, lawName: LAW_A, links: 1, mentions: 0 },
      { type: 'keyword', keyword: KEYWORD },
      { type: 'keyword', keyword: W },
    ]);

    const back = await addItem(doc.k5);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body).toMatchObject({ id: k5.id, state: 'open', memo: '우리와 무관', updatedBy: { id: a.user.id } });
    expect(back.body.matchReasons).toEqual([{ type: 'keyword', keyword: KEYWORD }, { type: 'manual' }]);
    expect((await addItem(doc.k5)).body.matchReasons, '다시 눌러도 까닭이 겹쳐 쌓이지 않는다').toEqual([{ type: 'keyword', keyword: KEYWORD }, { type: 'manual' }]);
  });

  it('검토 항목 목록 — 기본은 확인 전·검토 중, 상태별 수는 거르지 않은 전체, 쪽 나누기', async () => {
    const active = await items();
    expect(active.counts).toEqual({ open: 5, reviewing: 1, done: 0, dismissed: 1 });
    expect(active.total).toBe(6);
    expect(active.items.every((i) => i.state === 'open' || i.state === 'reviewing')).toBe(true);
    expect((await items('state=active&limit=100')).items.map((i) => i.id)).toEqual(active.items.map((i) => i.id));
    // 만든 때 내림차순(단계 바뀜 표시가 없을 때)
    const created = active.items.map((i) => i.createdAt);
    expect(created).toEqual([...created].sort().reverse());

    expect((await items('state=dismissed')).items.map((i) => i.document.id)).toEqual([doc.k4]);
    expect((await items('state=reviewing')).items.map((i) => i.document.id)).toEqual([doc.k1]);
    expect((await items('state=done')).total).toBe(0);

    const pages = [await items('limit=4&page=1'), await items('limit=4&page=2'), await items('limit=4&page=3')];
    expect(pages.map((p) => [p.items.length, p.total, p.page, p.limit])).toEqual([[4, 6, 1, 4], [2, 6, 2, 4], [0, 6, 3, 4]]);
    expect(pages.flatMap((p) => p.items.map((i) => i.id))).toEqual(active.items.map((i) => i.id));

    // 단계가 바뀐 항목이 맨 앞에 온다
    const last = active.items[active.items.length - 1];
    sql(`UPDATE regulatory_review_items SET stage_changed_at = now() WHERE id = '${last.id}';`);
    expect((await items()).items[0].id).toBe(last.id);
    sql(`UPDATE regulatory_review_items SET stage_changed_at = NULL WHERE id = '${last.id}';`);
  });

  it('⑥ ⑫ 다른 회사의 검토 항목·키워드는 404 — 목록에도 섞이지 않는다', async () => {
    const mine = (await itemOf(doc.k1))!;
    expect(await items('limit=100', b.token)).toMatchObject({ items: [], total: 0, counts: { open: 0, reviewing: 0, done: 0, dismissed: 0 } });
    expect(await get('/regulatory/keywords', b.token)).toEqual({ keywords: [], max: 30 });
    expect(await get('/regulatory/summary', b.token)).toMatchObject({ items: { open: 0, reviewing: 0 }, keywords: 0 });

    const stolen = await patch(mine.id, { state: 'dismissed', memo: '남의 회사가 고침' }, b.token);
    expect(stolen.status, JSON.stringify(stolen.body)).toBe(404);
    expect((await api(`/regulatory/keywords/${keywordId}`, { method: 'DELETE', token: b.token })).status).toBe(404);
    expect((await itemOf(doc.k1))!).toMatchObject({ state: mine.state, memo: mine.memo });
    expect((await get('/regulatory/keywords')).keywords.map((k: { id: string }) => k.id)).toContain(keywordId);

    // 같은 문서를 다른 회사가 담으면 그 회사의 항목이 따로 생긴다 — 서로의 목록·'이미 담음' 표시에 보이지 않는다
    const theirs = await addItem(doc.k1, b.token);
    expect(theirs.status).toBe(201);
    expect(theirs.body.id).not.toBe(mine.id);
    expect(theirs.body.matchReasons).toEqual([{ type: 'manual' }]);
    const word = encodeURIComponent(W);
    const seenByB = (await docs(`q=${word}&days=90&limit=100`, b.token)).documents;
    expect(seenByB.find((d) => d.id === doc.k1)?.itemId).toBe(theirs.body.id);
    expect(seenByB.filter((d) => d.itemId).length, '다른 회사가 담은 문서는 담지 않은 것으로 보인다').toBe(1);
    expect((await docs(`q=${word}&days=90&limit=100`)).documents.find((d) => d.id === doc.k1)?.itemId).toBe(mine.id);
    expect((await items('limit=100', b.token)).items.map((i) => i.id)).toEqual([theirs.body.id]);
    expect((await patch(theirs.body.id, { state: 'done' })).status, '우리 회사도 남의 항목은 못 고친다').toBe(404);
  });

  it('① 키워드를 지워도 이미 만든 검토 항목은 남는다 — 없는 키워드는 404', async () => {
    const before = reviewItemCount(tid(a));
    const res = await api(`/regulatory/keywords/${keywordId}`, { method: 'DELETE', token: editor.token });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect((await get('/regulatory/keywords')).keywords.map((k: { keyword: string }) => k.keyword)).toEqual([W]);
    expect(reviewItemCount(tid(a))).toBe(before);
    expect((await itemOf(doc.k6))!.matchReasons).toContainEqual({ type: 'keyword', keyword: KEYWORD });
    expect((await api(`/regulatory/keywords/${keywordId}`, { method: 'DELETE', token: a.token })).status).toBe(404);
    expect((await api('/regulatory/keywords/not-a-uuid', { method: 'DELETE', token: a.token })).status).toBe(404);
    // 지운 키워드는 다시 등록할 수 있다 — 이미 있는 항목은 새로 세지 않는다
    const again = await addKeyword(KEYWORD);
    expect(again.status).toBe(201);
    expect(again.body.matched).toBe(0);
  });

  it('① 회사마다 30개까지 — 31번째는 400(KEYWORD_LIMIT), 지우면 다시 등록할 수 있다', async () => {
    const rows = Array.from({ length: 29 }, (_, i) => `('${randomUUID()}', '${tid(b)}', '한도${W}${i}', '한도${W}${i}')`);
    sql(`INSERT INTO regulatory_watch_keywords (id, tenant_id, keyword, keyword_key) VALUES ${rows.join(', ')};`);
    const thirtieth = await addKeyword(`한도${W}끝`, b.token);
    expect(thirtieth.status, JSON.stringify(thirtieth.body)).toBe(201);
    const over = await addKeyword(`한도${W}넘침`, b.token);
    expect(over.status, JSON.stringify(over.body)).toBe(400);
    expect(over.body).toMatchObject({ code: 'KEYWORD_LIMIT', statusCode: 400 });
    // 이미 있는 키워드를 다시 넣으면 상한보다 중복을 먼저 알린다
    expect((await addKeyword(`한도${W}끝`, b.token)).body).toMatchObject({ code: 'KEYWORD_DUPLICATE' });
    const list = await get('/regulatory/keywords', b.token);
    expect([list.keywords.length, list.max]).toEqual([30, 30]);
    // 다른 회사의 상한과는 무관하다
    expect((await addKeyword(`한도${W}우리`)).status).toBe(201);

    expect((await api(`/regulatory/keywords/${thirtieth.body.keyword.id}`, { method: 'DELETE', token: b.token })).status).toBe(200);
    expect((await addKeyword(`한도${W}넘침`, b.token)).status).toBe(201);
  });

  it('동시에 눌러도 30개를 넘지 않는다 — 하나는 등록, 하나는 상한', async () => {
    const list = await get('/regulatory/keywords', b.token);
    expect((await api(`/regulatory/keywords/${list.keywords[0].id}`, { method: 'DELETE', token: b.token })).status).toBe(200); // 29개로
    const slow = `경합${W}하나`;
    const drop = sleepTrigger('regkw', 'regulatory_watch_keywords', 'BEFORE', 'INSERT', `NEW.keyword = '${slow}'`, 1.5);
    try {
      const first = addKeyword(slow, b.token);
      await waitForSleep('regkw');
      const second = addKeyword(`경합${W}둘`, b.token);
      await waitForBlockedBy('regkw');
      const [r1, r2] = await Promise.all([first, second]);
      expect([r1.status, r2.status], JSON.stringify([r1.body, r2.body])).toEqual([201, 400]);
      expect(r2.body.code).toBe('KEYWORD_LIMIT');
    } finally {
      drop();
    }
    expect((await get('/regulatory/keywords', b.token)).keywords.length).toBe(30);
  });

  it('같은 키워드를 동시에 눌러도 하나만 등록된다 — 뒤의 것은 409(중복)', async () => {
    const word = `경합${W}같은말`;
    const drop = sleepTrigger('regkw', 'regulatory_watch_keywords', 'BEFORE', 'INSERT', `NEW.keyword = '${word}'`, 1.5);
    try {
      const first = addKeyword(word);
      await waitForSleep('regkw');
      const second = addKeyword(` ${word} `);
      await waitForBlockedBy('regkw');
      const [r1, r2] = await Promise.all([first, second]);
      expect([r1.status, r2.status], JSON.stringify([r1.body, r2.body])).toEqual([201, 409]);
      expect(r2.body.code).toBe('KEYWORD_DUPLICATE');
    } finally {
      drop();
    }
  });

  it('직접 담기를 동시에 두 번 눌러도 항목은 하나다 — 뒤의 것은 같은 항목을 200 으로 받는다', async () => {
    const drop = sleepTrigger('regitem', 'regulatory_review_items', 'BEFORE', 'INSERT', `NEW.tenant_id = '${tid(a)}' AND NEW.document_id = '${doc.pr1}'`, 1.5);
    try {
      const first = addItem(doc.pr1);
      await waitForSleep('regitem');
      const second = addItem(doc.pr1, editor.token);
      await waitForBlockedBy('regitem');
      const [r1, r2] = await Promise.all([first, second]);
      expect([r1.status, r2.status], JSON.stringify([r1.body, r2.body])).toEqual([201, 200]);
      expect(r2.body.id).toBe(r1.body.id);
    } finally {
      drop();
    }
    expect(Number(sql(`SELECT count(*) FROM regulatory_review_items WHERE tenant_id = '${tid(a)}' AND document_id = '${doc.pr1}';`))).toBe(1);
  });

  it('다른 쓰기가 오래 걸리면 기다리다 409(잠시 뒤 다시) — 500 이나 끝없는 기다림이 아니다', async () => {
    const item = (await itemOf(doc.k1))!;
    const word = `경합${W}느린말`;
    const drop = sleepTrigger('regkw', 'regulatory_watch_keywords', 'BEFORE', 'INSERT', `NEW.keyword = '${word}'`, 4.5);
    try {
      const slow = addKeyword(word);
      await waitForSleep('regkw');
      const started = Date.now();
      const blocked = await patch(item.id, { memo: '기다리는 수정' });
      expect(blocked.status, JSON.stringify(blocked.body)).toBe(409);
      expect(String(blocked.body.message)).toContain(BUSY);
      expect(Date.now() - started).toBeLessThan(4_400);
      expect((await slow).status).toBe(201);
    } finally {
      drop();
    }
    expect((await itemOf(doc.k1))!.memo, '거절된 수정은 남지 않는다').toBe(item.memo);
    expect((await patch(item.id, { memo: '이제 고쳐진다' })).status).toBe(200);
  });

  it('고객사 API 는 알림을 만들지 않는다 — 키워드 소급·직접 담기·상태 고치기 모두', () => {
    expect([trendNoticeCount(tid(a)), trendNoticeCount(tid(b))]).toEqual([0, 0]);
  });
});
