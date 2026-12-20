import { createElement, type RefObject } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { draw, http, keywordsPanel, local, ok, press, resetPress, route, runEffects } from './trendsPress';
import TrendsPage from '../apps/web/src/pages/TrendsPage';
import { useTrendsListScroll } from '../apps/web/src/hooks/useTrendsListScroll';
import {
  REGULATORY_KEYWORDS_KEY,
  REGULATORY_SUMMARY_KEY,
  regulatoryDocumentsKey,
  regulatoryItemsKey,
  type DocumentList,
  type ReviewItemList,
} from '../apps/web/src/api/regulatory';
import { DEFAULT_TRENDS_FILTER, documentsParams, listScrollStep, parseTrendsQuery, type TrendsFilter } from '../apps/web/src/lib/trendsFilter';
import { billDoc, docRow, reviewItem, summaryOf, tagOf } from './trendsKit';

/*
 * 입법 동향 화면 틀의 누르기(T-243, SRS LAW-34) — 탭·거르기·쪽 넘기기가 주소 쿼리를 어떻게 바꾸는지, 키워드 구역을 여닫는지,
 * 목록 자리로 옮기는 판단을 화면이 돌리는지. 주소는 `route(쿼리)` 로 정하고 바꾸는 함수에 넘어온 것을 본다(tests/trendsPress.ts).
 */
vi.mock('../apps/web/src/lib/trendsFilter', async (importOriginal) => {
  const real = await importOriginal<typeof import('../apps/web/src/lib/trendsFilter')>();
  return { ...real, listScrollStep: vi.fn(real.listScrollStep) };
});

beforeEach(() => {
  resetPress();
  vi.mocked(listScrollStep).mockClear();
});

const itemsList = (over: Partial<ReviewItemList> = {}): ReviewItemList => ({
  items: [reviewItem()],
  total: 1,
  page: 1,
  limit: 20,
  counts: { open: 1, reviewing: 0, done: 0, dismissed: 0 },
  ...over,
});
const docsList = (over: Partial<DocumentList> = {}): DocumentList => ({ documents: [docRow(billDoc())], total: 1, page: 1, limit: 20, ...over });

/** 주소 쿼리를 정해 화면을 그린다 — 그 조건의 목록을 캐시에 넣어 둔다 */
function page(query: string, lists: { items?: ReviewItemList; docs?: DocumentList } = {}) {
  const setSearchParams = route(query);
  const filter = parseTrendsQuery(new URLSearchParams(query));
  const seed = (qc: QueryClient) => {
    qc.setQueryData(REGULATORY_SUMMARY_KEY, summaryOf());
    qc.setQueryData(REGULATORY_KEYWORDS_KEY, { keywords: [], max: 30 });
    qc.setQueryData(regulatoryItemsKey({ state: filter.state, page: filter.page }), lists.items ?? itemsList());
    qc.setQueryData(regulatoryDocumentsKey(documentsParams(filter)), lists.docs ?? docsList());
  };
  return { screen: draw(createElement(TrendsPage), { seed }), setSearchParams, filter };
}

/** 주소를 바꾸는 함수에 넘어온 것을 그때의 주소에 적용한 결과 */
const applied = (call: unknown[], from: string) => decodeURIComponent(String((call[0] as (prev: URLSearchParams) => URLSearchParams)(new URLSearchParams(from))));

describe('입법 동향 화면 — 조건을 주소에 건다 (T-243)', () => {
  it('탭을 누르면 주소의 탭이 바뀐다 — 다른 조건은 남고 쪽은 처음으로 돌아간다', () => {
    const { screen, setSearchParams } = page('state=done&page=3');
    press(screen, (e) => e.props.id === 'trends-tab-all');
    press(screen, (e) => e.props.id === 'trends-tab-items');
    expect(setSearchParams).toHaveBeenCalledTimes(2);
    expect(applied(setSearchParams.mock.calls[0], 'state=done&page=3')).toBe('tab=all&state=done');
    expect(applied(setSearchParams.mock.calls[1], 'tab=all&q=세법&page=2')).toBe('q=세법');
    // 뒤로 가기로 돌아올 수 있게 새 기록으로 남긴다
    expect(setSearchParams.mock.calls[0][1]).toEqual({ replace: undefined });
  });

  it('검토 항목의 거르기와 쪽 넘기기가 주소에 반영된다 — 누른 때의 주소에서 고친다', () => {
    const { screen, setSearchParams } = page('page=2', { items: itemsList({ total: 55, page: 2 }) });
    press(screen, 'trends-items-filter-dismissed');
    press(screen, 'trends-pager-next');
    expect(applied(setSearchParams.mock.calls[0], 'page=2')).toBe('state=dismissed');
    expect(applied(setSearchParams.mock.calls[1], 'state=done&page=2')).toBe('state=done&page=3');
  });

  it('전체 동향의 종류를 고르면 요약에서 건 조건이 풀리고, 쪽을 넘기면 조건은 남는다', () => {
    const { screen, setSearchParams } = page('tab=all&preset=newBills', { docs: docsList({ total: 45 }) });
    press(screen, 'trends-docs-type-law');
    press(screen, 'trends-pager-next');
    press(screen, 'trends-docs-preset-clear');
    expect(setSearchParams.mock.calls.map((call) => applied(call, 'tab=all&preset=newBills'))).toEqual(['tab=all&type=law', 'tab=all&preset=newBills&page=2', 'tab=all']);
  });

  it('마지막 쪽을 넘은 쪽 번호는 주소를 바꿔 끼워 고친다 — 뒤로 가기에 빈 쪽이 남지 않게', () => {
    const { screen, setSearchParams } = page('state=done&page=3', { items: itemsList({ items: [], total: 21, page: 3 }) });
    runEffects(screen);
    expect(setSearchParams).toHaveBeenCalledTimes(1);
    expect(applied(setSearchParams.mock.calls[0], 'state=done&page=3')).toBe('state=done&page=2');
    expect(setSearchParams.mock.calls[0][1]).toEqual({ replace: true });
  });

  it('요약 조회는 요약 경로를 부른다', async () => {
    http.get.mockReturnValue(ok(summaryOf()));
    const { screen } = page('');
    await screen.qc.refetchQueries({ queryKey: REGULATORY_SUMMARY_KEY });
    expect(http.get.mock.calls).toEqual([['/regulatory/summary']]);
  });
});

describe('입법 동향 화면 — 키워드 구역 (T-243)', () => {
  const EMPTY = { items: itemsList({ items: [], total: 0, counts: { open: 0, reviewing: 0, done: 0, dismissed: 0 } }) };
  type PanelUpdate = (prev: { open: boolean; focus: number }) => { open: boolean; focus: number };

  it("빈 상태의 '관심 키워드 더하기'는 구역을 펴고 입력 칸으로 가라는 신호를 올린다", () => {
    const { screen } = page('', EMPTY);
    press(screen, 'trends-items-add-keyword');
    expect(local.setPanel).toHaveBeenCalledTimes(1);
    const update = local.setPanel.mock.calls[0][0] as PanelUpdate;
    expect(update({ open: false, focus: 0 })).toEqual({ open: true, focus: 1 });
    // 이미 펴져 있어도 신호는 다시 올린다(입력 칸으로 간다)
    expect(update({ open: true, focus: 4 })).toEqual({ open: true, focus: 5 });
  });

  it('구역 머리를 누르면 접고 편다 — 포커스 신호는 그대로 둔다', () => {
    const { screen } = page('');
    press(screen, (e) => e.props['aria-controls'] === 'trends-keywords-body');
    expect(local.setPanel).toHaveBeenCalledTimes(1);
    const update = local.setPanel.mock.calls[0][0] as PanelUpdate;
    expect(update({ open: false, focus: 2 })).toEqual({ open: true, focus: 2 });
    expect(update({ open: true, focus: 2 })).toEqual({ open: false, focus: 2 });
  });

  it('구역은 쥔 상태대로 그린다 — 처음에는 접혀 있다', () => {
    expect(page('').screen.html).not.toContain('id="trends-keywords-body"');
    keywordsPanel({ open: true, focus: 1 });
    const open = page('').screen.html;
    expect(open).toContain('id="trends-keywords-body"');
    expect(open).toMatch(/<button[^>]*aria-expanded="true"[^>]*aria-controls="trends-keywords-body"/);
  });
});

describe('목록 자리로 옮기기 — 화면이 판단을 돌린다 (T-243)', () => {
  const all = (over: Partial<TrendsFilter> = {}): TrendsFilter => ({ ...DEFAULT_TRENDS_FILTER, tab: 'all', ...over });

  it('화면 틀은 그린 뒤 지금 조건과 이번 이동의 이름(location.key)으로 판단을 돌린다', () => {
    const { screen, filter } = page('tab=all&preset=upcoming');
    expect(tagOf(screen.html, 'trends-page')).not.toBe('');
    runEffects(screen);
    expect(vi.mocked(listScrollStep).mock.calls).toEqual([[{ seen: null, wanted: false }, filter, false, 'default']]);
  });

  /** 훅만 쓰는 조각 — 탭 자리 대신 옮겨졌는지 세는 가짜 요소를 준다 */
  function probe(filter: TrendsFilter, seed?: (qc: QueryClient) => void) {
    const scrollIntoView = vi.fn();
    const target = { current: { scrollIntoView } } as unknown as RefObject<HTMLElement>;
    const Probe = () => {
      useTrendsListScroll(target, filter);
      return null;
    };
    return { screen: draw(createElement(Probe), { seed }), scrollIntoView };
  }
  const fetching = (qc: QueryClient, key: readonly unknown[], on: boolean) =>
    qc.getQueryCache().build(qc, { queryKey: key }).setState({ fetchStatus: on ? 'fetching' : 'idle' });

  it('요약 조건이 걸린 채 들어오면 탭 자리로 한 번 옮긴다 — 다시 그려져도 또 옮기지 않는다', () => {
    const { screen, scrollIntoView } = probe(all({ preset: 'newBills' }));
    runEffects(screen);
    expect(scrollIntoView.mock.calls).toEqual([[{ block: 'start' }]]);
    runEffects(screen);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('조건 없이 들어오면 옮기지 않는다', () => {
    const { screen, scrollIntoView } = probe(all());
    runEffects(screen);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('목록을 받는 동안에는 미루고 받은 뒤에 옮긴다 — 요약 같은 다른 조회는 기다리지 않는다', () => {
    const filter = all({ preset: 'newBills' });
    const listKey = regulatoryDocumentsKey(documentsParams(filter));
    const waitingList = probe(filter, (qc) => fetching(qc, listKey, true));
    runEffects(waitingList.screen);
    expect(waitingList.scrollIntoView).not.toHaveBeenCalled();
    fetching(waitingList.screen.qc, listKey, false);
    runEffects(waitingList.screen);
    expect(waitingList.scrollIntoView).toHaveBeenCalledTimes(1);

    const waitingSummary = probe(filter, (qc) => fetching(qc, REGULATORY_SUMMARY_KEY, true));
    runEffects(waitingSummary.screen);
    expect(waitingSummary.scrollIntoView).toHaveBeenCalledTimes(1);
  });
});
