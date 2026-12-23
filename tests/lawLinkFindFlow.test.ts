import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// 서버를 부르지 않는다 — 보낸 경로와 값만 본다
vi.mock('../apps/web/src/api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));

import { AMENDMENT_SUMMARY_KEY } from '../apps/web/src/api/amendmentSummary';
import { suggestedLinksKey } from '../apps/web/src/api/lawLinkFind';
import { BulkConfirmDialog } from '../apps/web/src/components/law-links/BulkConfirmDialog';
import { PolicyLawFindView } from '../apps/web/src/components/law-links/PolicyLawFindView';
import {
  api,
  appLike,
  CONFIRM,
  flush,
  gets,
  held,
  ko,
  LIST,
  loose,
  opened,
  openWindow,
  posts,
  PREVIEW,
  previewOf,
  refusal,
  resultOf,
  row,
  SCAN,
  scanResult,
  server,
  shownIds,
  startServer,
  wait,
  type FindWindow,
} from './lawLinkFindFlowKit';
import { buttonOf, byTestId, drawTree, findAll, press, textOf } from './pressKit';

/*
 * 규정 전체 찾기 창의 흐름 (T-166, SRS LAW-26 — 검토 반영).
 *
 * 창이 조회·확정을 잇는 줄을 실제 조회 저장소와 관찰자로 돌려 본다 — 가짜인 것은 서버뿐이다(`lawLinkFindFlowKit`). 창(`PolicyLawFindModal`)은
 * 상태와 조회를 만들어 흐름(`findModalModel`)에 넘기기만 하므로, 같은 설정으로 만든 '창 흉내'에서 흐름의 단추를 눌러 무엇이 나가는지 본다.
 * 지키는 것: 미리 보기 없이 확정이 나가지 않는다, 확정한 뒤에는(실패해도) 목록만 다시 받고 규정은 다시 훑지 않는다, 확정하는 동안에는
 * 닫히지 않는다, 법령을 등록하면 다시 찾는다. 조회·요청 설정 자체는 `lawLinkFindQueries.test.ts` 가 잰다.
 */
const BY_ARTICLE = ['law-links', 'by-article', 'A1', 'V1'] as const;

beforeEach(() => startServer());

describe('규정 전체 찾기 창의 흐름 — 누르면 무엇이 나가는가 (T-166)', () => {
  it('열면 규정 전체를 한 번 찾고, 받은 목록을 그대로 쓴다 — 목록을 따로 청하지 않는다', async () => {
    const w = await opened();
    expect(posts(SCAN)).toEqual([[SCAN, { policyId: 'P1' }]]);
    expect(gets(LIST)).toHaveLength(0);
    const { view, bulk, register } = w.model();
    expect(view.view).toMatchObject({ status: 'ready', summary: { articles: 12, created: 1, scanned: 4, truncated: false } });
    expect(shownIds(w)).toEqual(['x', 'y', 'n']);
    expect(view).toMatchObject({ policyTitle: 'HR-01 취업규칙', error: null, rescanning: false, listRefreshing: false, listFailed: false, locked: false, overlayOpen: false });
    expect([bulk, register]).toEqual([null, null]);
    // 갈 곳을 넘겨받지 않았으면 '조문 열기'를 두지 않는다
    expect(view.onOpenArticle).toBeUndefined();
    w.unmount();
  });

  it('처음 찾는 동안에는 찾는 중이고, 찾지 못하면 서버가 쓴 글로 알린다 — 앞서 받아 둔 목록은 보이지 않는다', async () => {
    const gate = held();
    server.scan = () => gate.promise;
    const qc = appLike();
    qc.setQueryData(suggestedLinksKey('P1'), { suggestions: [row({ id: 'left-over' })] });
    const w = openWindow(qc);
    await flush();
    expect(w.model().view).toMatchObject({ view: { status: 'loading' }, error: null, rescanning: false });
    gate.fail(refusal('규정을 찾을 수 없습니다.', 404));
    await flush();
    expect(w.model().view).toMatchObject({ view: { status: 'error' }, error: '규정을 찾을 수 없습니다.', rescanning: false });
    expect(posts(SCAN)).toHaveLength(1);
    expect(gets(LIST)).toHaveLength(0);
    w.unmount();
  });

  it("'선택한 N건 확정'은 미리 보기만 청한다 — 확정 요청은 나가지 않고, 확인 창이 미리 보기를 받는 중으로 뜬다", async () => {
    const w = await opened();
    w.model().view.onBulk(['x', 'y']);
    expect(w.state.batch).toEqual(['x', 'y']);
    expect(w.model().bulk).toMatchObject({ phase: 'previewing', preview: undefined, result: undefined, error: null });
    expect(w.model().view).toMatchObject({ overlayOpen: true, locked: false });
    await flush();
    expect(api.post.mock.calls.slice(1)).toEqual([[PREVIEW, { linkIds: ['x', 'y'] }]]);
    expect(w.model().bulk).toMatchObject({ phase: 'ready', preview: { confirmable: 2, candidates: 1 }, error: null });
    w.unmount();
  });

  it('고른 것이 없으면 아무것도 보내지 않고 확인 창도 뜨지 않는다', async () => {
    const w = await opened();
    w.model().view.onBulk([]);
    await flush();
    expect(w.model().bulk).toBeNull();
    expect(api.post.mock.calls).toHaveLength(1);
    w.unmount();
  });

  it('미리 보기를 받는 중·못 받았을 때·확정할 것이 없을 때는 확정을 불러도 확정 요청이 나가지 않는다', async () => {
    const gate = held();
    server.preview = () => gate.promise;
    const w = await opened();
    w.model().view.onBulk(['x']);
    w.model().bulk?.onConfirm();
    await flush();
    gate.fail(new Error('Network Error'));
    await flush();
    expect(w.model().bulk).toMatchObject({ phase: 'previewFailed', error: ko['lawLinkFind.preview.failed'], preview: undefined });
    w.model().bulk?.onConfirm();

    // '다시 시도'는 같은 묶음으로 미리 보기를 다시 청한다. 서버가 쓴 글로 거절하면 그 글을 보인다
    server.preview = () => Promise.reject(refusal('확정하면 생길 개정 후보를 세지 못했습니다 — 잠시 뒤 다시 시도하세요.'));
    w.model().bulk?.onRetryPreview();
    await flush();
    expect(w.model().bulk).toMatchObject({ phase: 'previewFailed', error: '확정하면 생길 개정 후보를 세지 못했습니다 — 잠시 뒤 다시 시도하세요.' });
    server.preview = () => previewOf({ confirmable: 0, skipped: 1 });
    w.model().bulk?.onRetryPreview();
    await flush();
    expect(posts(PREVIEW)).toEqual(Array.from({ length: 3 }, () => [PREVIEW, { linkIds: ['x'] }]));
    expect(w.model().bulk).toMatchObject({ phase: 'ready', preview: { confirmable: 0 }, error: null });
    w.model().bulk?.onConfirm();
    await flush();
    expect(posts(CONFIRM)).toHaveLength(0);
    w.unmount();
  });

  it('확정하면 고른 묶음 그대로 확정을 청하고, 끝나면 목록만 한 번 새로 받는다 — 규정은 다시 훑지 않는다', async () => {
    const w = await opened();
    for (const key of [BY_ARTICLE, AMENDMENT_SUMMARY_KEY]) w.qc.setQueryData(key, { seeded: true });
    server.list = () => ({ suggestions: [loose], truncated: false });
    w.model().view.onBulk(['x', 'y']);
    await flush();
    w.model().bulk?.onConfirm();
    await flush();
    expect(posts(CONFIRM)).toEqual([[CONFIRM, { linkIds: ['x', 'y'] }]]);
    expect(gets(LIST)).toEqual([[LIST, { params: { policyId: 'P1' } }]]);
    expect(posts(SCAN)).toHaveLength(1);
    expect(w.model().bulk).toMatchObject({ phase: 'done', result: { confirmed: 2, candidates: 1 }, error: null });
    expect(shownIds(w)).toEqual(['n']);
    expect([BY_ARTICLE, AMENDMENT_SUMMARY_KEY].map((key) => w.qc.getQueryState(key)?.isInvalidated)).toEqual([true, true]);
    w.unmount();
  });

  it('확정하는 동안에는 찾기 창도 확인 창도 닫히지 않고 조문으로 가지도 않는다 — 확정은 한 번만 나가고, 끝나면 다시 닫힌다', async () => {
    const onClose = vi.fn();
    const onOpenArticle = vi.fn();
    const gate = held();
    server.confirm = () => gate.promise;
    const w = await opened({ onClose, onOpenArticle });
    w.model().view.onBulk(['x']);
    await flush();
    w.model().bulk?.onConfirm();
    await flush();
    const busy = w.model();
    expect(busy.bulk?.phase).toBe('confirming');
    expect(busy.view.locked).toBe(true);
    busy.view.onClose();
    busy.view.onOpenArticle?.('A1');
    busy.bulk?.onClose();
    busy.bulk?.onConfirm();
    busy.onKeyDown({ key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(onOpenArticle).not.toHaveBeenCalled();
    expect(w.state.batch).toEqual(['x']);

    gate.release(resultOf({ confirmed: 1 }));
    await flush();
    expect(posts(CONFIRM)).toHaveLength(1);
    const done = w.model();
    expect(done.view.locked).toBe(false);
    done.view.onOpenArticle?.('A1');
    expect(onOpenArticle).toHaveBeenCalledWith('A1');
    done.bulk?.onClose();
    expect(w.state.batch).toBeNull();
    w.model().view.onClose();
    expect(onClose).toHaveBeenCalledTimes(1);
    w.unmount();
  });

  it('확정이 실패해도 목록을 새로 받고, 무엇을 하면 되는지 알린 뒤 다시 확정할 수 있다', async () => {
    server.confirm = () => Promise.reject(refusal('Internal server error'));
    const w = await opened();
    w.model().view.onBulk(['x']);
    await flush();
    w.model().bulk?.onConfirm();
    await flush();
    expect(w.model().bulk).toMatchObject({ phase: 'confirmFailed', error: ko['lawLinkFind.confirmFailed'], result: undefined });
    expect(w.model().view.locked).toBe(false);
    expect(gets(LIST)).toHaveLength(1);
    server.confirm = () => resultOf({ confirmed: 1 });
    w.model().bulk?.onConfirm();
    await flush();
    expect(posts(CONFIRM)).toHaveLength(2);
    expect(w.model().bulk).toMatchObject({ phase: 'done', result: { confirmed: 1 } });
    w.unmount();
  });

  it('확정 뒤 목록을 새로 받는 동안에는 받는 중이라고, 받지 못하면 그렇다고 알리고 앞 목록을 둔다', async () => {
    const gate = held();
    server.list = () => gate.promise;
    const w = await opened();
    w.model().view.onBulk(['x']);
    await flush();
    w.model().bulk?.onConfirm();
    await flush();
    expect(w.model().view).toMatchObject({ listRefreshing: true, listFailed: false });
    gate.fail(new Error('Network Error'));
    await wait(40);
    expect(w.model().view).toMatchObject({ listFailed: true, listRefreshing: false });
    expect(shownIds(w)).toEqual(['x', 'y', 'n']);
    w.unmount();
  });

  it('미리 보기가 건너뛸 것이 있다고 했는데 확정하지 않고 닫으면 목록을 새로 받는다 — 건너뛸 것이 없었으면 받지 않는다', async () => {
    const w = await opened();
    w.model().view.onBulk(['x']);
    await flush();
    w.model().bulk?.onClose();
    await flush();
    expect(w.model().bulk).toBeNull();
    expect(gets(LIST)).toHaveLength(0);

    server.preview = () => previewOf({ confirmable: 1, skipped: 1, skippedDetail: { notExplicit: 0, notSuggested: 1, notFound: 0 } });
    server.list = () => ({ suggestions: [row({ id: 'x' }), loose] });
    w.model().view.onBulk(['x', 'y']);
    await flush();
    w.model().bulk?.onClose();
    await flush();
    expect(gets(LIST)).toHaveLength(1);
    expect(shownIds(w)).toEqual(['x', 'n']);
    expect(posts(SCAN)).toHaveLength(1);
    expect(posts(CONFIRM)).toHaveLength(0);
    w.unmount();
  });

  it('결과를 닫고 다음 묶음을 확정하러 가면 앞 묶음의 결과가 남아 있지 않다 — 다시 미리 보기부터다', async () => {
    const w = await opened();
    w.model().view.onBulk(['x']);
    await flush();
    w.model().bulk?.onConfirm();
    await flush();
    expect(w.model().bulk?.phase).toBe('done');
    w.model().bulk?.onClose();
    // 확정까지 했으면 닫을 때 목록을 또 받지 않는다 — 확정 뒤처리가 이미 받았다
    await flush();
    expect(gets(LIST)).toHaveLength(1);

    w.model().view.onBulk(['y']);
    expect(w.model().bulk).toMatchObject({ phase: 'previewing', result: undefined });
    await flush();
    expect(w.model().bulk?.phase).toBe('ready');
    expect(posts(CONFIRM)).toHaveLength(1);
    w.unmount();
  });

  it('Esc 는 맨 위 창 하나만 닫는다 — 법령 등록 창은 스스로 닫고, 한글을 조합하는 중의 Esc 와 다른 글쇠는 아무것도 닫지 않는다', async () => {
    const onClose = vi.fn();
    const w = await opened({ onClose });
    w.model().onKeyDown({ key: 'Enter' });
    w.model().onKeyDown({ key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();

    w.model().view.onRegister('산업안전보건법');
    w.model().onKeyDown({ key: 'Escape' });
    expect(w.state.registerName).toBe('산업안전보건법');
    expect(onClose).not.toHaveBeenCalled();
    w.model().register?.onClose();
    expect(w.model().register).toBeNull();

    w.model().view.onBulk(['x']);
    w.model().onKeyDown({ key: 'Escape' });
    expect(w.state.batch).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    w.model().onKeyDown({ key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    w.unmount();
  });

  it('등록되지 않은 법령을 등록하러 가면 그 이름으로 등록 창이 뜨고, 등록이 끝나면 앞 결과를 보인 채 규정을 다시 찾는다', async () => {
    const w = await opened();
    w.model().view.onRegister('산업안전보건법');
    const { register, view } = w.model();
    expect(register?.initialQuery).toBe('산업안전보건법');
    expect(view.overlayOpen).toBe(true);
    // 등록 창은 등록이 끝나면 닫고 나서 알린다. 등록한 법령의 인용이 이번에는 추천으로 올라온다
    server.scan = () => scanResult({ created: 2, suggestions: [row({ id: 'z', isNew: true })] });
    register?.onClose();
    register?.onRegistered();
    expect(w.model().register).toBeNull();
    expect(w.model().view).toMatchObject({ rescanning: true, view: { status: 'ready' }, overlayOpen: false });
    expect(shownIds(w)).toEqual(['x', 'y', 'n']);
    await flush();
    expect(posts(SCAN)).toHaveLength(2);
    expect(w.model().view).toMatchObject({ rescanning: false, view: { summary: { created: 2 } } });
    expect(shownIds(w)).toEqual(['z']);
    w.unmount();
  });

  it('다시 찾기는 규정을 다시 찾는다 — 실패하면 앞 결과를 둔 채 알리고, 저절로 다시 보내지 않는다', async () => {
    const w = await opened();
    server.scan = () => Promise.reject(new Error('Network Error'));
    w.model().view.onRescan();
    await wait(40);
    expect(posts(SCAN)).toHaveLength(2);
    expect(w.model().view).toMatchObject({ error: ko['lawLinkFind.scanFailed'], rescanning: false, view: { status: 'ready' } });
    expect(shownIds(w)).toEqual(['x', 'y', 'n']);

    // 다시 누르면 찾는 동안에는 실패 알림을 내리고, 찾으면 그대로 내려 둔다
    const gate = held();
    server.scan = () => gate.promise;
    w.model().view.onRescan();
    expect(w.model().view).toMatchObject({ error: null, rescanning: true });
    gate.release(scanResult());
    await flush();
    expect(w.model().view).toMatchObject({ error: null, rescanning: false });
    expect(posts(SCAN)).toHaveLength(3);
    w.unmount();
  });

  it('체크 칸·모두 선택·모두 해제는 고른 것을 바꾼다 — 명시 인용이 아닌 줄은 고를 수 없다', async () => {
    const w = await opened();
    const unchecked = () => [...w.model().view.unchecked].sort();
    w.model().view.onToggle(row({ id: 'x' }));
    expect(unchecked()).toEqual(['x']);
    w.model().view.onToggle(loose);
    expect(unchecked()).toEqual(['x']);
    w.model().view.onToggle(row({ id: 'x' }));
    expect(unchecked()).toEqual([]);
    w.model().view.onClearAll();
    expect(unchecked()).toEqual(['x', 'y']);
    w.model().view.onSelectAll();
    expect(unchecked()).toEqual([]);
    w.unmount();
  });

  it('잘림 안내는 지금 보이는 목록을 준 응답을 따른다 — 확정으로 줄어 다 실리면 내린다', async () => {
    server.scan = () => scanResult({ truncated: true });
    server.list = () => ({ suggestions: [loose], truncated: false });
    const w = await opened();
    const truncated = () => {
      const { view } = w.model().view;
      return view.status === 'ready' && view.summary.truncated;
    };
    expect(truncated()).toBe(true);
    w.model().view.onBulk(['x', 'y']);
    await flush();
    w.model().bulk?.onConfirm();
    await flush();
    expect(truncated()).toBe(false);
    w.unmount();
  });
});

describe('그림까지 이어서 — 단추만 눌러 찾기에서 확정 결과까지 (T-166)', () => {
  /** 그 순간의 창을 실제 부품으로 그린다 — 찾기 창과, 떠 있으면 그 위의 확인 창 */
  const draw = (w: FindWindow) => {
    const { view, bulk } = w.model();
    return drawTree(createElement(PolicyLawFindView, view, bulk ? createElement(BulkConfirmDialog, bulk) : null));
  };

  it("미리 선택된 명시 인용으로 '선택한 2건 확정' → 미리 보기 → '확정' → 결과 → '닫기'", async () => {
    const w = await opened();
    server.list = () => ({ suggestions: [loose] });
    const bulk = byTestId(draw(w), 'law-find-bulk');
    expect(textOf(bulk)).toBe('선택한 2건 확정');
    press(bulk);
    // 미리 보기를 받기 전에는 확정 단추가 없다
    expect(() => buttonOf(draw(w), '확정')).toThrow('0개');
    await flush();
    expect(textOf(byTestId(draw(w), 'law-find-preview-candidates'))).toBe('확정하면 개정 후보 1건이 생깁니다.');
    expect(posts(CONFIRM)).toHaveLength(0);

    press(buttonOf(draw(w), '확정'));
    await flush();
    expect(api.post.mock.calls.slice(1)).toEqual([
      [PREVIEW, { linkIds: ['x', 'y'] }],
      [CONFIRM, { linkIds: ['x', 'y'] }],
    ]);
    const done = draw(w);
    expect(textOf(byTestId(done, 'law-find-result'))).toContain('추천 연결 2건을 확정했습니다.');
    expect(textOf(byTestId(done, 'law-find-result'))).toContain('개정 후보 1건이 생겼습니다.');
    // '닫기'라고 적힌 단추는 찾기 창 아래의 것과 확인 창의 것 — 위에 뜬 확인 창이 뒤에 그려진다
    const close = findAll(done, (el) => el.tag === 'button' && textOf(el) === '닫기');
    expect(close).toHaveLength(2);
    press(close[1]);
    expect(w.model().bulk).toBeNull();
    expect(textOf(byTestId(draw(w), 'law-find-bulk'))).toBe('선택한 0건 확정');
    w.unmount();
  });
});
