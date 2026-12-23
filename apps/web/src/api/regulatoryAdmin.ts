import client from './client';
import type { RegulatorySourceCode, RegulatorySourceStatus } from './regulatory';

/**
 * 입법 동향 수집 — 통합 관리자용(T-243, SRS LAW-31). 수집 자료는 모든 회사가 함께 쓰는 데이터라 플랫폼 관리자만 돌린다
 * (법령 동기화 `lawSyncApi` 와 같은 자리). 예약 실행은 서버 작업이 한다.
 */
export type RegulatoryRunStatus = 'running' | 'succeeded' | 'failed' | 'not_configured';

export type RegulatoryRun = {
  id: string;
  source: RegulatorySourceCode;
  trigger: 'schedule' | 'manual';
  /** not_configured — 인증값이 없어 수집하지 않았다(실패와 가른다) */
  status: RegulatoryRunStatus;
  startedAt: string;
  finishedAt: string | null;
  fetchedCount: number;
  newCount: number;
  changedCount: number;
  eventCount: number;
  error: string | null;
};

/** 회사별 맞추기 한 번의 결과 */
export type RegulatoryMatchResult = { events: number; tenants: number; items: number; notified: number; failed: number };

/** 수집 한 번의 결과 — 원천마다 실행 한 행, 끝에 회사별 맞추기 */
export type RegulatoryRunResult = { runs: RegulatoryRun[]; match: RegulatoryMatchResult | null };

/** 'regulatory' 로 시작한다 — 수집·맞추기 뒤 고객 화면의 요약·목록과 함께 다시 읽힌다 */
export const REGULATORY_ADMIN_STATUS_KEY = ['regulatory', 'admin', 'status'] as const;
export const REGULATORY_ADMIN_RUNS_KEY = ['regulatory', 'admin', 'runs'] as const;

/**
 * 지금 수집을 기다리는 시간 — 현재 대수의 법률안을 모두 받아 비교하므로 몇 분 걸릴 수 있다. 끝없이 기다리면 연결이 죽었을 때
 * 버튼이 잠긴 채 남으므로 넉넉한 상한을 둔다. 넘기면 실패가 아니라 '서버에서 계속되고 있을 수 있다'고 알린다
 */
export const REGULATORY_RUN_TIMEOUT_MS = 10 * 60_000;

export const regulatoryAdminApi = {
  status: () => client.get<{ sources: RegulatorySourceStatus[] }>('/platform-admin/regulatory/status').then((r) => r.data.sources),
  runs: (limit = 20) => client.get<{ runs: RegulatoryRun[] }>('/platform-admin/regulatory/runs', { params: { limit } }).then((r) => r.data.runs),
  /** 지금 수집 — `source` 를 주면 그 원천만. 겹친 실행은 409 */
  run: (source?: RegulatorySourceCode) =>
    client
      .post<RegulatoryRunResult>('/platform-admin/regulatory/run', source ? { source } : {}, { timeout: REGULATORY_RUN_TIMEOUT_MS })
      .then((r) => r.data),
  /** 회사별 맞추기 다시 돌리기 — 아직 맞추지 않은 변경 기록을 본다 */
  match: () =>
    client.post<RegulatoryMatchResult>('/platform-admin/regulatory/match', {}, { timeout: REGULATORY_RUN_TIMEOUT_MS }).then((r) => r.data),
};
