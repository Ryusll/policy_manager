import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { all, draw, http, mutationStates, ok, one, press, refused, resetPress, runEffects, submit, toasts, waiting } from './trendsPress';
import TrendsDocuments from '../apps/web/src/components/trends/TrendsDocuments';
import { REGULATORY_MUTATION, regulatoryDocumentsKey, type DocumentList } from '../apps/web/src/api/regulatory';
import { DEFAULT_TRENDS_FILTER, documentsParams, type TrendsFilter } from '../apps/web/src/lib/trendsFilter';
import { billDoc, docRow, lawDoc, reviewItem, source, textOf } from './trendsKit';

/*
 * 전체 동향 탭의 누르기(T-243, SRS LAW-34) — 조회가 지금 조건을 보내는지, 거르기 단추·검색·쪽 넘기기가 무엇을 거는지,
 * '검토 목록에 담기'가 무엇을 보내고 거절됐을 때 어떻게 알리는지. 화면 조각을 그려 그 버튼을 직접 누른다(tests/trendsPress.ts).
 */
beforeEach(resetPress);

const BUSY = '입법 동향 검토 항목을 다른 작업이 고치는 중입니다 — 잠시 뒤 다시 시도하세요.';
const filter = (over: Partial<TrendsFilter> = {}): TrendsFilter => ({ ...DEFAULT_TRENDS_FILTER, tab: 'all', ...over });
const ROWS = [docRow(billDoc()), docRow(lawDoc()), docRow(billDoc({ id: 'doc-bill-9', title: '산업안전보건법 일부개정법률안' }), 'item-9')];
const list = (over: Partial<DocumentList> = {}): DocumentList => ({ documents: ROWS, total: ROWS.length, page: 1, limit: 20, ...over });

function docs(f: TrendsFilter, data: DocumentList | null = list()) {
  const onChange = vi.fn();
  const seed = (qc: QueryClient) => void (data && qc.setQueryData(regulatoryDocumentsKey(documentsParams(f)), data));
  const screen = draw(createElement(TrendsDocuments, { filter: f, onChange, sources: [source('assembly_bill'), source('moleg_law')], briefingDays: 7 }), { seed });
  return { screen, onChange };
}
const settled = (screen: ReturnType<typeof draw>, status: 'success' | 'error' = 'success') => vi.waitFor(() => expect(mutationStates(screen)).toEqual([status]));

describe('전체 동향 — 조회와 거르기 (T-243)', () => {
  it('조회는 지금 조건(종류·기간·검색어·쪽)을 보낸다', async () => {
    http.get.mockReturnValue(ok(list({ page: 2 })));
    const { screen } = docs(filter({ type: 'law', days: 90, q: '세법', page: 2 }), list({ total: 45, page: 2 }));
    await screen.qc.refetchQueries({ queryKey: ['regulatory', 'documents'] });
    expect(http.get.mock.calls).toEqual([['/regulatory/documents', { params: { page: 2, limit: 20, q: '세법', days: 90, type: 'law' } }]]);
  });

  it('요약에서 고른 조건이 걸려 있으면 그 이름만 보낸다 — 종류·기간은 보내지 않는다', async () => {
    http.get.mockReturnValue(ok(list()));
    const { screen } = docs(filter({ preset: 'plenaryPassed', type: 'law', days: 90 }));
    await screen.qc.refetchQueries({ queryKey: ['regulatory', 'documents'] });
    expect(http.get.mock.calls).toEqual([['/regulatory/documents', { params: { page: 1, limit: 20, preset: 'plenaryPassed' } }]]);
  });

  it('종류·기간 단추는 누른 그 값을 건다', () => {
    const { screen, onChange } = docs(filter());
    press(screen, 'trends-docs-type-law');
    press(screen, 'trends-docs-type-bill');
    press(screen, 'trends-docs-type-all');
    press(screen, 'trends-docs-days-7');
    press(screen, 'trends-docs-days-90');
    press(screen, 'trends-docs-days-30');
    expect(onChange.mock.calls).toEqual([[{ type: 'law' }], [{ type: 'bill' }], [{ type: 'all' }], [{ days: 7 }], [{ days: 90 }], [{ days: 30 }]]);
  });

  it("'조건 풀기'는 요약에서 고른 조건만 푼다", () => {
    const { screen, onChange } = docs(filter({ preset: 'newBills' }));
    press(screen, 'trends-docs-preset-clear');
    expect(onChange.mock.calls).toEqual([[{ preset: null }]]);
    // 조건이 걸려 있지 않으면 그 단추가 없다
    expect(all(docs(filter()).screen, 'trends-docs-preset-clear')).toHaveLength(0);
  });

  it('검색은 입력 칸의 글을 앞뒤 공백을 떼고 건다 — 비운 채 내면 검색어를 푼다', () => {
    const typed = docs(filter({ q: '  산업안전  ' }));
    submit(typed.screen, 'trends-docs-search-form');
    expect(typed.onChange.mock.calls).toEqual([[{ q: '산업안전' }]]);
    const empty = docs(filter());
    submit(empty.screen, 'trends-docs-search-form');
    expect(empty.onChange.mock.calls).toEqual([[{ q: '' }]]);
  });

  it('쪽 넘기기는 앞·뒤 쪽 번호를 건다', () => {
    const { screen, onChange } = docs(filter({ page: 2 }), list({ total: 45, page: 2 }));
    press(screen, 'trends-pager-next');
    press(screen, 'trends-pager-prev');
    expect(onChange.mock.calls).toEqual([[{ page: 3 }], [{ page: 1 }]]);
  });

  it('주소의 쪽 번호가 마지막 쪽을 넘으면 마지막 쪽으로 돌아간다(주소를 바꿔 끼운다)', () => {
    const beyond = docs(filter({ page: 7 }), list({ documents: [], total: 45, page: 7 }));
    runEffects(beyond.screen);
    expect(beyond.onChange.mock.calls).toEqual([[{ page: 3 }, { replace: true }]]);
    const inside = docs(filter({ page: 3 }), list({ total: 45, page: 3 }));
    runEffects(inside.screen);
    expect(inside.onChange).not.toHaveBeenCalled();
    const loading = docs(filter({ page: 7 }), null);
    runEffects(loading.screen);
    expect(loading.onChange).not.toHaveBeenCalled();
  });
});

describe('전체 동향 — 검토 목록에 담기 (T-243)', () => {
  it('누른 그 줄의 문서 id 를 보내고, 새로 담았으면(201) 그렇게 알린 뒤 요약·목록을 다시 읽는다', async () => {
    http.post.mockReturnValue(ok(reviewItem({ document: lawDoc() }), 201));
    const { screen } = docs(filter());
    // 이미 담은 줄에는 버튼이 없다 — 셋 가운데 둘
    expect(all(screen, 'trends-doc-add')).toHaveLength(2);
    expect(all(screen, 'trends-doc-added')).toHaveLength(1);
    expect(press(screen, 'trends-doc-add', 1)).toBe(true);
    await settled(screen);
    expect(http.post.mock.calls).toEqual([['/regulatory/items', { documentId: 'doc-law-1' }]]);
    expect(toasts).toEqual([['검토 목록에 담았습니다.', 'success']]);
    expect(screen.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
  });

  it('이미 담겨 있었으면(200) 오류가 아니라 안내로 알린다', async () => {
    http.post.mockReturnValue(ok(reviewItem(), 200));
    const { screen } = docs(filter());
    press(screen, 'trends-doc-add', 0);
    await settled(screen);
    expect(http.post.mock.calls).toEqual([['/regulatory/items', { documentId: 'doc-bill-1' }]]);
    expect(toasts).toEqual([['이미 검토 목록에 있는 문서입니다.', 'info']]);
    expect(screen.invalidate).toHaveBeenCalledTimes(1);
  });

  it('담는 동안에는 모든 줄의 버튼을 잠그고, 누른 줄만 "담는 중…"으로 그린다', () => {
    waiting(REGULATORY_MUTATION.addItem, ROWS[1]);
    const { screen } = docs(filter());
    const buttons = all(screen, 'trends-doc-add');
    expect(buttons.map((b) => b.props.disabled)).toEqual([true, true]);
    expect(press(screen, 'trends-doc-add', 0)).toBe(false);
    expect(mutationStates(screen)).toEqual([]);
    expect([...screen.html.matchAll(/<button[^>]*data-testid="trends-doc-add"[^>]*>([\s\S]*?)<\/button>/g)].map((m) => textOf(m[1]))).toEqual(['검토 목록에 담기', '담는 중…']);
    // 기다리는 요청이 없으면 잠겨 있지 않다
    resetPress();
    expect(all(docs(filter()).screen, 'trends-doc-add').map((b) => b.props.disabled)).toEqual([false, false]);
  });

  const tryAdd = async (status: number, data?: unknown) => {
    http.post.mockReturnValue(refused(status, data));
    const { screen } = docs(filter());
    press(screen, 'trends-doc-add', 0);
    await settled(screen, 'error');
    return screen;
  };

  it('문서가 없어졌으면(404) 안내하고 목록을 다시 읽는다', async () => {
    const screen = await tryAdd(404, { statusCode: 404, message: '입법 동향 문서를 찾을 수 없습니다.' });
    expect(toasts).toEqual([['이 문서를 찾지 못했습니다. 목록을 다시 불러옵니다.', 'error']]);
    expect(screen.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
  });

  it('다른 작업이 검토 항목을 고치는 중이면(409) 오류가 아니라 안내로 알린다 — 목록은 다시 읽지 않는다', async () => {
    const screen = await tryAdd(409, { statusCode: 409, message: BUSY });
    expect(toasts).toEqual([[BUSY, 'info']]);
    expect(screen.invalidate).not.toHaveBeenCalled();
  });

  it('그 밖의 거절은 오류로 — 서버 기본 문구뿐이면 정해 둔 안내를 보인다', async () => {
    const screen = await tryAdd(500, { statusCode: 500, message: 'Internal server error' });
    expect(toasts).toEqual([['검토 목록에 담지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'error']]);
    expect(screen.invalidate).not.toHaveBeenCalled();
    expect(one(screen, 'trends-doc-add').props.disabled).toBe(false);
  });
});
