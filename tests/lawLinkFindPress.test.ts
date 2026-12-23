import { createElement, type ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// 서버를 부르지 않는다 — 보낸 경로와 값만 본다
vi.mock('../apps/web/src/api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
// 알림은 브라우저의 타이머(window)를 쓴다 — 여기서는 불렸는지만 본다
vi.mock('../apps/web/src/stores/toastStore', async (original) => ({ ...(await original<typeof import('../apps/web/src/stores/toastStore')>()), toast: vi.fn() }));

import client from '../apps/web/src/api/client';
import { AMENDMENT_SUMMARY_KEY } from '../apps/web/src/api/amendmentSummary';
import { policyFindKey, suggestedLinksKey, type PolicySuggestResult, type SuggestedLinkRow } from '../apps/web/src/api/lawLinkFind';
import type { LawLink } from '../apps/web/src/api/lawLinks';
import { LawLinksPanel } from '../apps/web/src/components/LawLinksPanel';
import RegisterLawModal from '../apps/web/src/components/RegisterLawModal';
import { BulkConfirmDialog } from '../apps/web/src/components/law-links/BulkConfirmDialog';
import { LawFindSuggestionList } from '../apps/web/src/components/law-links/LawFindSuggestionList';
import PolicyLawFindModal from '../apps/web/src/components/law-links/PolicyLawFindModal';
import { PolicyLawFindView } from '../apps/web/src/components/law-links/PolicyLawFindView';
import { groupSuggestions, type FindView } from '../apps/web/src/lib/lawLinkFind';
import { toast } from '../apps/web/src/stores/toastStore';
import { buttonOf, byTestId, change, drawSteps, drawTree, findAll, isDisabled, press, textOf, type El, type TreeNode } from './pressKit';

/*
 * 법령 인용 찾기 화면의 단추가 실제로 무엇을 부르는가 (T-166, SRS LAW-26 — 검토 반영).
 *
 * 그림 시험(`lawLinkFindView.test.ts`)은 무엇이 보이는지를, 계산 시험은 무엇을 정하는지를 본다. 그 사이 — 단추에 단 동작이 맞는 것을 부르는지 —
 * 가 비어 있었다(확정 단추가 미리 보기를 건너뛰어도, 체크 칸이 아무것도 안 해도 시험이 통과했다). 여기서는 그린 요소의 동작을 직접 눌러 본다.
 */
const api = client as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const noop = () => undefined;
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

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
const loose = (over: Partial<SuggestedLinkRow> = {}) => row({ explicit: false, suggestDetail: { rule: 'article', via: 'same', explicit: false }, ...over });
const ready = (rows: SuggestedLinkRow[], unregistered: { name: string; count: number }[] = []): FindView => ({
  status: 'ready',
  summary: { articles: 12, created: 0, scanned: 7, mentions: 0, unregistered, truncated: false },
  rows,
});
const buttons = (tree: TreeNode[], text: string) => findAll(tree, (el) => el.tag === 'button' && textOf(el) === text);
const checkboxes = (tree: TreeNode[]) => findAll(tree, (el) => el.tag === 'input' && el.props.type === 'checkbox');
const withQuery = (qc: QueryClient) => (inner: ReactElement) => createElement(QueryClientProvider, { client: qc }, inner);

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  vi.mocked(toast).mockReset();
});

describe('규정 전체 찾기 창의 그림 — 단추가 부르는 것 (T-166)', () => {
  const handlers = () => ({
    onToggle: vi.fn(),
    onSelectAll: vi.fn(),
    onClearAll: vi.fn(),
    onRescan: vi.fn(),
    onRegister: vi.fn(),
    onOpenArticle: vi.fn(),
    onBulk: vi.fn(),
    onClose: vi.fn(),
  });
  const view = (found: FindView, h: ReturnType<typeof handlers>, over: Partial<Parameters<typeof PolicyLawFindView>[0]> = {}) =>
    drawTree(
      createElement(PolicyLawFindView, {
        policyTitle: 'HR-01 취업규칙',
        view: found,
        error: null,
        rescanning: false,
        listRefreshing: false,
        listFailed: false,
        unchecked: new Set<string>(),
        locked: false,
        ...h,
        ...over,
      }),
    );

  it("'선택한 N건 확정'은 고른 줄의 id 를 넘긴다 — 사용자가 푼 줄과 명시 인용이 아닌 줄은 빠진다", () => {
    const h = handlers();
    const tree = view(ready([row({ id: 'e1' }), loose({ id: 'n1' }), row({ id: 'e2' }), row({ id: 'e3' })]), h, { unchecked: new Set(['e2']) });
    press(byTestId(tree, 'law-find-bulk'));
    expect(h.onBulk).toHaveBeenCalledTimes(1);
    expect(h.onBulk).toHaveBeenCalledWith(['e1', 'e3']);
  });

  it('한 번에 보낼 수 있는 200건까지만 넘긴다 — 단추에 적은 수와 넘기는 수가 같다', () => {
    const h = handlers();
    const tree = view(ready(Array.from({ length: 201 }, (_, i) => row({ id: `m${i}` }))), h);
    const bulk = byTestId(tree, 'law-find-bulk');
    expect(textOf(bulk)).toBe('선택한 200건 확정');
    press(bulk);
    const sent = h.onBulk.mock.calls[0][0] as string[];
    expect(sent).toHaveLength(200);
    expect([sent[0], sent[199]]).toEqual(['m0', 'm199']);
  });

  it('고른 것이 없으면 확정 단추는 눌리지 않는다', () => {
    const h = handlers();
    const tree = view(ready([row({ id: 'e1' })]), h, { unchecked: new Set(['e1']) });
    expect(isDisabled(byTestId(tree, 'law-find-bulk'))).toBe(true);
    expect(() => press(byTestId(tree, 'law-find-bulk'))).toThrow('막혀 있어');
    expect(h.onBulk).not.toHaveBeenCalled();
  });

  it('체크 칸을 누르면 그 줄을 넘긴다 — 명시 인용이 아닌 줄의 칸은 눌리지 않는다', () => {
    const h = handlers();
    const e2 = row({ id: 'e2', lawArticleLabel: '제61조' });
    const tree = view(ready([row({ id: 'e1' }), loose({ id: 'n1' }), e2]), h);
    const [first, blocked, third] = checkboxes(tree);
    change(third);
    expect(h.onToggle).toHaveBeenCalledTimes(1);
    expect(h.onToggle).toHaveBeenCalledWith(e2);
    change(first);
    expect((h.onToggle.mock.calls[1][0] as SuggestedLinkRow).id).toBe('e1');
    expect(isDisabled(blocked)).toBe(true);
    expect(() => change(blocked)).toThrow('막혀 있어');
  });

  it('다시 찾기·모두 선택·모두 해제·닫기(머리의 X 와 아래 단추)가 저마다 제 동작을 부른다', () => {
    const h = handlers();
    const tree = view(ready([row({ id: 'e1' }), row({ id: 'e2' })]), h, { unchecked: new Set(['e1']) });
    press(buttonOf(tree, '다시 찾기'));
    expect(h.onRescan).toHaveBeenCalledTimes(1);
    press(buttonOf(tree, '명시 인용 모두 선택'));
    expect(h.onSelectAll).toHaveBeenCalledTimes(1);
    press(buttonOf(tree, '선택 모두 해제'));
    expect(h.onClearAll).toHaveBeenCalledTimes(1);
    const close = findAll(tree, (el) => el.tag === 'button' && (textOf(el) === '닫기' || el.props['aria-label'] === '닫기'));
    expect(close).toHaveLength(2);
    close.forEach(press);
    expect(h.onClose).toHaveBeenCalledTimes(2);
    expect(h.onBulk).not.toHaveBeenCalled();
  });

  it("'법령 등록'은 그 법령 이름을, '조문 열기'는 그 조문을 넘긴다", () => {
    const h = handlers();
    const rows = [row({ id: 'a', articleId: 'A2', articleLabel: '제2조(정의)', articleOrder: 2 }), row({ id: 'b', articleId: 'A7', articleLabel: '제7조(휴가)', articleOrder: 7 })];
    const tree = view(ready(rows, [{ name: '산업안전보건법', count: 2 }, { name: '고용보험법', count: 1 }]), h);
    press(findAll(tree, (el) => el.tag === 'button' && el.props['aria-label'] === '고용보험법 등록')[0]);
    expect(h.onRegister).toHaveBeenCalledWith('고용보험법');
    const open = buttons(tree, '조문 열기');
    expect(open).toHaveLength(2);
    press(open[1]);
    expect(h.onOpenArticle).toHaveBeenCalledTimes(1);
    expect(h.onOpenArticle).toHaveBeenCalledWith('A7');
  });

  it("확정하는 중(locked)에는 '조문 열기'도 눌리지 않는다 — 창이 내려가면 확정 결과를 볼 곳이 없다", () => {
    const h = handlers();
    const tree = view(ready([row({ id: 'e1' })]), h, { locked: true });
    const [open] = buttons(tree, '조문 열기');
    expect(isDisabled(open)).toBe(true);
    // 다시 찾는 중에는 눌린다 — 막는 것은 확정하는 동안뿐이다
    const rescanning = view(ready([row({ id: 'e1' })]), h, { rescanning: true });
    expect(isDisabled(buttons(rescanning, '조문 열기')[0])).toBe(false);
  });

  it("추천 목록만 그려도 같다 — 체크 칸은 그 줄을, '조문 열기'는 그 조문을 넘기고, 막으라고 하면(openDisabled) 막는다", () => {
    const onToggle = vi.fn();
    const onOpenArticle = vi.fn();
    const e1 = row({ id: 'e1' });
    const list = (over: Partial<Parameters<typeof LawFindSuggestionList>[0]> = {}) =>
      drawTree(createElement(LawFindSuggestionList, { groups: groupSuggestions([e1]), unchecked: new Set<string>(), onToggle, onOpenArticle, ...over }));
    const tree = list();
    change(checkboxes(tree)[0]);
    expect(onToggle).toHaveBeenCalledWith(e1);
    press(buttonOf(tree, '조문 열기'));
    expect(onOpenArticle).toHaveBeenCalledWith('A1');
    expect(isDisabled(buttonOf(list({ openDisabled: true }), '조문 열기'))).toBe(true);
    expect(isDisabled(checkboxes(list({ disabled: true }))[0])).toBe(true);
  });
});

describe('한꺼번에 확정 확인 창 — 단추가 부르는 것 (T-166)', () => {
  const none = { notExplicit: 0, notSuggested: 0, notFound: 0 };
  const preview = { confirmable: 2, skipped: 0, skippedDetail: none, candidates: 1 };
  const dialog = (over: Partial<Parameters<typeof BulkConfirmDialog>[0]>) => {
    const h = { onRetryPreview: vi.fn(), onConfirm: vi.fn(), onClose: vi.fn() };
    const tree = drawTree(createElement(BulkConfirmDialog, { phase: 'ready', ...h, ...over }), (inner) => createElement(MemoryRouter, null, inner));
    return { tree, h };
  };

  it("'확정'은 확정을, '취소'는 닫기를 부른다 — 서로 바뀌지 않는다", () => {
    const { tree, h } = dialog({ preview });
    press(buttonOf(tree, '확정'));
    expect(h.onConfirm).toHaveBeenCalledTimes(1);
    expect(h.onClose).not.toHaveBeenCalled();
    expect(h.onRetryPreview).not.toHaveBeenCalled();
    press(buttonOf(tree, '취소'));
    expect(h.onClose).toHaveBeenCalledTimes(1);
    expect(h.onConfirm).toHaveBeenCalledTimes(1);
  });

  it("미리 보기를 못 받았으면 '다시 시도'가 미리 보기를 다시 청한다 — 확정을 부르지 않는다", () => {
    const { tree, h } = dialog({ phase: 'previewFailed', error: '세지 못했습니다.' });
    press(buttonOf(tree, '다시 시도'));
    expect(h.onRetryPreview).toHaveBeenCalledTimes(1);
    expect(h.onConfirm).not.toHaveBeenCalled();
  });

  it('확정할 수 있는 것이 없거나 확정하는 중이면 확정이 눌리지 않고, 결과에서는 닫기만 닫는다', () => {
    const nothing = dialog({ preview: { ...preview, confirmable: 0, skipped: 2 } });
    expect(isDisabled(buttonOf(nothing.tree, '확정'))).toBe(true);
    const busy = dialog({ phase: 'confirming', preview });
    expect(isDisabled(buttonOf(busy.tree, '확정하는 중…'))).toBe(true);
    expect(isDisabled(buttonOf(busy.tree, '취소'))).toBe(true);
    const done = dialog({ phase: 'done', preview, result: { confirmed: 2, skipped: 0, skippedDetail: none, candidates: 1, failed: false } });
    expect(findAll(done.tree, (el: El) => el.tag === 'button').map(textOf)).toEqual(['닫기']);
    press(buttonOf(done.tree, '닫기'));
    expect(done.h.onClose).toHaveBeenCalledTimes(1);
    expect(done.h.onConfirm).not.toHaveBeenCalled();
  });
});

describe('규정 전체 찾기 창 — 그림과 요청을 잇는 줄 (T-166)', () => {
  const scanResult = (suggestions: SuggestedLinkRow[]): PolicySuggestResult => ({ policyId: 'P1', articles: 12, created: 0, scanned: 4, mentions: 0, unregistered: [], suggestions, truncated: false });
  const modalEl = (props: Partial<Parameters<typeof PolicyLawFindModal>[0]> = {}) =>
    createElement(PolicyLawFindModal, { policyId: 'P1', policyTitle: 'HR-01 취업규칙', onClose: noop, ...props });
  /** 창이 건 찾기 조회의 차례 — 다음에 그리는 창은 그다음 차례를 쓴다 */
  const nextOpenId = () => {
    const probe = new QueryClient();
    drawTree(modalEl(), withQuery(probe));
    return (probe.getQueryCache().findAll({ queryKey: ['law-link-find', 'P1'] })[0].queryKey[2] as number) + 1;
  };
  /** 찾기 응답을 받아 둔 조회 저장소 — 다음에 그리는 창이 그 응답을 쓴다 */
  const scanned = (found: PolicySuggestResult) => {
    const qc = new QueryClient();
    qc.setQueryData(policyFindKey('P1', nextOpenId()), found);
    qc.setQueryData(suggestedLinksKey('P1'), { suggestions: found.suggestions });
    return qc;
  };
  /** 찾기 응답을 받아 둔 창 */
  const opened = (rows: SuggestedLinkRow[], props: Partial<Parameters<typeof PolicyLawFindModal>[0]> = {}) => drawTree(modalEl(props), withQuery(scanned(scanResult(rows))));

  it("'선택한 N건 확정'을 누르면 미리 보기만 나간다 — 확정 요청은 나가지 않는다", async () => {
    api.post.mockResolvedValue({ data: { confirmable: 2, skipped: 0, candidates: 1 } });
    const tree = opened([row({ id: 'x' }), loose({ id: 'n' }), row({ id: 'y' })]);
    expect(api.post).not.toHaveBeenCalled();
    press(byTestId(tree, 'law-find-bulk'));
    await flush();
    expect(api.post.mock.calls).toEqual([['/law-links/confirm-bulk/preview', { linkIds: ['x', 'y'] }]]);
    expect(api.get).not.toHaveBeenCalled();
  });

  it("'다시 찾기'는 규정을 다시 찾고, 닫기와 '조문 열기'는 넘겨받은 동작을 부른다", async () => {
    const onClose = vi.fn();
    const onOpenArticle = vi.fn();
    api.post.mockResolvedValue({ data: scanResult([row({ id: 'x' })]) });
    const tree = opened([row({ id: 'x' })], { onClose, onOpenArticle });
    press(buttonOf(tree, '다시 찾기'));
    await flush();
    expect(api.post.mock.calls).toEqual([['/law-links/suggest-policy', { policyId: 'P1' }]]);
    press(buttonOf(tree, '조문 열기'));
    expect(onOpenArticle).toHaveBeenCalledWith('A1');
    press(buttonOf(tree, '닫기'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('체크 칸을 풀면 그 줄이 빠진 묶음으로 미리 보기가 나간다 — 단추에 적힌 수도 함께 준다', async () => {
    api.post.mockResolvedValue({ data: { confirmable: 1, skipped: 0, candidates: 0 } });
    const qc = scanned(scanResult([row({ id: 'x' }), loose({ id: 'n' }), row({ id: 'y' })]));
    const tree = drawSteps(
      modalEl(),
      [
        (first) => {
          expect(textOf(byTestId(first, 'law-find-bulk'))).toBe('선택한 2건 확정');
          change(checkboxes(first)[0]);
        },
      ],
      withQuery(qc),
    );
    expect(checkboxes(tree).map((box) => box.props.checked)).toEqual([false, false, true]);
    const bulk = byTestId(tree, 'law-find-bulk');
    expect(textOf(bulk)).toBe('선택한 1건 확정');
    press(bulk);
    await flush();
    expect(api.post.mock.calls).toEqual([['/law-links/confirm-bulk/preview', { linkIds: ['y'] }]]);
  });

  it("'선택 모두 해제'를 누르면 확정 단추가 막히고, '명시 인용 모두 선택'으로 되돌린다", () => {
    const qc = scanned(scanResult([row({ id: 'x' }), row({ id: 'y' })]));
    const tree = drawSteps(
      modalEl(),
      [
        (first) => press(buttonOf(first, '선택 모두 해제')),
        (second) => {
          expect(isDisabled(byTestId(second, 'law-find-bulk'))).toBe(true);
          expect(checkboxes(second).map((box) => box.props.checked)).toEqual([false, false]);
          press(buttonOf(second, '명시 인용 모두 선택'));
        },
      ],
      withQuery(qc),
    );
    expect(textOf(byTestId(tree, 'law-find-bulk'))).toBe('선택한 2건 확정');
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe('법령 등록 창 — 등록이 끝나면 부른 쪽에 알린다 (T-166)', () => {
  const law = { mst: 'MST-1', lawId: '001', title: '산업안전보건법', shortTitle: null, lawType: '법률', revisionType: '일부개정', ministry: '고용노동부', promulgationDate: '2026-01-01', promulgationNo: '1', effectiveDate: '2026-07-01', status: '현행' };
  const modal = (props: { onClose: () => void; onRegistered?: () => void }) => {
    const qc = new QueryClient();
    qc.setQueryData(['lawgokr', 'status'], { configured: true });
    qc.setQueryData(['lawgokr', 'search-for-register', '산업안전보건법'], { pages: [{ total: 1, page: 1, display: 100, ranked: true, items: [law] }], pageParams: [1] });
    qc.setQueryData(['laws', 'list'], []);
    return { qc, tree: drawTree(createElement(RegisterLawModal, { initialQuery: '산업안전보건법', ...props }), withQuery(qc)) };
  };

  it('등록하면 법령을 등록하고, 창을 닫은 뒤 등록이 끝났다고 알린다 — 법령 목록도 다시 받게 한다', async () => {
    const order: string[] = [];
    const onClose = vi.fn(() => void order.push('close'));
    const onRegistered = vi.fn(() => void order.push('registered'));
    api.post.mockResolvedValue({ data: { id: 'LAW9', lawName: '산업안전보건법', articleCount: 175 } });
    const { qc, tree } = modal({ onClose, onRegistered });
    press(buttonOf(tree, '등록'));
    await flush();
    expect(api.post.mock.calls).toEqual([['/laws', { mst: 'MST-1' }]]);
    expect(order).toEqual(['close', 'registered']);
    expect(qc.getQueryState(['laws', 'list'])?.isInvalidated).toBe(true);
    expect(vi.mocked(toast)).toHaveBeenCalledTimes(1);
  });

  it('이미 추적 중이던 법령이어도 알린다 — 부른 쪽이 인용을 다시 찾는다', async () => {
    const onRegistered = vi.fn();
    api.post.mockResolvedValue({ data: { id: 'LAW9', lawName: '산업안전보건법', articleCount: 175, alreadyTracked: true } });
    press(buttonOf(modal({ onClose: noop, onRegistered }).tree, '등록'));
    await flush();
    expect(onRegistered).toHaveBeenCalledTimes(1);
  });

  it('등록에 실패하면 닫지도 알리지도 않는다. 알림을 받지 않는 화면(법령 관리)에서도 등록은 그대로 된다', async () => {
    const onClose = vi.fn();
    const onRegistered = vi.fn();
    api.post.mockRejectedValue({ response: { status: 502, data: { message: '법제처에서 법령을 받지 못했습니다.' } } });
    press(buttonOf(modal({ onClose, onRegistered }).tree, '등록'));
    await flush();
    expect(onClose).not.toHaveBeenCalled();
    expect(onRegistered).not.toHaveBeenCalled();
    expect(vi.mocked(toast)).not.toHaveBeenCalled();

    api.post.mockResolvedValue({ data: { id: 'LAW9', lawName: '산업안전보건법', articleCount: 175 } });
    const plain = vi.fn();
    press(buttonOf(modal({ onClose: plain }).tree, '등록'));
    await flush();
    expect(plain).toHaveBeenCalledTimes(1);
  });
});

describe('조문 패널(걸린 법) — 자동 찾기가 부르는 것 (T-166)', () => {
  const BY_A1 = ['law-links', 'by-article', 'A1', 'V1'] as const;
  const BY_A2 = ['law-links', 'by-article', 'A2', 'V7'] as const;
  const BY_LAW = ['law-links', 'by-law-article', 'LA60'] as const;
  const panel = (links: LawLink[] = []) => {
    const qc = new QueryClient();
    qc.setQueryData(BY_A1, links);
    for (const key of [BY_A2, BY_LAW, AMENDMENT_SUMMARY_KEY]) qc.setQueryData(key, { seeded: true });
    return { qc, tree: drawTree(createElement(LawLinksPanel, { articleId: 'A1', currentVersionId: 'V1', canEdit: true }), withQuery(qc)) };
  };
  const stale = (qc: QueryClient, key: readonly unknown[]) => qc.getQueryState(key)?.isInvalidated;

  it('자동 찾기를 누르면 그 조문을 찾고, 끝나면 그 조문의 연결 목록과 개정 후보 숫자를 다시 받게 한다 — 다른 조문·법령 화면은 건드리지 않는다', async () => {
    api.post.mockResolvedValue({ data: { created: [], scanned: 0 } });
    const { qc, tree } = panel();
    press(buttonOf(tree, '자동 찾기'));
    await flush();
    expect(api.post.mock.calls).toEqual([['/law-links/suggest', { articleId: 'A1' }]]);
    expect(stale(qc, BY_A1)).toBe(true);
    expect(stale(qc, AMENDMENT_SUMMARY_KEY)).toBe(true);
    expect(stale(qc, BY_A2)).toBe(false);
    expect(stale(qc, BY_LAW)).toBe(false);
  });

  it('찾기가 실패하면 목록을 다시 받지 않는다', async () => {
    api.post.mockRejectedValue(new Error('Network Error'));
    const { qc, tree } = panel();
    press(buttonOf(tree, '자동 찾기'));
    await flush();
    expect(stale(qc, BY_A1)).toBe(false);
    expect(stale(qc, AMENDMENT_SUMMARY_KEY)).toBe(false);
  });
});
