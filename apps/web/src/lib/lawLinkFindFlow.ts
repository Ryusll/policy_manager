import { mutationOptions, queryOptions, type QueryClient } from '@tanstack/react-query';
import {
  lawLinkFindApi,
  policyFindKey,
  refreshAfterBulkConfirm,
  scanPolicyLinks,
  suggestedLinksKey,
  type BulkConfirmResult,
  type BulkPreview,
  type PolicySuggestResult,
  type SuggestedList,
} from '../api/lawLinkFind';
import type { BulkConfirmDialogProps } from '../components/law-links/BulkConfirmDialog';
import type { PolicyLawFindViewProps } from '../components/law-links/PolicyLawFindView';
import { bulkBusy, bulkPhase, canConfirmNow, escCloses, staleAfterPreview } from './lawLinkBulk';
import { findErrorText, findView, toggleUnchecked, uncheckAll } from './lawLinkFind';

/**
 * 규정 전체 법령 인용 찾기 창의 흐름 (T-166, SRS LAW-26) — 조회·요청을 어떻게 거는지, 그리고 창의 단추가 무엇을 부르는지.
 *
 * 창(`PolicyLawFindModal`) 밖에 둔 이유: 여기가 틀리면 사람이 보지 않은 채 확정이 나가거나(미리 보기를 건너뜀), 확정한 뒤에도 화면이
 * 옛 목록을 보인다. 창 안에 있으면 브라우저 없이는 잴 수 없어서, 조회·요청 설정과 '무엇을 누르면 무엇이 나가는가'를 함수로 빼
 * 단위 시험(`tests/lawLinkFindFlow.test.ts`)이 실제 조회 저장소로 돌려 본다. 창은 상태와 조회를 만들어 여기에 넘기고 받은 것을 그린다.
 */

/**
 * 규정 전체 찾기 조회. 찾기는 추천을 만드는 요청이지만 조회로 건다. 같은 규정을 다시 찾아도 이미 있는 조합은 다시 만들지 않으므로
 * 겹쳐도 해가 없고, 조회로 걸어야 (1) 개발 모드에서 창이 두 번 붙어도 요청이 한 번만 나가 '새 추천' 수가 0으로 덮이지 않고
 * (2) 다시 찾는 동안과 다시 찾다 실패했을 때 앞 결과가 남는다.
 *
 * 저절로 다시 보내지 않는다(재시도·창 초점·재연결 모두 끔) — 다시 찾기를 눌러야 한다. 앱 기본값은 실패하면 한 번 더 보낸다.
 * 키에 창을 연 차례(openId)를 넣어, 창을 다시 열면 앞서 열었을 때의 결과를 쓰지 않고 다시 찾는다(`policyFindKey`).
 * 조회가 주는 signal 은 쓰지 않는다 — 창이 떼어질 때 요청이 끊겨 (1)이 깨진다. 늦게 온 앞 찾기의 답은 `scanPolicyLinks` 가 가려낸다
 */
export const policyScanQuery = (qc: QueryClient, policyId: string, openId: number) =>
  queryOptions({
    queryKey: policyFindKey(policyId, openId),
    queryFn: () => scanPolicyLinks(qc, policyId),
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

/**
 * 확정 전 목록 조회 — 찾기가 넣어 준 것을 쓰다가, 확정한 뒤의 무효화로만 다시 받는다(규정을 다시 훑지 않는다).
 * 찾기 결과를 받은 뒤에만(scanned) 켠다 — 그 전에는 앞서 이 창을 열었을 때의 목록이 남아 있을 수 있다
 */
export const suggestedListQuery = (policyId: string, scanned: boolean) =>
  queryOptions({
    queryKey: suggestedLinksKey(policyId),
    queryFn: () => lawLinkFindApi.suggested(policyId),
    enabled: scanned,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

/** 한꺼번에 확정 미리 보기 요청 — 아무것도 바꾸지 않는 쪽만 부른다 */
export const bulkPreviewMutation = () => mutationOptions({ mutationFn: (ids: string[]) => lawLinkFindApi.previewBulk(ids) });

/** 한꺼번에 확정 요청. 실패했어도 일부는 확정됐을 수 있다 — 끝나면 늘 목록·연결·개정 후보 숫자를 다시 받는다 */
export const bulkConfirmMutation = (qc: QueryClient) =>
  mutationOptions({
    mutationFn: (ids: string[]) => lawLinkFindApi.confirmBulk(ids),
    onSettled: () => refreshAfterBulkConfirm(qc),
  });

type Call<T> = { data?: T; error: unknown; isPending: boolean; isError: boolean; mutate: (ids: string[]) => void };

/** 창이 만들어 넘기는 것 — 조회·요청의 지금 상태와 창의 상태(고름·확정 묶음·등록할 법령 이름) */
export type FindModalInput = {
  qc: QueryClient;
  policyId: string;
  policyTitle: string;
  t: (key: string, vars?: Record<string, string | number>) => string;
  scan: { data?: PolicySuggestResult; error: unknown; isError: boolean; isFetching: boolean; refetch: () => unknown };
  list: { data?: SuggestedList; isError: boolean; isFetching: boolean };
  preview: Call<BulkPreview>;
  confirm: Call<BulkConfirmResult> & { reset: () => void };
  /** 사용자가 선택을 푼 줄 — 명시 인용은 여기에 없으면 선택된 것이다(다시 찾아 생긴 명시 인용도 미리 선택된다) */
  unchecked: ReadonlySet<string>;
  setUnchecked: (update: (prev: ReadonlySet<string>) => ReadonlySet<string>) => void;
  /** 확정하러 보낸 묶음 — 있으면 확인 창이 떠 있다 */
  batch: string[] | null;
  setBatch: (ids: string[] | null) => void;
  /** 등록하려는 법령 이름 — 있으면 법령 등록 창이 떠 있다 */
  registerName: string | null;
  setRegisterName: (name: string | null) => void;
  onClose: () => void;
  /** 창을 닫고 그 조문으로 간다 */
  onOpenArticle?: (articleId: string) => void;
};

/** 창이 그릴 것 — 찾기 창, 그 위의 확정 확인 창과 법령 등록 창(없으면 null), 글쇠 처리 */
export type FindModalModel = {
  view: Omit<PolicyLawFindViewProps, 'children'>;
  bulk: BulkConfirmDialogProps | null;
  register: { initialQuery: string; onClose: () => void; onRegistered: () => void } | null;
  onKeyDown: (e: { key: string; isComposing?: boolean }) => void;
};

/**
 * 창의 상태에서 그릴 것과 단추의 동작을 정한다.
 * - '선택한 N건 확정'은 미리 보기만 청한다. 확정 요청은 확인 창에서, 미리 보기를 받았고 확정할 것이 있을 때만 나간다(`canConfirmNow`)
 * - 확정하는 동안에는 찾기 창도 확인 창도 닫지 않고 조문으로 가지도 않는다 — 닫으면 결과(생긴 개정 후보·실패)를 알릴 곳이 없다
 * - 법령 등록이 끝나면 다시 찾는다 — 그 법령의 인용이 추천으로 올라온다
 */
export function findModalModel(input: FindModalInput): FindModalModel {
  const { qc, policyId, t, scan, list, preview, confirm, unchecked, batch, registerName, onOpenArticle } = input;
  const phase = bulkPhase(preview, confirm);
  const locked = batch !== null && bulkBusy(phase);
  // 찾기 결과를 받기 전에는 목록 조회에 남아 있는 것(앞서 이 창을 열었을 때의 목록)을 보이지 않는다 — `findView` 가 찾는 중·실패로 돌려준다
  const view = findView(scan, list.data);
  const rows = view.status === 'ready' ? view.rows : [];
  const rescan = () => void scan.refetch();

  const openBulk = (ids: string[]) => {
    if (!ids.length) return;
    // 앞 묶음의 확정 결과를 지운다 — 남아 있으면 새 확인 창이 곧바로 '끝'으로 뜬다
    confirm.reset();
    input.setBatch(ids);
    preview.mutate(ids);
  };
  const closeBulk = () => {
    if (locked) return;
    // 미리 보기가 건너뛸 것이 있다고 했으면 보이는 목록이 낡았다 — 새로 받는다
    if (staleAfterPreview(preview.data, confirm.data)) void qc.invalidateQueries({ queryKey: suggestedLinksKey(policyId) });
    input.setBatch(null);
  };
  const close = () => {
    if (!locked) input.onClose();
  };
  const bulkError =
    phase === 'previewFailed'
      ? findErrorText(preview.error, t('lawLinkFind.preview.failed'))
      : phase === 'confirmFailed'
        ? findErrorText(confirm.error, t('lawLinkFind.confirmFailed'))
        : null;

  return {
    view: {
      policyTitle: input.policyTitle,
      view,
      error: scan.isError && !scan.isFetching ? findErrorText(scan.error, t('lawLinkFind.scanFailed')) : null,
      rescanning: scan.isFetching && view.status === 'ready',
      listRefreshing: list.isFetching,
      listFailed: list.isError,
      unchecked,
      onToggle: (row) => input.setUnchecked((prev) => toggleUnchecked(prev, row)),
      onSelectAll: () => input.setUnchecked(() => new Set()),
      onClearAll: () => input.setUnchecked(() => uncheckAll(rows)),
      onRescan: rescan,
      onRegister: (name) => input.setRegisterName(name),
      onOpenArticle: onOpenArticle
        ? (articleId) => {
            if (!locked) onOpenArticle(articleId);
          }
        : undefined,
      onBulk: openBulk,
      onClose: close,
      locked,
      overlayOpen: batch !== null || registerName !== null,
    },
    bulk:
      batch === null
        ? null
        : {
            phase,
            preview: preview.data,
            result: confirm.data,
            error: bulkError,
            onRetryPreview: () => preview.mutate(batch),
            onConfirm: () => {
              if (canConfirmNow(phase, preview.data)) confirm.mutate(batch);
            },
            onClose: closeBulk,
          },
    register: registerName === null ? null : { initialQuery: registerName, onClose: () => input.setRegisterName(null), onRegistered: rescan },
    // Esc — 맨 위 창만 닫는다. 법령 등록 창은 스스로 닫고, 확정하는 동안에는 닫지 않는다. 한글을 조합하는 중의 Esc 는 조합 취소다
    onKeyDown: (e) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      const target = escCloses({ register: registerName !== null, bulk: batch !== null, locked });
      if (target === 'bulk') closeBulk();
      else if (target === 'find') close();
    },
  };
}
