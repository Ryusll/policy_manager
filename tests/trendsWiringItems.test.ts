import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { all, choose, deferred, draw, http, local, memoEdit, mutationStates, ok, one, press, refused, resetPress, runEffects, toasts, waiting, type Drawn } from './trendsPress';
import ReviewItemCard from '../apps/web/src/components/trends/ReviewItemCard';
import TrendsReviewItems from '../apps/web/src/components/trends/TrendsReviewItems';
import { REGULATORY_MUTATION, regulatoryItemsKey, type ReviewItem, type ReviewItemList } from '../apps/web/src/api/regulatory';
import { DEFAULT_TRENDS_FILTER, type TrendsFilter } from '../apps/web/src/lib/trendsFilter';
import { MEMO_CLOSED } from '../apps/web/src/lib/trendsWrite';
import { reviewItem, source, textOf } from './trendsKit';

/*
 * 검토 항목 탭의 누르기(T-243, SRS LAW-33·34) — 상태·메모를 고칠 때 무엇을 보내고, 보낸 뒤 무엇을 다시 읽고, 기다리는 동안과
 * 거절됐을 때 화면이 어떻게 되는가. 화면 조각을 그려 그 버튼을 직접 누른다(tests/trendsPress.ts). HTTP 클라이언트만 가짜다.
 */
beforeEach(resetPress);

const BUSY = '입법 동향 검토 항목을 다른 작업이 고치는 중입니다 — 잠시 뒤 다시 시도하세요.';
const select = (e: Drawn) => e.type === 'select';
const textarea = (e: Drawn) => e.type === 'textarea';
const card = (over: Partial<ReviewItem> = {}) => draw(createElement('ul', null, createElement(ReviewItemCard, { item: reviewItem(over) })));
/** 저장이 끝나고 다시 읽기까지 마친 때 */
const settled = (screen: ReturnType<typeof draw>, status: 'success' | 'error' = 'success') => vi.waitFor(() => expect(mutationStates(screen)).toEqual([status]));

describe('검토 항목 카드 — 상태 고르기 (T-243)', () => {
  it('상태를 고르면 그 검토 항목의 id 로 상태만 보내고, 알린 뒤 요약·목록을 다시 읽는다', async () => {
    http.patch.mockReturnValue(ok(reviewItem({ state: 'reviewing' })));
    const screen = card();
    expect(choose(screen, select, 'reviewing')).toBe(true);
    await settled(screen);
    expect(http.patch.mock.calls).toEqual([['/regulatory/items/item-1', { state: 'reviewing' }]]);
    expect(toasts).toEqual([["'검토 중' 상태로 바꿨습니다.", 'success']]);
    expect(screen.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
    // 편집 칸은 건드리지 않는다
    expect(local.setMemo).not.toHaveBeenCalled();
  });

  it('메모를 쓰다가 상태를 고르면 쓰던 글을 같은 요청에 실어 보낸다 — 카드가 목록에서 빠져도 글이 사라지지 않는다', async () => {
    http.patch.mockReturnValue(ok(reviewItem({ state: 'done', memo: '결론: 개정이 필요하다' })));
    memoEdit({ open: true, text: '  결론: 개정이 필요하다 \n' });
    const screen = card();
    choose(screen, select, 'done');
    await settled(screen);
    expect(http.patch.mock.calls).toEqual([['/regulatory/items/item-1', { state: 'done', memo: '결론: 개정이 필요하다' }]]);
    expect(toasts).toEqual([["'검토 완료' 상태로 바꾸고 쓰던 메모도 저장했습니다.", 'success']]);
    // 메모를 보낸 저장이 끝났으니 편집 칸을 닫는다
    expect(local.setMemo.mock.calls).toEqual([[MEMO_CLOSED]]);
  });

  it('편집 칸을 열기만 했거나 저장된 글과 같으면 상태만 보낸다 — 열어 둔 편집 칸은 닫지 않는다', async () => {
    http.patch.mockReturnValue(ok(reviewItem({ state: 'reviewing', memo: '담당 부서에 물어본다' })));
    memoEdit({ open: true, text: '담당 부서에 물어본다  ' });
    const screen = card({ memo: '담당 부서에 물어본다' });
    choose(screen, select, 'reviewing');
    await settled(screen);
    expect(http.patch.mock.calls).toEqual([['/regulatory/items/item-1', { state: 'reviewing' }]]);
    expect(toasts).toEqual([["'검토 중' 상태로 바꿨습니다.", 'success']]);
    expect(local.setMemo).not.toHaveBeenCalled();
  });

  it('저장된 메모를 모두 지운 채 상태를 고르면 메모를 지운다 — 그렇게 알린다', async () => {
    http.patch.mockReturnValue(ok(reviewItem({ state: 'dismissed', memo: null })));
    memoEdit({ open: true, text: '   ' });
    const screen = card({ memo: '담당 부서에 물어본다' });
    choose(screen, select, 'dismissed');
    await settled(screen);
    expect(http.patch.mock.calls).toEqual([['/regulatory/items/item-1', { state: 'dismissed', memo: '' }]]);
    expect(toasts).toEqual([["'해당 없음' 상태로 바꾸고 메모를 지웠습니다.", 'success']]);
  });
});

describe('검토 항목 카드 — 메모 (T-243)', () => {
  it("'메모 쓰기'·'메모 고치기'는 저장된 글로 편집 칸을 열고, 쓰면 그 글을 쥐고, '취소'는 닫는다", () => {
    const closed = card({ memo: '담당 부서에 물어본다' });
    press(closed, 'trends-memo-open');
    expect(local.setMemo.mock.calls).toEqual([[{ open: true, text: '담당 부서에 물어본다' }]]);

    local.setMemo.mockClear();
    memoEdit({ open: true, text: '담당 부서에 물어본다' });
    const open = card({ memo: '담당 부서에 물어본다' });
    expect(one(open, textarea).props.value).toBe('담당 부서에 물어본다');
    choose(open, textarea, '담당 부서에 물어본다. 회신 대기');
    press(open, 'trends-memo-cancel');
    expect(local.setMemo.mock.calls).toEqual([[{ open: true, text: '담당 부서에 물어본다. 회신 대기' }], [MEMO_CLOSED]]);
    // 쓰기·취소는 아무것도 보내지 않는다
    expect(mutationStates(closed)).toEqual([]);
    expect(mutationStates(open)).toEqual([]);
  });

  it("'저장'은 메모만 보내고, 알린 뒤 다시 읽고 편집 칸을 닫는다", async () => {
    http.patch.mockReturnValue(ok(reviewItem({ memo: '취업규칙 제12조와 견준다' })));
    memoEdit({ open: true, text: ' 취업규칙 제12조와 견준다 ' });
    const screen = card();
    expect(press(screen, 'trends-memo-save')).toBe(true);
    await settled(screen);
    expect(http.patch.mock.calls).toEqual([['/regulatory/items/item-1', { memo: '취업규칙 제12조와 견준다' }]]);
    expect(toasts).toEqual([['메모를 저장했습니다.', 'success']]);
    expect(screen.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
    expect(local.setMemo.mock.calls).toEqual([[MEMO_CLOSED]]);
  });

  it("글을 모두 지우고 '저장'하면 메모를 지운다", async () => {
    http.patch.mockReturnValue(ok(reviewItem({ memo: null })));
    memoEdit({ open: true, text: '' });
    const screen = card({ memo: '담당 부서에 물어본다' });
    press(screen, 'trends-memo-save');
    await settled(screen);
    expect(http.patch.mock.calls).toEqual([['/regulatory/items/item-1', { memo: '' }]]);
    expect(toasts).toEqual([['메모를 지웠습니다.', 'success']]);
  });

  it("고친 것이 없으면 '저장'은 잠겨 있다 — 앞뒤 공백만 다른 것도 고친 것이 아니다", () => {
    memoEdit({ open: true, text: ' 담당 부서에 물어본다\n' });
    const screen = card({ memo: '담당 부서에 물어본다' });
    expect(one(screen, 'trends-memo-save').props.disabled).toBe(true);
    expect(press(screen, 'trends-memo-save')).toBe(false);
    expect(mutationStates(screen)).toEqual([]);
  });
});

describe('검토 항목 카드 — 기다리는 동안 (T-243)', () => {
  it('응답을 받은 뒤에도 목록을 다시 받을 때까지는 기다리는 중이다 — 편집 칸도 그 뒤에 닫는다', async () => {
    http.patch.mockReturnValue(ok(reviewItem({ state: 'done', memo: '끝' })));
    memoEdit({ open: true, text: '끝' });
    const screen = card();
    const reread = deferred();
    screen.invalidate.mockReturnValue(reread.promise);
    choose(screen, select, 'done');
    // 저장은 끝나 알림이 떴다 — 목록은 아직 받는 중
    await vi.waitFor(() => expect(toasts).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.invalidate).toHaveBeenCalledTimes(1);
    expect(mutationStates(screen)).toEqual(['pending']);
    expect(local.setMemo).not.toHaveBeenCalled();
    // 목록을 받았다
    reread.resolve();
    await settled(screen);
    expect(local.setMemo.mock.calls).toEqual([[MEMO_CLOSED]]);
  });

  it('상태만 보낸 동안 — 고른 상태를 보이고 다시 고르지 못하게 잠근다. 쓰던 메모는 그대로 두고 "저장하는 중…"이라고 하지 않는다', () => {
    waiting(REGULATORY_MUTATION.saveItem, { state: 'done' });
    memoEdit({ open: true, text: '담당 부서에 물어본다' });
    const screen = card({ state: 'open', memo: '담당 부서에 물어본다' });
    expect(one(screen, select).props).toMatchObject({ value: 'done', disabled: true });
    expect(choose(screen, select, 'dismissed')).toBe(false);
    expect(one(screen, textarea).props).toMatchObject({ value: '담당 부서에 물어본다', readOnly: true });
    expect(one(screen, 'trends-memo-save').props.disabled).toBe(true);
    expect(one(screen, 'trends-memo-cancel').props.disabled).toBe(true);
    expect(textOf(screen.html)).toContain('저장 취소');
    expect(textOf(screen.html)).not.toContain('저장하는 중…');
    expect(press(screen, 'trends-memo-save')).toBe(false);
    expect(press(screen, 'trends-memo-cancel')).toBe(false);
    expect(mutationStates(screen)).toEqual([]);
  });

  it('메모를 보낸 동안에만 "저장하는 중…" — 메모만 보냈으면 상태 칸은 지금 상태 그대로다', () => {
    waiting(REGULATORY_MUTATION.saveItem, { memo: '회신 대기' });
    memoEdit({ open: true, text: '회신 대기' });
    const memoOnly = card({ state: 'reviewing' });
    expect(one(memoOnly, select).props).toMatchObject({ value: 'reviewing', disabled: true });
    expect(textOf(memoOnly.html)).toContain('저장하는 중… 취소');
    expect(choose(memoOnly, textarea, '더 쓴 글')).toBe(false);

    waiting(REGULATORY_MUTATION.saveItem, { state: 'done', memo: '회신 대기' });
    const both = card({ state: 'reviewing' });
    expect(one(both, select).props).toMatchObject({ value: 'done', disabled: true });
    expect(textOf(both.html)).toContain('저장하는 중… 취소');
  });

  it('기다리는 요청이 없으면 잠긴 것이 없다', () => {
    memoEdit({ open: true, text: '새 글' });
    const screen = card();
    expect(one(screen, select).props).toMatchObject({ value: 'open', disabled: false });
    expect(one(screen, textarea).props.readOnly).toBe(false);
    expect(one(screen, 'trends-memo-save').props.disabled).toBe(false);
    expect(one(screen, 'trends-memo-cancel').props.disabled).toBe(false);
  });
});

describe('검토 항목 카드 — 거절됐을 때 (T-243)', () => {
  const tryState = async (status: number, data?: unknown) => {
    http.patch.mockReturnValue(refused(status, data));
    memoEdit({ open: true, text: '쓰던 글' });
    const screen = card();
    choose(screen, select, 'done');
    await settled(screen, 'error');
    return screen;
  };

  it('항목이 없어졌으면(404) 안내하고 목록을 다시 읽는다', async () => {
    const screen = await tryState(404, { statusCode: 404, message: '검토 항목을 찾을 수 없습니다.' });
    expect(toasts).toEqual([['이 항목을 찾지 못했습니다. 목록을 다시 불러옵니다.', 'error']]);
    expect(screen.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
  });

  it('다른 작업이 검토 항목을 고치는 중이면(409) 오류가 아니라 안내로 알리고, 목록은 다시 읽지 않는다', async () => {
    const screen = await tryState(409, { statusCode: 409, message: BUSY });
    expect(toasts).toEqual([[BUSY, 'info']]);
    expect(screen.invalidate).not.toHaveBeenCalled();
  });

  it('그 밖의 거절은 서버가 적어 준 까닭을 오류로 — 서버 기본 문구뿐이면 정해 둔 안내를 보인다', async () => {
    await tryState(400, { statusCode: 400, message: ['메모는 2,000자까지 쓸 수 있습니다.'] });
    const screen = await tryState(500, { statusCode: 500, message: 'Internal server error' });
    expect(toasts).toEqual([
      ['메모는 2,000자까지 쓸 수 있습니다.', 'error'],
      ['고치지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'error'],
    ]);
    expect(screen.invalidate).not.toHaveBeenCalled();
  });

  it('거절되면 편집 칸과 쓰던 글을 그대로 둔다 — 보낸 것은 상태와 메모 둘 다였다', async () => {
    await tryState(409, { statusCode: 409, message: BUSY });
    expect(http.patch.mock.calls).toEqual([['/regulatory/items/item-1', { state: 'done', memo: '쓰던 글' }]]);
    expect(local.setMemo).not.toHaveBeenCalled();
  });
});

describe('검토 항목 목록 — 거르기·쪽 넘기기·빈 상태 (T-243)', () => {
  const filter = (over: Partial<TrendsFilter> = {}): TrendsFilter => ({ ...DEFAULT_TRENDS_FILTER, ...over });
  const list = (over: Partial<ReviewItemList> = {}): ReviewItemList => ({
    items: [reviewItem()],
    total: 1,
    page: 1,
    limit: 20,
    counts: { open: 1, reviewing: 0, done: 0, dismissed: 0 },
    ...over,
  });
  const items = (f: TrendsFilter, data: ReviewItemList | null = list()) => {
    const onChange = vi.fn();
    const onAddKeyword = vi.fn();
    const seed = (qc: QueryClient) => void (data && qc.setQueryData(regulatoryItemsKey({ state: f.state, page: f.page }), data));
    const screen = draw(createElement(TrendsReviewItems, { filter: f, onChange, onAddKeyword, sources: [source('assembly_bill'), source('moleg_law')] }), { seed });
    return { screen, onChange, onAddKeyword };
  };

  it('목록 조회는 지금 거르기와 쪽 번호를 보낸다', async () => {
    http.get.mockReturnValue(ok(list({ page: 2 })));
    const { screen } = items(filter({ state: 'done', page: 2 }), list({ total: 30, page: 2 }));
    await screen.qc.refetchQueries({ queryKey: ['regulatory', 'items'] });
    expect(http.get.mock.calls).toEqual([['/regulatory/items', { params: { state: 'done', page: 2, limit: 20 } }]]);
  });

  it('거르기 단추는 누른 그 상태를 건다', () => {
    const { screen, onChange } = items(filter());
    press(screen, 'trends-items-filter-done');
    press(screen, 'trends-items-filter-dismissed');
    press(screen, 'trends-items-filter-active');
    expect(onChange.mock.calls).toEqual([[{ state: 'done' }], [{ state: 'dismissed' }], [{ state: 'active' }]]);
  });

  it('쪽 넘기기는 앞·뒤 쪽 번호를 건다', () => {
    const { screen, onChange } = items(filter({ page: 2 }), list({ total: 55, page: 2 }));
    press(screen, 'trends-pager-next');
    press(screen, 'trends-pager-prev');
    expect(onChange.mock.calls).toEqual([[{ page: 3 }], [{ page: 1 }]]);
  });

  it('마지막 쪽에서는 다음이, 첫 쪽에서는 이전이 잠겨 있다', () => {
    const last = items(filter({ page: 3 }), list({ total: 55, page: 3 })).screen;
    expect(press(last, 'trends-pager-next')).toBe(false);
    const first = items(filter(), list({ total: 55 })).screen;
    expect(press(first, 'trends-pager-prev')).toBe(false);
  });

  it("빈 상태의 '전체 동향 보기'는 탭을 바꾸고, '관심 키워드 더하기'는 키워드 구역을 연다", () => {
    const { screen, onChange, onAddKeyword } = items(filter(), list({ items: [], total: 0, counts: { open: 0, reviewing: 0, done: 2, dismissed: 0 } }));
    press(screen, 'trends-items-to-all');
    expect(onChange.mock.calls).toEqual([[{ tab: 'all' }]]);
    expect(onAddKeyword).not.toHaveBeenCalled();
    press(screen, 'trends-items-add-keyword');
    expect(onAddKeyword).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('상태를 고쳐 항목이 빠져 마지막 쪽을 넘게 되면 남은 마지막 쪽으로 돌아간다(주소를 바꿔 끼운다)', () => {
    const beyond = items(filter({ page: 3 }), list({ items: [], total: 21, page: 3 }));
    runEffects(beyond.screen);
    expect(beyond.onChange.mock.calls).toEqual([[{ page: 2 }, { replace: true }]]);
    // 안쪽 쪽이면 그대로 둔다. 목록을 아직 받지 못했을 때도 판단하지 않는다
    const inside = items(filter({ page: 2 }), list({ total: 21, page: 2 }));
    runEffects(inside.screen);
    expect(inside.onChange).not.toHaveBeenCalled();
    const loading = items(filter({ page: 9 }), null);
    runEffects(loading.screen);
    expect(loading.onChange).not.toHaveBeenCalled();
  });

  it('목록의 카드마다 그 항목의 id 로 고친다', async () => {
    http.patch.mockReturnValue(ok(reviewItem({ id: 'item-2', state: 'done' })));
    const { screen } = items(filter(), list({ items: [reviewItem(), reviewItem({ id: 'item-2' })], total: 2 }));
    expect(all(screen, 'trends-memo-open')).toHaveLength(2);
    choose(screen, select, 'done', 1);
    await vi.waitFor(() => expect(toasts).toHaveLength(1));
    expect(http.patch.mock.calls).toEqual([['/regulatory/items/item-2', { state: 'done' }]]);
  });
});
