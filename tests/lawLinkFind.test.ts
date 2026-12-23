import { describe, expect, it } from 'vitest';
import { BULK_CONFIRM_MAX, type PolicySuggestResult, type SuggestedLinkRow } from '../apps/web/src/api/lawLinkFind';
import {
  articleFindNotice,
  bulkBatch,
  findErrorText,
  findView,
  groupSuggestions,
  isBulkSelectable,
  linkEditPatch,
  listCounts,
  originKeys,
  policyEmptyLine,
  reasonBadges,
  RELATION_TYPES,
  scannedVersionLine,
  selectedIds,
  toggleUnchecked,
  uncheckAll,
  withNewFlags,
} from '../apps/web/src/lib/lawLinkFind';
import { bulkBusy, bulkPhase, canConfirmNow, escCloses, previewView, resultView, skipParts, staleAfterPreview } from '../apps/web/src/lib/lawLinkBulk';
import { RELATION_TYPE_LABEL } from '../apps/web/src/api/lawLinks';

/*
 * 규정 단위 법령 인용 찾기·한꺼번에 확정의 화면 계산 (T-166, SRS LAW-26).
 * 잘못되면 사람이 확인하지 않은 연결이 확정되거나(미리 선택), 확정하면 무엇이 생기는지를 틀리게 알린다(미리 보기 문구).
 */

let seq = 0;
const row = (over: Partial<SuggestedLinkRow> = {}): SuggestedLinkRow => ({
  id: `L${++seq}`,
  articleId: 'A1',
  articleLabel: '제1조(목적)',
  articleOrder: 1,
  lawId: 'LAW1',
  lawName: '근로기준법',
  lawArticleId: 'LA60',
  lawArticleLabel: '제60조',
  evidenceText: '「근로기준법」 제60조에 따라',
  relationType: 'citation',
  scope: null,
  confidence: 0.9,
  suggestSource: 'pattern',
  suggestDetail: { rule: 'article', via: 'name', explicit: true },
  explicit: true,
  isNew: false,
  ...over,
});
const loose = (over: Partial<SuggestedLinkRow> = {}) => row({ explicit: false, suggestDetail: { rule: 'article', via: 'same', explicit: false }, ...over });

describe('추천 목록 묶기 (T-166)', () => {
  it('조문별로 묶고 규정 안 순서로 늘어놓는다 — 같은 조문 안에서는 서버가 준 순서 그대로', () => {
    const a = row({ id: 'a', articleId: 'A7', articleLabel: '제7조(휴가)', articleOrder: 7 });
    const b = row({ id: 'b', articleId: 'A2', articleLabel: '제2조(정의)', articleOrder: 2 });
    const c = row({ id: 'c', articleId: 'A7', articleLabel: '제7조(휴가)', articleOrder: 7 });
    const d = row({ id: 'd', articleId: 'A2', articleLabel: '제2조(정의)', articleOrder: 2 });
    const groups = groupSuggestions([a, b, c, d]);
    expect(groups.map((g) => g.articleId)).toEqual(['A2', 'A7']);
    expect(groups.map((g) => g.articleLabel)).toEqual(['제2조(정의)', '제7조(휴가)']);
    expect(groups[0].rows.map((r) => r.id)).toEqual(['b', 'd']);
    expect(groups[1].rows.map((r) => r.id)).toEqual(['a', 'c']);
  });

  it('순서 값이 같으면 조문 표기로 가른다, 빈 목록은 빈 묶음', () => {
    const groups = groupSuggestions([
      row({ articleId: 'B', articleLabel: '제3조의2(특례)', articleOrder: 3 }),
      row({ articleId: 'A', articleLabel: '제3조(수당)', articleOrder: 3 }),
    ]);
    expect(groups.map((g) => g.articleId)).toEqual(['A', 'B']);
    expect(groupSuggestions([])).toEqual([]);
  });
});

describe('미리 선택 규칙 — 명시 인용만 한꺼번에 확정한다 (T-166)', () => {
  it('서버가 적어 둔 explicit 이 참인 줄만 고를 수 있다 — 근거 문구나 까닭을 화면이 다시 읽어 넓히지 않는다', () => {
    expect(isBulkSelectable(row())).toBe(true);
    expect(isBulkSelectable(loose())).toBe(false);
    // 까닭에는 명시 인용이라고 적혀 있어도 서버가 꺼낸 값이 거짓이면 고르지 못한다
    expect(isBulkSelectable(row({ explicit: false, suggestDetail: { rule: 'article', via: 'name', explicit: true } }))).toBe(false);
    // 참이 아닌 값(글자·숫자·빈 값)은 참으로 치지 않는다
    for (const odd of ['true', 1, null, undefined]) expect(isBulkSelectable({ explicit: odd as unknown as boolean })).toBe(false);
  });

  it('명시 인용은 미리 선택돼 있고 사용자가 푼 것만 빠진다 — 나머지는 풀지 않아도 선택되지 않는다', () => {
    const rows = [row({ id: 'e1' }), loose({ id: 'n1' }), row({ id: 'e2' }), loose({ id: 'n2' })];
    expect(selectedIds(rows, new Set())).toEqual(['e1', 'e2']);
    expect(selectedIds(rows, new Set(['e1']))).toEqual(['e2']);
    expect(selectedIds(rows, new Set(['e1', 'e2']))).toEqual([]);
    expect(selectedIds([loose(), loose()], new Set())).toEqual([]);
  });

  it('고르기·풀기 — 고를 수 없는 줄은 눌러도 바뀌지 않고, 받은 집합은 고치지 않는다', () => {
    const e = row({ id: 'e1' });
    const before = new Set<string>();
    const off = toggleUnchecked(before, e);
    expect([...off]).toEqual(['e1']);
    expect(before.size).toBe(0);
    expect([...toggleUnchecked(off, e)]).toEqual([]);
    expect([...toggleUnchecked(before, loose({ id: 'n1' }))]).toEqual([]);
  });

  it("'선택 모두 해제'는 고를 수 있는 줄만 푼 것으로 적는다", () => {
    const rows = [row({ id: 'e1' }), loose({ id: 'n1' }), row({ id: 'e2' })];
    expect([...uncheckAll(rows)]).toEqual(['e1', 'e2']);
    expect(selectedIds(rows, uncheckAll(rows))).toEqual([]);
  });

  it('한 번에 보내는 수는 서버 상한(200)까지 — 넘으면 앞에서부터 보내고 남은 수를 알린다', () => {
    expect(BULK_CONFIRM_MAX).toBe(200);
    const ids = Array.from({ length: 201 }, (_, i) => `id${i}`);
    const batch = bulkBatch(ids);
    expect(batch.ids).toHaveLength(200);
    expect(batch.ids[0]).toBe('id0');
    expect(batch.ids[199]).toBe('id199');
    expect(batch.rest).toBe(1);
    expect(bulkBatch(ids.slice(0, 200))).toEqual({ ids: ids.slice(0, 200), rest: 0 });
    expect(bulkBatch([])).toEqual({ ids: [], rest: 0 });
  });

  it('목록 머리의 숫자 — 전체, 한꺼번에 확정할 수 있는 것, 고른 것, 새 추천', () => {
    const rows = [row({ id: 'e1', isNew: true }), loose({ id: 'n1', isNew: true }), row({ id: 'e2' })];
    expect(listCounts(rows, new Set(['e2']))).toEqual({ total: 3, explicit: 2, selected: 1, fresh: 2 });
    expect(listCounts([], new Set())).toEqual({ total: 0, explicit: 0, selected: 0, fresh: 0 });
  });

  it("목록을 다시 받아도 '새 추천' 표시는 이번 찾기가 만든 것에만 남는다", () => {
    const listed = [row({ id: 'x', isNew: false }), row({ id: 'y', isNew: false }), row({ id: 'z', isNew: true })];
    const marked = withNewFlags(listed, new Set(['y']));
    expect(marked.map((r) => [r.id, r.isNew])).toEqual([
      ['x', false],
      ['y', true],
      ['z', false],
    ]);
    expect(listed[1].isNew).toBe(false); // 받은 줄은 고치지 않는다
  });
});

describe('까닭 배지와 출처 표시 (T-166)', () => {
  const ids = (detail: Parameters<typeof reasonBadges>[0]) => reasonBadges(detail).map((b) => `${b.id}:${b.tone}`);

  it('명시 인용은 초록 배지 하나 — 약칭·범위·열거는 참고로 덧붙는다', () => {
    expect(ids({ rule: 'article', via: 'name', explicit: true })).toEqual(['explicit:ok']);
    expect(ids({ rule: 'article', via: 'abbr', explicit: true })).toEqual(['explicit:ok', 'abbr:plain']);
    expect(ids({ rule: 'range', via: 'name', explicit: true })).toEqual(['explicit:ok', 'range:plain']);
    expect(ids({ rule: 'list', via: 'abbr', explicit: true })).toEqual(['explicit:ok', 'abbr:plain', 'list:plain']);
  });

  it('명시 인용이 아니면 사람이 확인할 까닭을 보인다 — 줄임 표기·같은 법·부정문, 까닭이 따로 없으면 확인 필요', () => {
    expect(ids({ rule: 'article', via: 'alias', explicit: false })).toEqual(['alias:warn']);
    expect(ids({ rule: 'article', via: 'same', explicit: false })).toEqual(['same:warn']);
    expect(ids({ rule: 'article', via: 'name', explicit: false, negated: true })).toEqual(['negated:warn']);
    expect(ids({ rule: 'range', via: 'same', explicit: false, negated: true })).toEqual(['same:warn', 'range:plain', 'negated:warn']);
    expect(ids({ rule: 'article', via: 'name', explicit: false })).toEqual(['review:warn']);
    expect(ids({ rule: 'list', via: 'abbr', explicit: false })).toEqual(['abbr:plain', 'list:plain', 'review:warn']);
  });

  it('찾은 방식 기록이 없는 옛 추천은 기록 없음 하나', () => {
    expect(ids(null)).toEqual(['unknown:plain']);
    expect(ids(undefined)).toEqual(['unknown:plain']);
  });

  it('확정된 연결의 추천 출처·확정 방식 — 서버가 싣지 않았으면 그리지 않고, 실었는데 비었거나 모르는 값이면 기록 없음', () => {
    expect(originKeys({})).toBeNull();
    expect(originKeys({ suggestSource: 'pattern', confirmMethod: 'bulk' })).toEqual({ source: 'lawLinkFind.source.pattern', method: 'lawLinkFind.method.bulk' });
    expect(originKeys({ suggestSource: 'person', confirmMethod: 'single' })).toEqual({ source: 'lawLinkFind.source.person', method: 'lawLinkFind.method.single' });
    expect(originKeys({ suggestSource: 'ai', confirmMethod: null })).toEqual({ source: 'lawLinkFind.source.ai', method: 'lawLinkFind.method.unknown' });
    expect(originKeys({ suggestSource: null, confirmMethod: null })).toEqual({ source: 'lawLinkFind.source.unknown', method: 'lawLinkFind.method.unknown' });
    expect(originKeys({ suggestSource: 'robot' as never, confirmMethod: 'batch' as never })).toEqual({ source: 'lawLinkFind.source.unknown', method: 'lawLinkFind.method.unknown' });
  });
});

describe('조문 하나 찾기의 결과 문구 (T-166·T-165)', () => {
  it('훑은 버전 — 시행 중인 버전인지, 시행 중인 버전이 없어 가장 최근 버전인지, 읽을 버전이 없는지', () => {
    expect(scannedVersionLine({ id: 'v', versionNum: 3, basis: 'current' })).toEqual({ key: 'lawLinkFind.scanned.current', vars: { n: 3 } });
    expect(scannedVersionLine({ id: 'v', versionNum: 2, basis: 'latest' })).toEqual({ key: 'lawLinkFind.scanned.latest', vars: { n: 2 } });
    expect(scannedVersionLine(null)).toEqual({ key: 'lawLinkFind.scanned.none' });
    // 이 값을 싣지 않는 서버의 응답 — 아무것도 그리지 않는다
    expect(scannedVersionLine(undefined)).toBeNull();
  });

  it('새 추천이 있으면 그 수, 없으면 까닭을 가른다 — 인용은 있었는지, 아예 없었는지', () => {
    expect(articleFindNotice({ created: [{}, {}] as never, scanned: 5 })).toEqual({ tone: 'ok', line: { key: 'lawLinkFind.article.created', vars: { n: 2 } } });
    expect(articleFindNotice({ created: [], scanned: 3 })).toEqual({ tone: 'info', line: { key: 'lawLinkFind.article.noNew', vars: { n: 3 } } });
    expect(articleFindNotice({ created: [], scanned: 0 })).toEqual({ tone: 'info', line: { key: 'lawLinkFind.article.none' } });
    expect(articleFindNotice({ created: [], scanned: 0, unregistered: [] })).toEqual({ tone: 'info', line: { key: 'lawLinkFind.article.none' } });
  });

  it('새 추천이 없고 등록되지 않은 법령이 있으면 등록하라고 알린다 — 그 인용을 찾은 수에 넣었든 아니든 같다', () => {
    const unregistered = [{ name: '산업안전보건법', count: 2 }];
    expect(articleFindNotice({ created: [], scanned: 0, unregistered })).toEqual({ tone: 'info', line: { key: 'lawLinkFind.article.unregistered' } });
    expect(articleFindNotice({ created: [], scanned: 2, unregistered })).toEqual({ tone: 'info', line: { key: 'lawLinkFind.article.unregistered' } });
    // 새 추천이 있으면 그것을 먼저 알린다(등록되지 않은 법령은 아래 목록이 보인다)
    expect(articleFindNotice({ created: [{}] as never, scanned: 3, unregistered }).line.key).toBe('lawLinkFind.article.created');
  });
});

describe('규정 전체 찾기 창이 보일 것 (T-166)', () => {
  const scanData = (over: Partial<PolicySuggestResult> = {}): PolicySuggestResult => ({
    policyId: 'P1',
    articles: 12,
    created: 2,
    scanned: 7,
    mentions: 1,
    unregistered: [{ name: '산업안전보건법', count: 3 }],
    suggestions: [],
    truncated: false,
    ...over,
  });

  it('응답을 받기 전에는 찾는 중, 받지 못했으면 실패', () => {
    expect(findView({ data: undefined, isError: false }, undefined)).toEqual({ status: 'loading' });
    expect(findView({ data: undefined, isError: true }, undefined)).toEqual({ status: 'error' });
  });

  it('요약은 찾기 응답의 숫자 그대로, 목록은 조문 순서로', () => {
    const late = row({ id: 'late', articleId: 'A9', articleLabel: '제9조', articleOrder: 9 });
    const early = row({ id: 'early', articleId: 'A2', articleLabel: '제2조', articleOrder: 2 });
    const view = findView({ data: scanData({ suggestions: [late, early], truncated: true }), isError: false }, undefined);
    expect(view).toMatchObject({
      status: 'ready',
      summary: { articles: 12, created: 2, scanned: 7, mentions: 1, unregistered: [{ name: '산업안전보건법', count: 3 }], truncated: true },
    });
    expect(view.status === 'ready' && view.rows.map((r) => r.id)).toEqual(['early', 'late']);
  });

  it("확정한 뒤 새로 받은 목록이 있으면 그것을 보인다 — 확정한 줄은 빠지고 '새 추천' 표시는 남는다", () => {
    const fresh = row({ id: 'fresh', isNew: true });
    const done = row({ id: 'done', isNew: true });
    const old = loose({ id: 'old' });
    const scan = { data: scanData({ suggestions: [fresh, done, old] }), isError: false };
    const listed = [{ ...fresh, isNew: false }, { ...old }];
    const view = findView(scan, { suggestions: listed });
    expect(view.status === 'ready' && view.rows.map((r) => [r.id, r.isNew])).toEqual([
      ['fresh', true],
      ['old', false],
    ]);
    // 새로 받은 목록이 비었으면 빈 목록이다 — 찾기 응답의 옛 목록으로 돌아가지 않는다
    const emptied = findView(scan, { suggestions: [] });
    expect(emptied.status === 'ready' && emptied.rows).toEqual([]);
  });

  it('잘림 안내는 지금 보이는 목록을 준 응답을 따른다 — 확정으로 줄어 다 보이면 내리고, 새로 받은 목록이 잘렸으면 올린다', () => {
    const truncatedOf = (scanTruncated: boolean, list: Parameters<typeof findView>[1]) => {
      const view = findView({ data: scanData({ suggestions: [row({ id: 'a' })], truncated: scanTruncated }), isError: false }, list);
      return view.status === 'ready' && view.summary.truncated;
    };
    // 찾았을 때는 잘렸지만, 확정한 뒤 새로 받은 목록은 다 실렸다
    expect(truncatedOf(true, { suggestions: [], truncated: false })).toBe(false);
    // 찾았을 때는 다 실렸지만(그사이 다른 사람이 찾아 추천이 늘었다) 새로 받은 목록은 잘렸다
    expect(truncatedOf(false, { suggestions: [], truncated: true })).toBe(true);
    // 목록 응답에 그 칸이 없으면(찾기가 넣어 준 목록, 그 칸을 싣기 전의 서버) 찾기 응답의 값 그대로
    expect(truncatedOf(true, { suggestions: [] })).toBe(true);
    expect(truncatedOf(false, { suggestions: [] })).toBe(false);
    expect(truncatedOf(true, undefined)).toBe(true);
    // 참·거짓이 아닌 값은 읽지 않는다
    expect(truncatedOf(false, { suggestions: [], truncated: 'yes' } as unknown as Parameters<typeof findView>[1])).toBe(false);
  });

  it('새로 받은 응답에 목록 칸이 빠져 있으면 찾기 응답의 목록을 보인다', () => {
    const scan = { data: scanData({ suggestions: [row({ id: 'kept' })] }), isError: false };
    const view = findView(scan, {} as unknown as Parameters<typeof findView>[1]);
    expect(view.status === 'ready' && view.rows.map((r) => r.id)).toEqual(['kept']);
  });

  it('결과를 받은 뒤 다시 찾다 실패해도 앞 결과를 보인다', () => {
    const view = findView({ data: scanData({ suggestions: [row({ id: 'kept' })] }), isError: true }, undefined);
    expect(view.status === 'ready' && view.rows.map((r) => r.id)).toEqual(['kept']);
  });

  it('응답에 목록 칸이 빠져 있어도 빈 목록으로 읽는다', () => {
    const broken = { policyId: 'P1', articles: 1, created: 0, scanned: 0, mentions: 0 } as unknown as PolicySuggestResult;
    expect(findView({ data: broken, isError: false }, undefined)).toEqual({
      status: 'ready',
      summary: { articles: 1, created: 0, scanned: 0, mentions: 0, unregistered: [], truncated: false },
      rows: [],
    });
  });

  it('추천이 하나도 없을 때의 한 줄 — 등록할 법령 > 이미 처리한 인용 > 이름만 언급 > 인용 없음', () => {
    const unregistered = [{ name: '산업안전보건법', count: 1 }];
    expect(policyEmptyLine({ scanned: 4, mentions: 2, unregistered })).toEqual({ key: 'lawLinkFind.empty.unregistered' });
    expect(policyEmptyLine({ scanned: 4, mentions: 2, unregistered: [] })).toEqual({ key: 'lawLinkFind.empty.handled', vars: { n: 4 } });
    expect(policyEmptyLine({ scanned: 0, mentions: 2, unregistered: [] })).toEqual({ key: 'lawLinkFind.empty.mentionsOnly' });
    expect(policyEmptyLine({ scanned: 0, mentions: 0, unregistered: [] })).toEqual({ key: 'lawLinkFind.empty.none' });
  });

  it('실패 문구 — 서버가 사람에게 쓴 글(한글)만 그대로 보이고, 경로나 검증기의 영문은 화면이 정한 글로 바꾼다', () => {
    const fallback = '법령 인용을 찾지 못했습니다.';
    const refused = (message: unknown, status = 400) => ({ response: { status, data: { message } } });
    expect(findErrorText(refused('규정을 찾을 수 없습니다.', 404), fallback)).toBe('규정을 찾을 수 없습니다.');
    expect(findErrorText(refused(['한 번에 200건까지 확정할 수 있습니다.']), fallback)).toBe('한 번에 200건까지 확정할 수 있습니다.');
    expect(findErrorText(refused('Cannot POST /api/law-links/suggest-policy', 404), fallback)).toBe(fallback);
    expect(findErrorText(refused(['linkIds must contain no more than 200 elements']), fallback)).toBe(fallback);
    expect(findErrorText(refused('Internal server error', 500), fallback)).toBe(fallback);
    expect(findErrorText(new Error('Network Error'), fallback)).toBe(fallback);
    expect(findErrorText(null, fallback)).toBe(fallback);
  });
});

describe('한꺼번에 확정 미리 보기와 결과 (T-166)', () => {
  const none = { notExplicit: 0, notSuggested: 0, notFound: 0 };

  it("미리 보기 — '확정하면 개정 후보 N건이 생깁니다', 0건이면 '지금 생길 개정 후보는 없습니다'", () => {
    const some = previewView({ confirmable: 5, skipped: 0, skippedDetail: none, candidates: 3 });
    expect(some.confirmable).toEqual({ key: 'lawLinkFind.preview.confirmable', vars: { n: 5 } });
    expect(some.candidates).toEqual({ key: 'lawLinkFind.preview.candidates', vars: { n: 3 } });
    expect(some.hint).toEqual({ key: 'lawLinkFind.preview.candidatesHint' });
    expect(some.canConfirm).toBe(true);
    expect(some.skipped).toBeNull();
    expect(some.skipParts).toEqual([]);

    const zero = previewView({ confirmable: 5, skipped: 0, skippedDetail: none, candidates: 0 });
    expect(zero.candidates).toEqual({ key: 'lawLinkFind.preview.noCandidates' });
    expect(zero.hint).toEqual({ key: 'lawLinkFind.preview.noCandidatesHint' });
    expect(zero.canConfirm).toBe(true);
  });

  it('미리 보기 — 건너뛰는 수와 까닭(0건인 까닭은 뺀다), 확정할 것이 없으면 확정을 누를 수 없다', () => {
    const view = previewView({ confirmable: 2, skipped: 3, skippedDetail: { notExplicit: 2, notSuggested: 0, notFound: 1 }, candidates: 1 });
    expect(view.skipped).toEqual({ key: 'lawLinkFind.preview.skipped', vars: { n: 3 } });
    expect(view.skipParts).toEqual([
      { key: 'lawLinkFind.skip.notExplicit', vars: { n: 2 } },
      { key: 'lawLinkFind.skip.notFound', vars: { n: 1 } },
    ]);
    const nothing = previewView({ confirmable: 0, skipped: 4, skippedDetail: { notExplicit: 0, notSuggested: 4, notFound: 0 }, candidates: 0 });
    expect(nothing.confirmable).toEqual({ key: 'lawLinkFind.preview.nothing' });
    expect(nothing.canConfirm).toBe(false);
    expect(nothing.skipParts).toEqual([{ key: 'lawLinkFind.skip.notSuggested', vars: { n: 4 } }]);
    // 까닭별 수가 오지 않아도 건너뛴 수는 보인다
    expect(skipParts(undefined)).toEqual([]);
    expect(previewView({ confirmable: 1, skipped: 2, candidates: 0 }).skipped).toEqual({ key: 'lawLinkFind.preview.skipped', vars: { n: 2 } });
  });

  it('결과 — 확정 N건과 생긴 개정 후보 N건(개정 검토로 가는 길), 후보가 없으면 그렇다고 적는다', () => {
    const made = resultView({ confirmed: 4, skipped: 1, skippedDetail: { notExplicit: 0, notSuggested: 1, notFound: 0 }, candidates: 2, failed: false });
    expect(made.confirmed).toEqual({ key: 'lawLinkFind.result.confirmed', vars: { n: 4 } });
    expect(made.candidates).toEqual({ key: 'lawLinkFind.result.candidates', vars: { n: 2 } });
    expect(made.toAmendments).toBe(true);
    expect(made.failed).toBe(false);
    expect(made.skipped).toEqual({ key: 'lawLinkFind.result.skipped', vars: { n: 1 } });
    expect(made.skipParts).toEqual([{ key: 'lawLinkFind.skip.notSuggested', vars: { n: 1 } }]);

    const quiet = resultView({ confirmed: 4, skipped: 0, skippedDetail: none, candidates: 0, failed: false });
    expect(quiet.candidates).toEqual({ key: 'lawLinkFind.result.noCandidates' });
    expect(quiet.toAmendments).toBe(false);
    expect(quiet.skipped).toBeNull();
  });

  it("결과 — 후보 만들기가 실패했으면 실패를 알리고 '생긴 후보는 없습니다'라고 하지 않는다, 확정한 것이 없으면 그렇다고 적는다", () => {
    const failed = resultView({ confirmed: 3, skipped: 0, skippedDetail: none, candidates: 0, failed: true });
    expect(failed.failed).toBe(true);
    expect(failed.candidates).toBeNull();
    const partly = resultView({ confirmed: 3, skipped: 0, skippedDetail: none, candidates: 1, failed: true });
    expect(partly.failed).toBe(true);
    expect(partly.candidates).toEqual({ key: 'lawLinkFind.result.candidates', vars: { n: 1 } });
    const nothing = resultView({ confirmed: 0, skipped: 2, skippedDetail: { notExplicit: 0, notSuggested: 2, notFound: 0 }, candidates: 0, failed: false });
    expect(nothing.confirmed).toEqual({ key: 'lawLinkFind.result.none' });
    expect(nothing.candidates).toBeNull();
  });

  it('확인 창의 단계 — 미리 보기를 받는 중 → 확정을 기다림 → 확정하는 중 → 끝, 실패는 따로', () => {
    const idle = { data: undefined, isPending: false, isError: false };
    const preview = { confirmable: 1, skipped: 0, candidates: 0 };
    const result = { confirmed: 1, skipped: 0, candidates: 0, failed: false };
    expect(bulkPhase({ ...idle, isPending: true }, idle)).toBe('previewing');
    expect(bulkPhase({ ...idle, isError: true }, idle)).toBe('previewFailed');
    expect(bulkPhase({ ...idle, data: preview }, idle)).toBe('ready');
    expect(bulkPhase({ ...idle, data: preview }, { ...idle, isPending: true })).toBe('confirming');
    expect(bulkPhase({ ...idle, data: preview }, { ...idle, isError: true })).toBe('confirmFailed');
    expect(bulkPhase({ ...idle, data: preview }, { ...idle, data: result })).toBe('done');
    // 확정하는 동안에만 창을 닫지 못한다 — 미리 보기는 아무것도 바꾸지 않으므로 받는 중에도 닫을 수 있다
    expect(['previewing', 'previewFailed', 'ready', 'confirming', 'confirmFailed', 'done'].filter((p) => bulkBusy(p as never))).toEqual(['confirming']);
  });

  it('확정 요청은 미리 보기를 받았고 확정할 연결이 있을 때만 보낸다 — 확정이 실패한 뒤에는 다시 보낼 수 있다', () => {
    const preview = { confirmable: 2, skipped: 0, candidates: 1 };
    const phases = ['previewing', 'previewFailed', 'ready', 'confirming', 'confirmFailed', 'done'] as const;
    expect(phases.filter((p) => canConfirmNow(p, preview))).toEqual(['ready', 'confirmFailed']);
    // 미리 보기가 없으면 어느 단계에서도 보내지 않는다
    expect(phases.filter((p) => canConfirmNow(p, undefined))).toEqual([]);
    // 확정할 것이 없다고 했으면 보내지 않는다
    expect(phases.filter((p) => canConfirmNow(p, { ...preview, confirmable: 0, skipped: 2 }))).toEqual([]);
  });
});

describe('창을 닫을 때 (T-166)', () => {
  it('Esc 는 맨 위 창 하나만 닫는다 — 법령 등록 창은 스스로 닫고, 확정하는 동안에는 아무것도 닫지 않는다', () => {
    expect(escCloses({ register: false, bulk: false, locked: false })).toBe('find');
    expect(escCloses({ register: false, bulk: true, locked: false })).toBe('bulk');
    expect(escCloses({ register: false, bulk: true, locked: true })).toBe('none');
    expect(escCloses({ register: true, bulk: false, locked: false })).toBe('none');
    expect(escCloses({ register: true, bulk: true, locked: false })).toBe('none');
  });

  it('미리 보기가 건너뛸 것이 있다고 했는데 확정하지 않고 닫으면 목록을 새로 받는다 — 확정했으면 이미 받고 있다', () => {
    const preview = { confirmable: 1, skipped: 2, candidates: 0 };
    const result = { confirmed: 1, skipped: 2, candidates: 0, failed: false };
    expect(staleAfterPreview(preview, undefined)).toBe(true);
    expect(staleAfterPreview({ ...preview, skipped: 0 }, undefined)).toBe(false);
    expect(staleAfterPreview(preview, result)).toBe(false);
    expect(staleAfterPreview(undefined, undefined)).toBe(false);
  });
});

describe('관계 유형·적용 범위 수정에서 보낼 값 (T-166)', () => {
  const link = { relationType: 'citation' as const, scope: '정규직에 한함' };

  it('바뀐 것만 보낸다 — 바뀐 것이 없으면 보내지 않는다', () => {
    expect(linkEditPatch(link, { relationType: 'citation', scope: '정규직에 한함' })).toBeNull();
    expect(linkEditPatch(link, { relationType: 'citation', scope: '  정규직에 한함  ' })).toBeNull();
    expect(linkEditPatch(link, { relationType: 'reference', scope: '정규직에 한함' })).toEqual({ relationType: 'reference' });
    expect(linkEditPatch(link, { relationType: 'citation', scope: ' 계약직 포함 ' })).toEqual({ scope: '계약직 포함' });
    expect(linkEditPatch(link, { relationType: 'delegation', scope: '계약직 포함' })).toEqual({ relationType: 'delegation', scope: '계약직 포함' });
  });

  it('적용 범위를 비우면 빈 글을 보낸다(범위 없음), 원래 없던 범위를 비워 둔 것은 바뀐 것이 아니다', () => {
    expect(linkEditPatch(link, { relationType: 'citation', scope: '   ' })).toEqual({ scope: '' });
    expect(linkEditPatch({ relationType: 'citation', scope: null }, { relationType: 'citation', scope: '' })).toBeNull();
    expect(linkEditPatch({ relationType: 'citation', scope: null }, { relationType: 'citation', scope: '전 직원' })).toEqual({ scope: '전 직원' });
  });

  it('고르는 관계 유형은 연결 추가 칸과 같은 다섯 가지, 같은 순서다', () => {
    expect([...RELATION_TYPES]).toEqual(Object.keys(RELATION_TYPE_LABEL));
  });
});
