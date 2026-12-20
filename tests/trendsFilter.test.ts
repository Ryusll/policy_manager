import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_TRENDS_FILTER,
  TRENDS_PAGE_SIZE,
  TRENDS_SEARCH_MAX,
  documentsParams,
  filterDocType,
  listScrollStep,
  movesToList,
  parseTrendsQuery,
  patchTrendsFilter,
  trendsQuery,
  type ListScrollState,
  type TrendsFilter,
} from '../apps/web/src/lib/trendsFilter';
import {
  REGULATORY_KEYWORDS_KEY,
  REGULATORY_SUMMARY_KEY,
  isRegulatoryListKey,
  regulatoryDocumentsKey,
  regulatoryItemsKey,
} from '../apps/web/src/api/regulatory';
import { REGULATORY_ADMIN_RUNS_KEY, REGULATORY_ADMIN_STATUS_KEY } from '../apps/web/src/api/regulatoryAdmin';

/*
 * 입법 동향 화면의 거르기 조건 ↔ 주소 쿼리(T-243) — 요약 칸·대시보드에서 조건이 걸린 채로 들어오고 뒤로 가기에도 남는다.
 */
const parse = (query: string) => parseTrendsQuery(new URLSearchParams(query));
const filter = (over: Partial<TrendsFilter> = {}): TrendsFilter => ({ ...DEFAULT_TRENDS_FILTER, ...over });

describe('주소 쿼리 → 거르기 조건 (T-243)', () => {
  it('쿼리가 없으면 기본 화면 — 검토 항목 탭, 확인 전·검토 중, 전체 종류, 최근 30일, 첫 쪽', () => {
    expect(parse('')).toEqual({ tab: 'items', state: 'active', type: 'all', days: 30, q: '', preset: null, page: 1 });
    expect(parse('')).toEqual(DEFAULT_TRENDS_FILTER);
  });

  it('요약 칸의 주소는 전체 동향 탭에 preset 을 건다', () => {
    expect(parse('tab=all&preset=newBills')).toMatchObject({ tab: 'all', preset: 'newBills', page: 1 });
    for (const preset of ['newBills', 'plenaryPassed', 'promulgated', 'upcoming']) expect(parse(`tab=all&preset=${preset}`).preset, preset).toBe(preset);
  });

  it('주소에 적힌 조건을 모두 읽는다', () => {
    expect(parse('tab=all&type=law&days=90&q=%EA%B0%9C%EC%9D%B8%EC%A0%95%EB%B3%B4&page=3')).toEqual({
      tab: 'all',
      state: 'active',
      type: 'law',
      days: 90,
      q: '개인정보',
      preset: null,
      page: 3,
    });
    expect(parse('state=dismissed&page=2')).toMatchObject({ tab: 'items', state: 'dismissed', page: 2 });
  });

  it('모르는 값·깨진 값은 기본값으로 읽는다 — 남이 준 주소로 화면이 깨지지 않는다', () => {
    const odd = parse('tab=admin&state=open&type=rule&days=14&preset=all&page=0');
    expect(odd).toEqual(DEFAULT_TRENDS_FILTER);
    for (const page of ['-1', '1.5', 'abc', '', '1e9', '100001']) expect(parse(`page=${page}`).page, page).toBe(1);
    expect(parse('days=7abc').days).toBe(30);
  });

  it('검색어는 앞뒤 공백을 떼고 서버가 받는 길이(100자)로 자른다', () => {
    expect(parse('q=%20%20근로%20%20').q).toBe('근로');
    expect(parse(`q=${'가'.repeat(150)}`).q).toHaveLength(TRENDS_SEARCH_MAX);
    expect(TRENDS_SEARCH_MAX).toBe(100);
  });
});

describe('거르기 조건 → 주소 쿼리 (T-243)', () => {
  it('기본값은 주소에 적지 않는다 — /trends 가 기본 화면', () => {
    expect(trendsQuery(DEFAULT_TRENDS_FILTER)).toBe('');
    expect(trendsQuery(filter({ tab: 'all' }))).toBe('tab=all');
  });

  it('요약 칸이 거는 주소와 같은 꼴로 적는다', () => {
    expect(trendsQuery(filter({ tab: 'all', preset: 'plenaryPassed' }))).toBe('tab=all&preset=plenaryPassed');
  });

  it('읽은 것을 다시 적으면 같은 조건이 나온다', () => {
    const cases: TrendsFilter[] = [
      filter(),
      filter({ tab: 'all', type: 'bill', days: 7, q: '개인정보 보호', page: 4 }),
      filter({ tab: 'all', preset: 'upcoming', q: '세법', page: 2 }),
      filter({ state: 'done', page: 3 }),
    ];
    for (const f of cases) expect(parse(trendsQuery(f)), JSON.stringify(f)).toEqual(f);
  });
});

describe('조건 고치기 (T-243)', () => {
  it('쪽 번호를 함께 주지 않으면 첫 쪽으로 간다 — 3쪽에서 조건을 바꾸면 빈 화면이 나온다', () => {
    const at3 = filter({ tab: 'all', page: 3 });
    expect(patchTrendsFilter(at3, { type: 'bill' }).page).toBe(1);
    expect(patchTrendsFilter(at3, { q: '세법' }).page).toBe(1);
    expect(patchTrendsFilter(filter({ page: 3 }), { state: 'done' }).page).toBe(1);
    expect(patchTrendsFilter(at3, { tab: 'items' }).page).toBe(1);
    expect(patchTrendsFilter(at3, { page: 4 }).page).toBe(4);
  });

  it('종류나 기간을 고르면 요약에서 건 preset 이 풀린다 — 서버는 preset 이 있으면 종류·기간을 보지 않는다', () => {
    const preset = filter({ tab: 'all', preset: 'newBills' });
    expect(patchTrendsFilter(preset, { type: 'law' })).toMatchObject({ preset: null, type: 'law' });
    expect(patchTrendsFilter(preset, { days: 90 })).toMatchObject({ preset: null, days: 90 });
    // 지금 고른 것과 같은 값을 눌러도 풀린다
    expect(patchTrendsFilter(preset, { type: 'all' }).preset).toBeNull();
  });

  it('검색어·쪽 넘기기는 preset 을 남긴다, "조건 풀기"는 preset 만 지운다', () => {
    const preset = filter({ tab: 'all', preset: 'newBills', type: 'law', days: 90 });
    expect(patchTrendsFilter(preset, { q: '세법' }).preset).toBe('newBills');
    expect(patchTrendsFilter(preset, { page: 2 }).preset).toBe('newBills');
    expect(patchTrendsFilter(preset, { preset: null })).toMatchObject({ preset: null, type: 'law', days: 90, page: 1 });
  });
});

describe('전체 동향 조회에 보내는 값 (T-243)', () => {
  it('preset 이 걸렸으면 종류·기간을 보내지 않는다, 검색어는 함께 보낸다', () => {
    expect(documentsParams(filter({ tab: 'all', preset: 'promulgated', type: 'bill', days: 7, q: ' 세법 ', page: 2 }))).toEqual({
      preset: 'promulgated',
      q: '세법',
      page: 2,
      limit: TRENDS_PAGE_SIZE,
    });
  });

  it('preset 이 없으면 기간은 늘 보내고, 종류는 전체가 아닐 때만, 검색어는 있을 때만', () => {
    expect(documentsParams(filter({ tab: 'all' }))).toEqual({ days: 30, page: 1, limit: 20 });
    expect(documentsParams(filter({ tab: 'all', type: 'law', days: 90, q: '세법' }))).toEqual({ type: 'law', days: 90, q: '세법', page: 1, limit: 20 });
    expect(documentsParams(filter({ q: '   ' }))).not.toHaveProperty('q');
  });

  it('지금 조건이 보는 문서 종류 — preset 이면 그 preset 의 종류', () => {
    expect(filterDocType({ preset: null, type: 'all' })).toBeNull();
    expect(filterDocType({ preset: null, type: 'law' })).toBe('law');
    expect(filterDocType({ preset: 'newBills', type: 'law' })).toBe('bill');
    expect(filterDocType({ preset: 'upcoming', type: 'bill' })).toBe('law');
  });

  it('조회 키는 조건이 다르면 다르고, 모두 regulatory 로 시작한다 — 담기·상태 고치기 뒤에 함께 다시 읽힌다', () => {
    const a = regulatoryDocumentsKey(documentsParams(filter({ tab: 'all' })));
    const b = regulatoryDocumentsKey(documentsParams(filter({ tab: 'all', preset: 'newBills' })));
    const c = regulatoryDocumentsKey(documentsParams(filter({ tab: 'all', q: '세법' })));
    expect(new Set([a, b, c].map((k) => JSON.stringify(k))).size).toBe(3);
    for (const key of [a, b, c, regulatoryItemsKey({ state: 'active', page: 1 })]) expect(key[0]).toBe('regulatory');
    expect(regulatoryItemsKey({ state: 'active', page: 1 })).not.toEqual(regulatoryItemsKey({ state: 'done', page: 1 }));
    expect(regulatoryItemsKey({ state: 'active', page: 1 })).not.toEqual(regulatoryItemsKey({ state: 'active', page: 2 }));
  });
});

/*
 * 요약 칸을 누르거나 쪽을 넘기면 화면을 탭 자리로 옮긴다 — 목록이 화면 아래에 있어 바뀐 것이 보이지 않는다.
 * 실제 화면에서 확인한 것: 목록을 받는 동안에는 '불러오는 중'으로 화면이 짧아져 바로 옮기면 탭이 화면 가운데에 멈춘다.
 */
describe('목록 자리로 옮기기 (T-243)', () => {
  const all = (over: Partial<TrendsFilter> = {}) => filter({ tab: 'all', ...over });

  it('처음 들어올 때 — 조건 없이 들어오면 옮기지 않고, 요약 조건이 걸린 주소(대시보드의 숫자)로 들어오면 옮긴다', () => {
    expect(movesToList(null, filter())).toBe(false);
    expect(movesToList(null, all())).toBe(false);
    expect(movesToList(null, all({ page: 3 }))).toBe(false);
    expect(movesToList(null, all({ preset: 'newBills' }))).toBe(true);
  });

  it('요약 칸을 눌러 조건이 새로 걸리면 옮긴다 — 다른 칸으로 바꿔도, 같은 조건에서 검색어를 바꾸면 옮기지 않는다', () => {
    expect(movesToList(filter(), all({ preset: 'newBills' }))).toBe(true);
    expect(movesToList(all({ preset: 'newBills' }), all({ preset: 'upcoming' }))).toBe(true);
    expect(movesToList(all({ preset: 'newBills' }), all({ preset: 'newBills', q: '세법' }))).toBe(false);
    expect(movesToList(all({ preset: 'newBills' }), all({ preset: 'newBills' }))).toBe(false);
    // 조건이 주소에 남은 채 검토 항목 탭에 있을 때는 그 조건이 걸린 목록이 보이지 않는다
    expect(movesToList(filter(), filter({ tab: 'items', preset: 'newBills' }))).toBe(false);
    expect(movesToList(all({ preset: 'newBills' }), filter({ tab: 'items', preset: 'newBills' }))).toBe(false);
    // 조건을 푼 것은 그 단추 앞에 서 있다
    expect(movesToList(all({ preset: 'newBills' }), all())).toBe(false);
  });

  it('같은 요약 칸을 다시 눌러도 옮긴다 — 검토 항목 탭에 갔다가 눌렀을 때(조건이 주소에 남아 있다)', () => {
    const onItemsTab = filter({ tab: 'items', preset: 'newBills' });
    expect(movesToList(onItemsTab, all({ preset: 'newBills' }))).toBe(true);
    expect(movesToList(filter({ tab: 'items', preset: 'newBills', state: 'done', page: 2 }), all({ preset: 'newBills' }))).toBe(true);
    // 실제 흐름 그대로 — 요약 칸을 누르고, 검토 항목 탭으로 갔다가, 같은 칸을 다시 누른다
    const first = listScrollStep({ seen: filter(), wanted: false, at: 'k1' }, all({ preset: 'newBills' }), false, 'k2');
    expect(first.scroll).toBe(true);
    const away = listScrollStep(first, patchTrendsFilter(all({ preset: 'newBills' }), { tab: 'items' }), false, 'k3');
    expect(away.scroll).toBe(false);
    expect(listScrollStep(away, all({ preset: 'newBills' }), false, 'k4').scroll).toBe(true);
  });

  it('같은 요약 칸을 그 자리에서 다시 눌러도 옮긴다 — 주소는 그대로이고 이동의 이름(location.key)만 바뀐다', () => {
    const cell = all({ preset: 'newBills' });
    expect(movesToList(cell, cell, true)).toBe(true);
    const shown: ListScrollState = { seen: cell, wanted: false, at: 'k1' };
    expect(listScrollStep(shown, cell, false, 'k2')).toEqual({ seen: cell, wanted: false, scroll: true, at: 'k2' });
    // 이동이 없었으면(같은 이름으로 다시 그려졌을 뿐이면) 옮기지 않는다 — 담기 뒤 다시 읽기 등
    expect(listScrollStep(shown, cell, false, 'k1').scroll).toBe(false);
    // 목록을 받는 중이면 받은 뒤로 미룬다
    const waiting = listScrollStep(shown, cell, true, 'k2');
    expect(waiting).toEqual({ seen: cell, wanted: true, scroll: false, at: 'k2' });
    expect(listScrollStep(waiting, cell, false, 'k2').scroll).toBe(true);
  });

  it('요약 조건이 걸려 있지 않으면 같은 주소로 다시 들어와도 옮기지 않는다 — 메뉴의 입법 동향을 다시 누른 때 등', () => {
    expect(movesToList(all(), all(), true)).toBe(false);
    expect(movesToList(filter(), filter(), true)).toBe(false);
    expect(listScrollStep({ seen: all(), wanted: false, at: 'k1' }, all(), false, 'k2').scroll).toBe(false);
    expect(listScrollStep({ seen: filter({ state: 'done' }), wanted: false, at: 'k1' }, filter({ state: 'done' }), false, 'k2').scroll).toBe(false);
    // 처음 들어온 화면은 다시 누른 것이 아니다
    expect(listScrollStep({ seen: null, wanted: false }, all(), false, 'k1')).toEqual({ seen: all(), wanted: false, scroll: false, at: 'k1' });
  });

  it('같은 목록에서 쪽만 넘기면 옮긴다 — 앞으로도 뒤로도, 검토 항목 탭에서도', () => {
    expect(movesToList(all(), all({ page: 2 }))).toBe(true);
    expect(movesToList(all({ page: 3 }), all({ page: 2 }))).toBe(true);
    expect(movesToList(filter({ state: 'done' }), filter({ state: 'done', page: 2 }))).toBe(true);
    expect(movesToList(all({ preset: 'upcoming', q: '세법' }), all({ preset: 'upcoming', q: '세법', page: 2 }))).toBe(true);
  });

  it('조건을 바꿔 쪽이 1로 돌아간 것은 쪽 넘김이 아니다 — 누른 단추 앞에 서 있으므로 옮기지 않는다', () => {
    const before = all({ page: 3 });
    expect(movesToList(before, all({ type: 'law' }))).toBe(false);
    expect(movesToList(before, all({ days: 90 }))).toBe(false);
    expect(movesToList(before, all({ q: '세법' }))).toBe(false);
    expect(movesToList(before, filter({ tab: 'items' }))).toBe(false);
    expect(movesToList(filter({ page: 2 }), filter({ state: 'dismissed' }))).toBe(false);
    // 실제 흐름 그대로 — 3쪽에서 종류를 고른다
    expect(movesToList(before, patchTrendsFilter(before, { type: 'law' }))).toBe(false);
    expect(movesToList(before, patchTrendsFilter(before, { page: 4 }))).toBe(true);
  });

  it('목록을 받는 동안에는 미루고, 받은 뒤에 한 번만 옮긴다', () => {
    const start: ListScrollState = { seen: filter(), wanted: false };
    const clicked = all({ preset: 'newBills' });
    // 요약 칸을 누른 직후 — 목록을 받는 중
    const waiting = listScrollStep(start, clicked, true);
    expect(waiting).toEqual({ seen: clicked, wanted: true, scroll: false });
    // 받는 중에 다시 그려져도 기다린다
    expect(listScrollStep(waiting, clicked, true)).toEqual({ seen: clicked, wanted: true, scroll: false });
    // 받았다 — 옮기고 잊는다
    const done = listScrollStep(waiting, clicked, false);
    expect(done).toEqual({ seen: clicked, wanted: false, scroll: true });
    // 그 뒤 다시 그려져도(담기 뒤 다시 읽기 등) 또 옮기지 않는다
    expect(listScrollStep(done, clicked, false).scroll).toBe(false);
    expect(listScrollStep(done, clicked, true)).toEqual({ seen: clicked, wanted: false, scroll: false });
  });

  it('이미 받아 둔 목록이면 바로 옮기고, 옮길 일이 없으면 받는 중이든 아니든 움직이지 않는다', () => {
    expect(listScrollStep({ seen: all(), wanted: false }, all({ page: 2 }), false)).toEqual({ seen: all({ page: 2 }), wanted: false, scroll: true });
    expect(listScrollStep({ seen: null, wanted: false }, filter(), false).scroll).toBe(false);
    expect(listScrollStep({ seen: all(), wanted: false }, all({ type: 'law' }), true)).toEqual({ seen: all({ type: 'law' }), wanted: false, scroll: false });
    expect(listScrollStep({ seen: all(), wanted: false }, all({ type: 'law' }), false).scroll).toBe(false);
  });

  it('기다리던 중에 조건이 또 바뀌어도 옮길 일은 남는다 — 받은 뒤에 옮긴다', () => {
    const waiting = listScrollStep({ seen: filter(), wanted: false }, all({ preset: 'newBills' }), true);
    const searched = listScrollStep(waiting, all({ preset: 'newBills', q: '세법' }), true);
    expect(searched.wanted).toBe(true);
    expect(listScrollStep(searched, all({ preset: 'newBills', q: '세법' }), false).scroll).toBe(true);
  });

  it('받는 중인지는 목록 조회(검토 항목·전체 동향)만 본다 — 요약·키워드·통합 관리 조회는 목록의 높이를 바꾸지 않는다', () => {
    expect(isRegulatoryListKey(regulatoryItemsKey({ state: 'active', page: 1 }))).toBe(true);
    expect(isRegulatoryListKey(regulatoryDocumentsKey(documentsParams(all({ preset: 'newBills' }))))).toBe(true);
    for (const key of [REGULATORY_SUMMARY_KEY, REGULATORY_KEYWORDS_KEY, REGULATORY_ADMIN_STATUS_KEY, REGULATORY_ADMIN_RUNS_KEY, ['amendments', 'items'], []]) {
      expect(isRegulatoryListKey(key), JSON.stringify(key)).toBe(false);
    }
  });

  it('화면은 이 판단을 그대로 쓴다 — 지금 받는 중인지를 물어 넘기고, 옮기라고 할 때만 탭 자리로 간다', () => {
    const root = join(__dirname, '..');
    const hook = readFileSync(join(root, 'apps/web/src/hooks/useTrendsListScroll.ts'), 'utf8');
    expect(hook).toMatch(/listScrollStep\(state\.current, filter, qc\.isFetching\(\{ predicate: isListQuery \}\) > 0, key\)/);
    // 같은 주소로 다시 들어온 것은 이동마다 달라지는 location.key 로 알아본다
    expect(hook).toMatch(/const \{ key \} = useLocation\(\);/);
    expect(hook).toMatch(/const isListQuery = \(q: Query\) => isRegulatoryListKey\(q\.queryKey\);/);
    expect(hook).toMatch(/if \(scroll\) target\.current\?\.scrollIntoView\?\.\(\{ block: 'start' \}\);/);
    // 조회가 끝났을 때 다시 판단하도록 받는 중인 수를 구독한다
    expect(hook).toMatch(/const fetching = useIsFetching\(\{ predicate: isListQuery \}\);/);
    expect(hook).toMatch(/\[qc, target, filter, fetching, key\]/);
    const page = readFileSync(join(root, 'apps/web/src/pages/TrendsPage.tsx'), 'utf8');
    expect(page).toContain('useTrendsListScroll(tabsRef, filter);');
    expect(page).toMatch(/<div ref=\{tabsRef\} className="[^"]*scroll-mt-4[^"]*">/);
  });
});
