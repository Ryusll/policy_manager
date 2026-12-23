/**
 * 통합 관리의 입법 동향 수집 패널(T-243, SRS LAW-31)이 쓰는 판정 — 원천 상태, 실행 결과와 실패의 알림, 오류 문구 줄이기.
 */
import type { RegulatorySourceStatus } from '../api/regulatory';
import type { RegulatoryRunResult, RegulatoryRunStatus } from '../api/regulatoryAdmin';
import { serverMessage } from './apiError';
import type { Translate } from './regulatoryView';

/** 통합 관리자에게 보이는 원천 상태 — 설정 필요(인증키가 서버에 없다) / 멈춤 / 성공 기록 없음 / 정상 */
export type IngestSourceState = 'needsConfig' | 'stale' | 'never' | 'ok';

/** 인증키가 없으면 멈춤보다 그 사실을 먼저 알린다(멈춘 까닭이 그것이다) */
export function ingestSourceState(s: Pick<RegulatorySourceStatus, 'configured' | 'lastSuccessAt' | 'stale'>): IngestSourceState {
  if (!s.configured) return 'needsConfig';
  if (s.stale) return 'stale';
  return s.lastSuccessAt ? 'ok' : 'never';
}

/** 원천 상태 배지의 색 — 설정 필요 amber, 멈춤 red, 성공 기록 없음 gray, 정상 green(실행 이력의 상태 색과 같은 뜻) */
export const INGEST_STATE_CLASS: Record<IngestSourceState, string> = {
  needsConfig: 'bg-amber-50 text-amber-800 border-amber-200',
  stale: 'bg-red-50 text-red-700 border-red-200',
  never: 'bg-gray-50 text-gray-700 border-gray-200',
  ok: 'bg-green-50 text-green-800 border-green-200',
};

const RUN_STATUS_CLASS: Record<RegulatoryRunStatus, string> = {
  succeeded: 'bg-green-50 text-green-800 border-green-200',
  failed: 'bg-red-50 text-red-700 border-red-200',
  not_configured: 'bg-amber-50 text-amber-800 border-amber-200',
  running: 'bg-gray-50 text-gray-700 border-gray-200',
};

const isRunStatus = (v: string): v is RegulatoryRunStatus => Object.prototype.hasOwnProperty.call(RUN_STATUS_CLASS, v);

/** 실행 상태 배지 — 모르는 값은 색 없이 그 값을 그대로 보인다(성공처럼 칠하지 않는다) */
export function runStatusBadge(status: string): { labelKey: string | null; className: string } {
  return isRunStatus(status)
    ? { labelKey: `regulatory.admin.status.${status}`, className: RUN_STATUS_CLASS[status] }
    : { labelKey: null, className: RUN_STATUS_CLASS.running };
}

type RunStatusRow = { status: string };
const anyRunning = (runs: readonly RunStatusRow[] | undefined) => !!runs?.some((r) => r.status === 'running');

/** 이력에 '진행 중'이 있는 동안, 그리고 내가 돌린 수집을 기다리는 동안 이력을 다시 읽는다 */
export const pollsRuns = (runs: readonly RunStatusRow[] | undefined, waiting: boolean) => waiting || anyRunning(runs);

/** 진행 중이던 실행이 방금 끝났는가 — 앞서 읽은 이력에는 '진행 중'이 있었고 새로 읽은 이력에는 없다 */
export const runsJustFinished = (before: readonly RunStatusRow[] | undefined, now: readonly RunStatusRow[]) => anyRunning(before) && !anyRunning(now);

/**
 * 서버가 끝나지 못한 실행으로 보고 닫는 시간 — 이보다 오래 '진행 중'으로 남은 실행은 그 원천의 다음 수집을 막지 않는다
 * (다음 수집이 그 행을 닫고 새로 시작한다). 서버 값과 같아야 한다
 */
export const RUN_ABANDONED_MS = 30 * 60_000;

/**
 * 지금 수집 중인 원천 — 이력을 읽은 때(`readAt`)에 '진행 중'이고 시작한 지 30분이 안 된 실행이 있는 원천.
 * 응답을 받지 못한 내 요청, 예약 실행, 다른 관리자의 실행이 여기에 든다. 서버는 그 원천의 수집을 다시 받지 않는다(409) —
 * 다른 원천의 수집은 받는다
 */
export function collectingSources(runs: readonly (RunStatusRow & { source: string; startedAt: string })[] | undefined, readAt: number): ReadonlySet<string> {
  return new Set((runs ?? []).filter((r) => r.status === 'running' && readAt - Date.parse(r.startedAt) < RUN_ABANDONED_MS).map((r) => r.source));
}

type RunResult = Pick<RegulatoryRunResult, 'runs' | 'match'>;
type NoticeVariant = 'success' | 'error' | 'info';

/**
 * 지금 수집 한 번의 결과 — 실패가 하나라도 있으면 오류로, 성공이 없으면(모두 설정 필요) 안내로 알린다.
 * 수집 끝에 도는 회사별 맞추기가 끝나지 못했거나(`match` 가 null — 서버는 그 실패를 기록만 하고 수집 결과를 돌려준다)
 * 실패한 회사가 있어도 오류다: 검토 항목·알림이 덜 만들어졌고 '회사별 맞추기 다시 돌리기'로 이어서 해야 한다
 */
export function runOutcome(result: RunResult): { ok: number; failed: number; skipped: number; variant: NoticeVariant } {
  const count = (status: RegulatoryRunStatus) => result.runs.filter((r) => r.status === status).length;
  const ok = count('succeeded');
  const failed = count('failed');
  const matchTrouble = !result.match || result.match.failed > 0;
  return { ok, failed, skipped: count('not_configured'), variant: failed > 0 || matchTrouble ? 'error' : ok > 0 ? 'success' : 'info' };
}

/**
 * 지금 수집의 결과 알림 — 수집 한 줄과 회사별 맞추기 한 줄을 줄을 바꿔 잇는다(알림 창이 줄 바꿈을 살린다). 맞추기 결과가
 * 없으면 끝내지 못했다고 적고 다시 돌리게 한다
 */
export function runResultNotice(result: RunResult, t: Translate): { message: string; variant: NoticeVariant } {
  const o = runOutcome(result);
  const m = result.match;
  const lines = [
    t('regulatory.admin.runDone', { ok: o.ok, failed: o.failed, skipped: o.skipped }),
    m ? t('regulatory.admin.runDoneMatch', { events: m.events, items: m.items, notified: m.notified, failed: m.failed }) : t('regulatory.admin.runMatchFailed'),
  ];
  return { message: lines.join('\n'), variant: o.variant };
}

/** 응답 없이 끝난 요청에 axios 가 붙이는 코드 — 대기 시간 초과와 연결 끊김 */
const NO_RESPONSE_CODES = ['ECONNABORTED', 'ETIMEDOUT', 'ERR_NETWORK'];

/**
 * 수집·맞추기 요청이 실패한 갈래 — conflict: 이미 진행 중(409), timeout: 응답을 받지 못했다(대기 시간 초과·연결 끊김·앞단의
 * 502·504 — 서버에서는 계속되고 있을 수 있어 실패라고 단정하지 않는다), error: 그 밖(서버가 오류로 답했거나 요청을 보내지도 못했다)
 */
export function runFailure(err: unknown): 'conflict' | 'timeout' | 'error' {
  const e = err as { code?: unknown; response?: { status?: unknown } } | null;
  const status = e?.response?.status;
  if (status === 409) return 'conflict';
  if (status === 502 || status === 504) return 'timeout';
  if (!e?.response && typeof e?.code === 'string' && NO_RESPONSE_CODES.includes(e.code)) return 'timeout';
  return 'error';
}

/**
 * 수집·맞추기 요청이 실패했을 때의 알림. 겹친 실행은 서버가 적어 준 까닭(수집이 진행 중, 다른 작업이 검토 항목을 고치는 중)을
 * 안내로 보이고, 응답을 받지 못한 것은 앞단이 준 본문을 쓰지 않고 정해 둔 안내로, 그 밖은 서버 문구를 오류로 보인다.
 * 서버가 사람에게 준 문구가 없으면(서버 기본 문구 포함) 정해 둔 문구를 쓴다
 */
export function runFailureNotice(err: unknown, fallback: { conflict: string; timeout: string; error: string }): { message: string; variant: 'error' | 'info' } {
  const kind = runFailure(err);
  if (kind === 'timeout') return { message: fallback.timeout, variant: 'info' };
  return { message: serverMessage(err) ?? fallback[kind], variant: kind === 'conflict' ? 'info' : 'error' };
}

/** 표에 보이는 오류 문구의 길이 */
export const RUN_ERROR_MAX = 140;
/** 마우스를 올렸을 때 보이는 오류 문구의 길이 — 표보다 길게, 그래도 끝없이 싣지는 않는다 */
export const RUN_ERROR_TITLE_MAX = 600;

/**
 * 실행 이력의 오류 문구 — 한 줄로 줄여 보인다. 주소에 실린 인증값(`OC=`·`KEY=` 같은 쿼리 값)이 섞여 왔더라도 화면에 드러나지
 * 않게 가린다. 서버가 싣지 않는 것이 먼저이고, 여기는 한 번 더 막는 자리다
 */
export function shortError(text: string | null | undefined, max = RUN_ERROR_MAX): string | null {
  const oneLine = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!oneLine) return null;
  const masked = oneLine.replace(/\b(OC|[A-Za-z_]*(?:key|token))=[^&\s"']+/gi, '$1=***');
  return masked.length > max ? `${masked.slice(0, max - 1)}…` : masked;
}
