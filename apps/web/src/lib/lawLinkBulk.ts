import type { BulkConfirmResult, BulkPreview, SkippedDetail } from '../api/lawLinkFind';
import type { Line } from './lawLinkFind';

/**
 * 한꺼번에 확정의 확인 창이 보일 것 (T-166, SRS LAW-26) — 미리 보기('확정하면 개정 후보 N건이 생깁니다')와 확정 결과.
 *
 * 확정은 개정 후보를 만들 수 있는 동작이라, 누르기 전에 무엇이 생기는지를 숫자로 보이고 0건일 때도 그렇다고 적는다.
 * 문구는 키와 값만 돌려준다(글은 화면이 `t` 로 만든다).
 */

/** 건너뛴 까닭별 줄 — 0건인 까닭은 뺀다. 순서: 명시 인용이 아니거나 본문에서 인용이 사라짐 · 이미 확정·반려 · 찾을 수 없음 */
export function skipParts(detail: SkippedDetail | undefined): Line[] {
  if (!detail) return [];
  const parts: [key: string, n: number][] = [
    ['lawLinkFind.skip.notExplicit', detail.notExplicit],
    ['lawLinkFind.skip.notSuggested', detail.notSuggested],
    ['lawLinkFind.skip.notFound', detail.notFound],
  ];
  return parts.filter(([, n]) => n > 0).map(([key, n]) => ({ key, vars: { n } }));
}

export type PreviewView = {
  /** 확정할 연결 수 — 확정할 것이 없으면 그 안내 */
  confirmable: Line;
  /** '확정하면 개정 후보 N건이 생깁니다' — 0건이면 '지금 생길 개정 후보는 없습니다' */
  candidates: Line;
  /** 후보가 생기면 사람이 승인해야 반영된다는 것, 없으면 언제 생기는지 */
  hint: Line;
  skipped: Line | null;
  skipParts: Line[];
  /** 확정할 연결이 하나도 없으면 확정을 누를 수 없다 */
  canConfirm: boolean;
};

export function previewView(preview: BulkPreview): PreviewView {
  const canConfirm = preview.confirmable > 0;
  return {
    confirmable: canConfirm ? { key: 'lawLinkFind.preview.confirmable', vars: { n: preview.confirmable } } : { key: 'lawLinkFind.preview.nothing' },
    candidates: preview.candidates > 0 ? { key: 'lawLinkFind.preview.candidates', vars: { n: preview.candidates } } : { key: 'lawLinkFind.preview.noCandidates' },
    hint: { key: preview.candidates > 0 ? 'lawLinkFind.preview.candidatesHint' : 'lawLinkFind.preview.noCandidatesHint' },
    skipped: preview.skipped > 0 ? { key: 'lawLinkFind.preview.skipped', vars: { n: preview.skipped } } : null,
    skipParts: skipParts(preview.skippedDetail),
    canConfirm,
  };
}

export type ResultView = {
  /** 확정한 연결 수 — 하나도 확정하지 못했으면 그 안내 */
  confirmed: Line;
  /** 생긴 개정 후보 — 후보 만들기가 실패했고 생긴 것도 없으면 '없습니다'라고 하지 않는다(null, 실패 안내가 대신한다) */
  candidates: Line | null;
  /** 개정 검토로 가는 길을 보인다 */
  toAmendments: boolean;
  /** 연결은 확정했지만 개정 후보를 만들지 못했다 — 무엇을 하면 되는지 알린다 */
  failed: boolean;
  skipped: Line | null;
  skipParts: Line[];
};

export function resultView(result: BulkConfirmResult): ResultView {
  const failed = result.failed === true;
  let candidates: Line | null = null;
  if (result.candidates > 0) candidates = { key: 'lawLinkFind.result.candidates', vars: { n: result.candidates } };
  else if (result.confirmed > 0 && !failed) candidates = { key: 'lawLinkFind.result.noCandidates' };
  return {
    confirmed: result.confirmed > 0 ? { key: 'lawLinkFind.result.confirmed', vars: { n: result.confirmed } } : { key: 'lawLinkFind.result.none' },
    candidates,
    toAmendments: result.candidates > 0,
    failed,
    skipped: result.skipped > 0 ? { key: 'lawLinkFind.result.skipped', vars: { n: result.skipped } } : null,
    skipParts: skipParts(result.skippedDetail),
  };
}

/** 확인 창의 단계 — 미리 보기를 받는 중 · 못 받음 · 확정을 기다림 · 확정하는 중 · 확정 실패 · 끝 */
export type BulkPhase = 'previewing' | 'previewFailed' | 'ready' | 'confirming' | 'confirmFailed' | 'done';

type Call<T> = { data?: T; isPending: boolean; isError: boolean };

/** 미리 보기 요청과 확정 요청의 상태에서 단계를 정한다. 확정이 끝났으면 결과가 먼저다 */
export function bulkPhase(preview: Call<BulkPreview>, confirm: Call<BulkConfirmResult>): BulkPhase {
  if (confirm.data) return 'done';
  if (confirm.isPending) return 'confirming';
  if (preview.data) return confirm.isError ? 'confirmFailed' : 'ready';
  return preview.isError ? 'previewFailed' : 'previewing';
}

/** 확정하는 동안에는 창을 닫지 않는다 — 닫으면 결과(생긴 개정 후보·실패)를 알릴 곳이 없다 */
export const bulkBusy = (phase: BulkPhase): boolean => phase === 'confirming';

/**
 * 확정 요청을 보내도 되는가 — 미리 보기를 받았고(ready, 확정이 실패해 다시 누르는 confirmFailed) 확정할 연결이 있을 때만.
 * 확인 창이 확정 단추를 여는 조건과 같다. 그림이 바뀌어도 미리 보기 없이 확정이 나가지 않게, 보내는 쪽(`findModalModel`)에서도 본다
 */
export const canConfirmNow = (phase: BulkPhase, preview: BulkPreview | undefined): boolean =>
  (phase === 'ready' || phase === 'confirmFailed') && (preview?.confirmable ?? 0) > 0;

/**
 * 확인 창을 닫을 때 확정 전 목록을 새로 받아야 하는가 — 미리 보기가 건너뛸 것이 있다고 했으면 보이는 목록이 낡았다
 * (다른 사람이 먼저 확정·반려했다). 확정까지 했으면 그 뒤처리가 이미 다시 받고 있다
 */
export const staleAfterPreview = (preview: BulkPreview | undefined, result: BulkConfirmResult | undefined): boolean =>
  !result && (preview?.skipped ?? 0) > 0;

/**
 * Esc 가 닫을 창 — 맨 위 창 하나만. 법령 등록 창이 떠 있으면 그 창이 스스로 닫고(none), 확정하는 동안에는 아무것도 닫지 않는다
 */
export function escCloses(open: { register: boolean; bulk: boolean; locked: boolean }): 'none' | 'bulk' | 'find' {
  if (open.register || open.locked) return 'none';
  return open.bulk ? 'bulk' : 'find';
}
