import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MutationObserver, QueryClient, QueryClientProvider, QueryObserver, focusManager, onlineManager } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// 서버를 부르지 않는다 — 보낸 경로와 값만 본다
vi.mock('../apps/web/src/api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));

import client from '../apps/web/src/api/client';
import {
  LAW_LINKS_BY_ARTICLE_KEY,
  LAW_LINKS_KEY,
  lawLinkFindApi,
  policyFindKey,
  refreshAfterBulkConfirm,
  scanPolicyLinks,
  suggestedLinksKey,
  type PolicySuggestResult,
  type SuggestedLinkRow,
} from '../apps/web/src/api/lawLinkFind';
import { lawLinksApi } from '../apps/web/src/api/lawLinks';
import { AMENDMENT_SUMMARY_KEY } from '../apps/web/src/api/amendmentSummary';
import PolicyLawFindModal from '../apps/web/src/components/law-links/PolicyLawFindModal';
import { lawLinkFindMessages } from '../apps/web/src/i18n/messages.lawLinkFind';
import { bulkConfirmMutation, bulkPreviewMutation, policyScanQuery, suggestedListQuery } from '../apps/web/src/lib/lawLinkFindFlow';
import { appLike, CONFIRM, flush, gets, held, LIST, noop, posts, PREVIEW, previewOf, refusal, resultOf, SCAN, server, startServer, wait } from './lawLinkFindFlowKit';

/*
 * 규정 전체 찾기·한꺼번에 확정이 서버에 보내는 것과, 그 뒤 화면들이 다시 받는 것 (T-166, SRS LAW-26).
 * 경로·보내는 값은 서버 담당과 맞춘 계약 그대로여야 하고, 확정 뒤에는 이 창의 목록과 조문 패널의 연결·개정 후보 숫자가 다시 읽혀야 한다.
 * 창이 조회·요청을 거는 설정(저절로 다시 보내지 않는다, 찾기 전에는 목록을 청하지 않는다)도 실제 조회 저장소로 돌려 본다.
 */
const api = client as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn> };
const ko = lawLinkFindMessages.ko;

const row = (over: Partial<SuggestedLinkRow> = {}): SuggestedLinkRow => ({
  id: 'L1',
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
const scanResult = (over: Partial<PolicySuggestResult> = {}): PolicySuggestResult => ({
  policyId: 'P1',
  articles: 12,
  created: 1,
  scanned: 4,
  mentions: 0,
  unregistered: [],
  suggestions: [row({ id: 'new', isNew: true }), row({ id: 'old' })],
  truncated: false,
  ...over,
});
/** 캐시에 값을 넣어 둔 조회 — 뒤에 다시 받게 됐는지(isInvalidated)를 본다 */
const seeded = (qc: QueryClient, keys: readonly (readonly unknown[])[]) => keys.forEach((key) => qc.setQueryData(key, { seeded: true }));
const stale = (qc: QueryClient, key: readonly unknown[]) => qc.getQueryState(key)?.isInvalidated;

const BY_ARTICLE = ['law-links', 'by-article', 'A1', 'V1'] as const;
const BY_LAW_ARTICLE = ['law-links', 'by-law-article', 'LA60'] as const;
const LAWS = ['laws', 'list'] as const;

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  api.patch.mockReset();
});

describe('서버에 보내는 것 — 계약 그대로 (T-166)', () => {
  it('규정 전체 찾기·확정 전 목록·미리 보기·한꺼번에 확정의 경로와 값', async () => {
    api.post.mockResolvedValue({ data: { ok: 1 } });
    api.get.mockResolvedValue({ data: { suggestions: [] } });

    await expect(lawLinkFindApi.suggestPolicy('P1')).resolves.toEqual({ ok: 1 });
    expect(api.post).toHaveBeenLastCalledWith('/law-links/suggest-policy', { policyId: 'P1' });

    await expect(lawLinkFindApi.suggested('P1')).resolves.toEqual({ suggestions: [] });
    expect(api.get).toHaveBeenLastCalledWith('/law-links/suggested', { params: { policyId: 'P1' } });

    await lawLinkFindApi.previewBulk(['L1', 'L2']);
    expect(api.post).toHaveBeenLastCalledWith('/law-links/confirm-bulk/preview', { linkIds: ['L1', 'L2'] });

    await lawLinkFindApi.confirmBulk(['L1', 'L2']);
    expect(api.post).toHaveBeenLastCalledWith('/law-links/confirm-bulk', { linkIds: ['L1', 'L2'] });
  });

  it('관계 유형·적용 범위 수정은 연결 하나의 수정 경로로 보낸다', async () => {
    api.patch.mockResolvedValue({ data: { id: 'K1' } });
    await lawLinksApi.update('K1', { relationType: 'reference', scope: '' });
    expect(api.patch).toHaveBeenLastCalledWith('/law-links/K1', { relationType: 'reference', scope: '' });
  });
});

describe('찾은 뒤·확정한 뒤 다시 받는 것 (T-166)', () => {
  it("조회 키 — 확정 전 목록은 'law-links' 아래, 찾기는 그 밖(확정 뒤 무효화가 규정을 다시 훑지 않는다)", () => {
    expect(suggestedLinksKey('P1').slice(0, LAW_LINKS_KEY.length)).toEqual([...LAW_LINKS_KEY]);
    expect(BY_ARTICLE.slice(0, LAW_LINKS_BY_ARTICLE_KEY.length)).toEqual([...LAW_LINKS_BY_ARTICLE_KEY]);
    expect(policyFindKey('P1', 3)[0]).not.toBe(LAW_LINKS_KEY[0]);
    // 창을 다시 열면 다른 키다 — 앞서 열었을 때의 결과를 쓰지 않는다
    expect(policyFindKey('P1', 3)).not.toEqual(policyFindKey('P1', 4));
    expect(policyFindKey('P1', 3)).not.toEqual(policyFindKey('P2', 3));
  });

  it('찾으면 받은 확정 전 목록을 목록 조회에 넣고, 조문 패널의 연결 목록을 다시 받게 한다 — 개정 후보 숫자는 건드리지 않는다(찾기는 추천까지만)', async () => {
    const qc = new QueryClient();
    seeded(qc, [BY_ARTICLE, BY_LAW_ARTICLE, AMENDMENT_SUMMARY_KEY, LAWS]);
    const result = scanResult();
    api.post.mockResolvedValue({ data: result });

    await expect(scanPolicyLinks(qc, 'P1')).resolves.toBe(result);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/law-links/suggest-policy', { policyId: 'P1' });
    expect(qc.getQueryData(suggestedLinksKey('P1'))).toEqual({ suggestions: result.suggestions });
    expect(stale(qc, BY_ARTICLE)).toBe(true);
    expect(stale(qc, BY_LAW_ARTICLE)).toBe(false);
    expect(stale(qc, AMENDMENT_SUMMARY_KEY)).toBe(false);
    expect(stale(qc, LAWS)).toBe(false);
  });

  it('확정 뒤 받던 옛 목록이 늦게 와도 방금 찾은 목록을 덮지 않는다', async () => {
    const qc = new QueryClient();
    const listKey = suggestedLinksKey('P1');
    let release!: (value: { suggestions: SuggestedLinkRow[] }) => void;
    const slow = new Promise<{ suggestions: SuggestedLinkRow[] }>((resolve) => {
      release = resolve;
    });
    const pending = qc.fetchQuery({ queryKey: listKey, queryFn: () => slow }).catch(() => 'cancelled');
    const result = scanResult();
    api.post.mockResolvedValue({ data: result });

    await scanPolicyLinks(qc, 'P1');
    release({ suggestions: [row({ id: 'stale' })] });
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(qc.getQueryData(listKey)).toEqual({ suggestions: result.suggestions });
  });

  it('늦게 온 앞 찾기의 답은 목록에 넣지 않는다 — 그사이 확정한 줄이 확정 전 추천으로 되살아나지 않는다', async () => {
    const qc = new QueryClient();
    const listKey = suggestedLinksKey('P1');
    const listed = () => (qc.getQueryData(listKey) as { suggestions: SuggestedLinkRow[] }).suggestions.map((r) => r.id);
    const found = scanResult({ suggestions: [row({ id: 'x' }), row({ id: 'y' })] });
    // 찾기 A 는 답이 늦다 — 찾는 도중에 창을 닫았다. 다시 연 창의 찾기 B 가 먼저 끝난다
    const slow = held();
    api.post.mockImplementationOnce(() => slow.promise).mockImplementationOnce(() => Promise.resolve({ data: found }));
    const first = scanPolicyLinks(qc, 'P1');
    await scanPolicyLinks(qc, 'P1');
    expect(listed()).toEqual(['x', 'y']);
    // 뒤 창에서 x 를 확정해 목록이 줄었다
    qc.setQueryData(listKey, { suggestions: [row({ id: 'y' })] });
    seeded(qc, [BY_ARTICLE]);

    slow.release({ data: found });
    await expect(first).resolves.toBe(found);
    expect(listed()).toEqual(['y']);
    // 낡은 답이어도 추천은 서버에 생겼다 — 조문 패널의 연결 목록은 다시 받게 한다
    expect(stale(qc, BY_ARTICLE)).toBe(true);
  });

  it('찾기의 차례는 규정마다, 조회 저장소마다 따로 센다 — 다른 규정을 찾기 시작했다고 앞 규정의 답을 버리지 않는다', async () => {
    const qc = new QueryClient();
    const other = new QueryClient();
    const slow = held();
    const answer = (policyId: string, id: string) => ({ data: scanResult({ policyId, suggestions: [row({ id })] }) });
    api.post
      .mockImplementationOnce(() => slow.promise)
      .mockImplementationOnce(() => Promise.resolve(answer('P2', 'p2')))
      .mockImplementationOnce(() => Promise.resolve(answer('P1', 'elsewhere')));
    const first = scanPolicyLinks(qc, 'P1');
    await scanPolicyLinks(qc, 'P2');
    await scanPolicyLinks(other, 'P1');
    slow.release(answer('P1', 'p1'));
    await first;
    expect(qc.getQueryData(suggestedLinksKey('P1'))).toEqual({ suggestions: [row({ id: 'p1' })] });
    expect(qc.getQueryData(suggestedLinksKey('P2'))).toEqual({ suggestions: [row({ id: 'p2' })] });
    expect(other.getQueryData(suggestedLinksKey('P1'))).toEqual({ suggestions: [row({ id: 'elsewhere' })] });
  });

  it('응답에 목록 칸이 없으면 빈 목록으로 넣는다, 찾기가 실패하면 목록을 건드리지 않는다', async () => {
    const qc = new QueryClient();
    api.post.mockResolvedValue({ data: { policyId: 'P1', articles: 0, created: 0, scanned: 0, mentions: 0 } });
    await scanPolicyLinks(qc, 'P1');
    expect(qc.getQueryData(suggestedLinksKey('P1'))).toEqual({ suggestions: [] });

    const other = new QueryClient();
    seeded(other, [BY_ARTICLE]);
    api.post.mockRejectedValue(new Error('Network Error'));
    await expect(scanPolicyLinks(other, 'P1')).rejects.toThrow('Network Error');
    expect(other.getQueryData(suggestedLinksKey('P1'))).toBeUndefined();
    expect(stale(other, BY_ARTICLE)).toBe(false);
  });

  it('한꺼번에 확정이 끝나면 이 창의 목록, 조문 패널·법령 화면의 연결, 개정 후보 숫자를 다시 받는다 — 규정은 다시 훑지 않는다', () => {
    const qc = new QueryClient();
    const listKey = suggestedLinksKey('P1');
    const findKey = policyFindKey('P1', 1);
    seeded(qc, [listKey, BY_ARTICLE, BY_LAW_ARTICLE, AMENDMENT_SUMMARY_KEY, ['amendments', 'pending-count'], findKey, LAWS]);

    refreshAfterBulkConfirm(qc);
    expect(stale(qc, listKey)).toBe(true);
    expect(stale(qc, BY_ARTICLE)).toBe(true);
    expect(stale(qc, BY_LAW_ARTICLE)).toBe(true);
    expect(stale(qc, AMENDMENT_SUMMARY_KEY)).toBe(true);
    expect(stale(qc, ['amendments', 'pending-count'])).toBe(true);
    expect(stale(qc, findKey)).toBe(false);
    expect(stale(qc, LAWS)).toBe(false);
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe('조회·요청 설정 — 창이 거는 그대로 (T-166)', () => {
  beforeEach(() => startServer());

  it('찾기는 실패해도 저절로 다시 보내지 않는다 — 앱 기본값은 한 번 더 보낸다', async () => {
    server.scan = () => Promise.reject(new Error('Network Error'));
    const qc = appLike();
    const scan = new QueryObserver(qc, policyScanQuery(qc, 'P1', 1));
    const stop = scan.subscribe(noop);
    await wait(40);
    expect(posts(SCAN)).toEqual([[SCAN, { policyId: 'P1' }]]);
    expect(scan.getCurrentResult()).toMatchObject({ isError: true, isFetching: false, data: undefined });
    stop();
  });

  it('찾지 못한 채 창 초점이 돌아오거나 연결이 돌아와도 다시 찾지 않는다 — 다시 찾기를 눌러야 한다', async () => {
    server.scan = () => Promise.reject(new Error('Network Error'));
    const qc = appLike();
    qc.mount();
    const stop = new QueryObserver(qc, policyScanQuery(qc, 'P1', 1)).subscribe(noop);
    await wait(40);
    try {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await wait(40);
      expect(posts(SCAN), '창 초점').toHaveLength(1);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
      await wait(40);
      expect(posts(SCAN), '재연결').toHaveLength(1);
    } finally {
      focusManager.setFocused(undefined);
      onlineManager.setOnline(true);
      stop();
      qc.unmount();
    }
  });

  it('개발 모드처럼 창이 붙었다 떼어졌다 다시 붙어도 찾기는 한 번만 나가고 그 답을 쓴다', async () => {
    const qc = appLike();
    const scan = new QueryObserver(qc, policyScanQuery(qc, 'P1', 1));
    scan.subscribe(noop)();
    const stop = scan.subscribe(noop);
    await flush();
    expect(posts(SCAN)).toHaveLength(1);
    expect(scan.getCurrentResult().data).toMatchObject({ policyId: 'P1', created: 1 });
    stop();
  });

  it('창을 다시 열면(연 차례가 다르면) 앞서 받은 결과를 쓰지 않고 다시 찾는다', async () => {
    const qc = appLike();
    new QueryObserver(qc, policyScanQuery(qc, 'P1', 1)).subscribe(noop)();
    await flush();
    const again = new QueryObserver(qc, policyScanQuery(qc, 'P1', 2));
    const stop = again.subscribe(noop);
    expect(again.getCurrentResult().data).toBeUndefined();
    await flush();
    expect(posts(SCAN)).toHaveLength(2);
    stop();
  });

  it('확정 전 목록은 찾기 결과를 받기 전에는 청하지 않는다 — 받은 뒤에는 찾기가 넣어 준 목록을 쓰고 서버에 다시 청하지 않는다', async () => {
    const qc = appLike();
    const list = new QueryObserver(qc, suggestedListQuery('P1', false));
    const stop = list.subscribe(noop);
    await flush();
    expect(gets(LIST)).toHaveLength(0);
    qc.setQueryData(suggestedLinksKey('P1'), { suggestions: [row()] });
    list.setOptions(suggestedListQuery('P1', true));
    await flush();
    expect(gets(LIST)).toHaveLength(0);
    expect(list.getCurrentResult().data).toEqual({ suggestions: [row()] });
    // 확정 뒤의 무효화가 닿으면 그때 한 번 받는다
    await qc.invalidateQueries({ queryKey: ['law-links'] });
    expect(gets(LIST)).toEqual([[LIST, { params: { policyId: 'P1' } }]]);
    stop();
  });

  it('미리 보기 요청은 미리 보기 경로만, 확정 요청은 확정 경로만 부른다', async () => {
    const qc = appLike();
    await expect(new MutationObserver(qc, bulkPreviewMutation()).mutate(['x', 'y'])).resolves.toEqual(previewOf());
    expect(api.post.mock.calls).toEqual([[PREVIEW, { linkIds: ['x', 'y'] }]]);
    api.post.mockClear();
    await expect(new MutationObserver(qc, bulkConfirmMutation(qc)).mutate(['x', 'y'])).resolves.toEqual(resultOf());
    expect(api.post.mock.calls).toEqual([[CONFIRM, { linkIds: ['x', 'y'] }]]);
  });

  it('확정이 끝나면 — 실패했어도 — 이 창의 목록, 조문 패널·법령 화면의 연결, 개정 후보 숫자를 다시 받게 한다. 찾기 조회와 미리 보기는 건드리지 않는다', async () => {
    const keys = [suggestedLinksKey('P1'), BY_ARTICLE, BY_LAW_ARTICLE, AMENDMENT_SUMMARY_KEY, policyFindKey('P1', 1)];
    const staleAfter = async (run: (qc: QueryClient) => Promise<unknown>) => {
      const qc = appLike();
      keys.forEach((key) => qc.setQueryData(key, { seeded: true }));
      await run(qc).catch(noop);
      return keys.map((key) => qc.getQueryState(key)?.isInvalidated);
    };
    expect(await staleAfter((qc) => new MutationObserver(qc, bulkConfirmMutation(qc)).mutate(['x']))).toEqual([true, true, true, true, false]);
    server.confirm = () => Promise.reject(refusal('확정하지 못했습니다.'));
    expect(await staleAfter((qc) => new MutationObserver(qc, bulkConfirmMutation(qc)).mutate(['x']))).toEqual([true, true, true, true, false]);
    expect(await staleAfter((qc) => new MutationObserver(qc, bulkPreviewMutation()).mutate(['x']))).toEqual([false, false, false, false, false]);
  });
});

describe('규정 전체 찾기 창 — 조회와 그림을 잇는 곳 (T-166)', () => {
  const modal = (qc: QueryClient) =>
    renderToStaticMarkup(
      createElement(QueryClientProvider, { client: qc }, createElement(PolicyLawFindModal, { policyId: 'P1', policyTitle: 'HR-01 취업규칙', onClose: () => undefined })),
    );
  /** 방금 그린 창이 건 찾기 조회의 차례 — 다음에 그리는 창은 그다음 차례를 쓴다 */
  const openIdOf = (qc: QueryClient) => qc.getQueryCache().findAll({ queryKey: ['law-link-find', 'P1'] })[0].queryKey[2] as number;

  it('열면 찾는 중으로 시작한다 — 앞서 이 규정에서 받아 둔 목록이 남아 있어도 보이지 않는다', () => {
    const qc = new QueryClient();
    qc.setQueryData(suggestedLinksKey('P1'), { suggestions: [row({ id: 'left-over', lawName: '예전에받은법' })] });
    const s = modal(qc);
    expect(s).toContain(ko['lawLinkFind.scanning']);
    expect(s).not.toContain('예전에받은법');
    expect(s).not.toContain('data-testid="law-find-summary"');
    expect(s).not.toContain('data-testid="law-find-bulk"');
    expect(typeof openIdOf(qc)).toBe('number');
  });

  it("찾은 뒤에는 요약과 목록을 보인다 — 목록은 확정 뒤 새로 받은 것, '새 추천' 표시는 찾기 응답의 것", () => {
    const next = openIdOf((() => { const probe = new QueryClient(); modal(probe); return probe; })()) + 1;
    const qc = new QueryClient();
    qc.setQueryData(policyFindKey('P1', next), scanResult({ suggestions: [row({ id: 'new', isNew: true }), row({ id: 'confirmed-since' }), row({ id: 'old', explicit: false })] }));
    qc.setQueryData(suggestedLinksKey('P1'), { suggestions: [row({ id: 'new' }), row({ id: 'old', explicit: false })] });

    const s = modal(qc);
    expect(s).not.toContain(ko['lawLinkFind.scanning']);
    expect(s).toContain('읽은 조문 12개');
    expect(s).toContain('새 추천 1건');
    expect(s.split('data-testid="law-find-row"')).toHaveLength(3); // 줄 둘 — 확정한 줄은 빠졌다
    expect(s.split('data-testid="law-find-new"')).toHaveLength(2);
    expect(s).toMatch(/data-testid="law-find-bulk">선택한 1건 확정<\/button>/);
    // 그리는 것만으로는 서버를 부르지 않는다
    expect(api.post).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalled();
  });
});
