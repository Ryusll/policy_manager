import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { clsx } from 'clsx';
import { useI18n } from '../../i18n/useI18n';
import { REGULATORY_MUTATION, REGULATORY_STALE_HOURS, invalidateRegulatory, type RegulatorySourceCode } from '../../api/regulatory';
import { REGULATORY_ADMIN_RUNS_KEY, REGULATORY_ADMIN_STATUS_KEY, regulatoryAdminApi, type RegulatoryRun } from '../../api/regulatoryAdmin';
import {
  INGEST_STATE_CLASS,
  RUN_ABANDONED_MS,
  collectingSources,
  ingestSourceState,
  pollsRuns,
  runFailureNotice,
  runResultNotice,
  runsJustFinished,
  type IngestSourceState,
} from '../../lib/regulatoryIngest';
import { formatCount, timeLabel } from '../../lib/regulatoryView';
import { toast } from '../../stores/toastStore';
import RegulatoryRunsTable from './RegulatoryRunsTable';

/** 진행 중인 실행이 있을 때 이력을 다시 읽는 간격 */
const POLL_MS = 15_000;
/** 결과·안내를 읽을 시간 — 기본 알림보다 길게 */
const TOAST_LONG_MS = 8000;

const STATE_HINT: Record<IngestSourceState, string | null> = {
  needsConfig: 'regulatory.admin.needsConfigHint',
  stale: 'regulatory.admin.staleHint',
  never: 'regulatory.admin.neverHint',
  ok: null,
};

/**
 * 통합 관리 — 입법 동향 수집(T-243, SRS LAW-31). 원천별 상태(설정 필요·멈춤), 지금 수집(전체·원천별), 회사별 맞추기 다시 돌리기,
 * 실행 이력. 수집 자료는 모든 회사가 함께 쓰므로 플랫폼 관리자만 돌린다(법령 동기화 패널과 같은 자리).
 *
 * 수집은 몇 분 걸릴 수 있다 — 기다리는 동안 버튼을 모두 잠그고, 요청은 넉넉히 기다린다(api/regulatoryAdmin).
 * 응답을 받지 못한 것(대기 시간 초과·앞단의 502·504)은 실패로 단정하지 않는다: 서버에서는 계속되고 있을 수 있으므로 그렇게
 * 알리고, 이력에 '진행 중'이 보이는 동안 이력을 다시 읽으며 그 원천의 수집 버튼을 잠가 둔다(서버가 어차피 받지 않는다).
 * 겹친 실행(409)은 오류가 아니라 안내다.
 * 수집은 됐는데 끝에 도는 회사별 맞추기가 끝나지 못했으면 그것도 알린다 — '회사별 맞추기 다시 돌리기'가 그때 쓰는 버튼이다.
 * 알림의 문구와 색은 lib/regulatoryIngest 의 runResultNotice·runFailureNotice 가 정한다
 */
export default function RegulatoryIngestPanel() {
  const { t } = useI18n();
  const qc = useQueryClient();

  const failed = (err: unknown, keys: { conflict: string; timeout: string; error: string }) => {
    const notice = runFailureNotice(err, { conflict: t(keys.conflict), timeout: t(keys.timeout), error: t(keys.error) });
    toast(notice.message, notice.variant, TOAST_LONG_MS);
  };

  const run = useMutation({
    mutationKey: REGULATORY_MUTATION.run,
    mutationFn: (source?: RegulatorySourceCode) => regulatoryAdminApi.run(source),
    onSuccess: (result) => {
      const notice = runResultNotice(result, t);
      toast(notice.message, notice.variant, TOAST_LONG_MS);
    },
    onError: (err) => failed(err, { conflict: 'regulatory.admin.runConflict', timeout: 'regulatory.admin.runTimeout', error: 'regulatory.admin.runFailed' }),
    // 성공·실패와 상관없이 상태·이력, 고객 화면의 요약·목록을 다시 읽는다
    onSettled: () => void invalidateRegulatory(qc),
  });

  const match = useMutation({
    mutationKey: REGULATORY_MUTATION.match,
    mutationFn: () => regulatoryAdminApi.match(),
    onSuccess: (r) => toast(t('regulatory.admin.matchDone', { ...r }), r.failed > 0 ? 'error' : 'success', TOAST_LONG_MS),
    onError: (err) => failed(err, { conflict: 'regulatory.admin.matchConflict', timeout: 'regulatory.admin.matchTimeout', error: 'regulatory.admin.matchFailed' }),
    onSettled: () => void invalidateRegulatory(qc),
  });

  const busy = run.isPending || match.isPending;

  const status = useQuery({ queryKey: REGULATORY_ADMIN_STATUS_KEY, queryFn: regulatoryAdminApi.status });
  const runs = useQuery({
    queryKey: REGULATORY_ADMIN_RUNS_KEY,
    queryFn: async () => {
      const fresh = await regulatoryAdminApi.runs(20);
      // 진행 중이던 실행이 끝난 것을 이력에서 알게 되면 원천 상태(마지막 성공·문서 수)도 다시 읽는다
      if (runsJustFinished(qc.getQueryData<RegulatoryRun[]>(REGULATORY_ADMIN_RUNS_KEY), fresh)) void qc.invalidateQueries({ queryKey: REGULATORY_ADMIN_STATUS_KEY });
      return fresh;
    },
    // 내가 돌리는 동안, 그리고 예약 실행이나 다른 관리자의 실행이 진행 중인 동안 이력을 다시 읽는다
    refetchInterval: (query) => (pollsRuns(query.state.data, run.isPending) ? POLL_MS : false),
  });

  // 이력에 '진행 중'으로 보이는 수집이 있는 원천 — 이력을 받지 못했으면 남은 옛 이력으로 잠그지 않는다
  const collecting = collectingSources(runs.isError ? undefined : runs.data, runs.dataUpdatedAt);

  const sourceName = (code: string) => status.data?.find((s) => s.code === code)?.name ?? code;

  return (
    <div className="bg-white border border-gray-300 shadow-sm p-3 space-y-3" data-testid="regulatory-ingest-panel">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
        <div>
          <div className="text-xs font-semibold text-gray-700">{t('regulatory.admin.title')}</div>
          <p className="text-[11px] text-gray-500 mt-0.5">{t('regulatory.admin.desc')}</p>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0">
          <button
            type="button"
            className="btn-primary text-xs py-1.5"
            disabled={busy || collecting.size > 0}
            onClick={() => run.mutate(undefined)}
            data-testid="regulatory-ingest-run-all"
          >
            <RefreshCw size={12} className={clsx(run.isPending && 'animate-spin')} aria-hidden />
            {run.isPending ? t('regulatory.admin.running') : t('regulatory.admin.runAll')}
          </button>
          <button
            type="button"
            className="btn-secondary text-xs py-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={busy}
            title={t('regulatory.admin.matchHint')}
            onClick={() => match.mutate()}
            data-testid="regulatory-ingest-match"
          >
            {match.isPending ? t('regulatory.admin.matching') : t('regulatory.admin.match')}
          </button>
        </div>
      </div>

      {busy ? (
        <p className="text-[11px] text-gray-600" role="status">
          {t('regulatory.admin.runningHint')}
        </p>
      ) : (
        collecting.size > 0 && (
          <p className="text-[11px] text-gray-600" role="status" data-testid="regulatory-ingest-collecting">
            {t('regulatory.admin.collectingHint', { minutes: RUN_ABANDONED_MS / 60_000 })}
          </p>
        )
      )}

      {status.isError ? (
        // 다시 읽기가 실패하면 남은 옛 상태를 지금 것처럼 보이지 않는다 — 멈췄는지 알 수 없다고 알린다
        <p className="text-xs text-red-700" role="alert">
          {t('regulatory.admin.statusLoadFailed')}
        </p>
      ) : !status.data ? (
        <p className="text-xs text-gray-500" role="status">
          {t('regulatory.admin.statusLoading')}
        </p>
      ) : (
        <ul className="divide-y divide-gray-100 border border-gray-200 rounded text-xs" data-testid="regulatory-ingest-sources">
          {status.data.map((s) => {
            const state = ingestSourceState(s);
            const hint = STATE_HINT[state];
            return (
              <li key={s.code} className="px-3 py-2 space-y-1" data-testid={`regulatory-ingest-source-${s.code}`}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium text-gray-800">{s.name}</span>
                  <span className={clsx('px-1.5 py-0.5 rounded border text-[11px]', INGEST_STATE_CLASS[state])} data-testid="regulatory-ingest-state">
                    {t(`regulatory.admin.state.${state}`)}
                  </span>
                  {s.lastSuccessAt && <span className="text-gray-600 tabular-nums">{t('regulatory.admin.lastSuccess', { at: timeLabel(s.lastSuccessAt) })}</span>}
                  <span className="text-gray-600 tabular-nums">{t('regulatory.admin.documents', { count: formatCount(s.documents) })}</span>
                  <button
                    type="button"
                    className="btn-secondary ml-auto text-xs px-2.5 py-1 disabled:opacity-50 disabled:cursor-not-allowed"
                    disabled={busy || collecting.has(s.code)}
                    onClick={() => run.mutate(s.code)}
                    data-testid="regulatory-ingest-run-one"
                  >
                    {run.isPending && run.variables === s.code ? t('regulatory.admin.running') : t('regulatory.admin.runOne')}
                  </button>
                </div>
                {hint && <p className={clsx('text-[11px]', state === 'never' ? 'text-gray-600' : 'text-amber-800')}>{t(hint, { hours: REGULATORY_STALE_HOURS })}</p>}
              </li>
            );
          })}
        </ul>
      )}

      <div className="space-y-1.5">
        <div className="text-xs font-semibold text-gray-700">{t('regulatory.admin.runsTitle')}</div>
        {runs.isError ? (
          <p className="text-xs text-red-700" role="alert">
            {t('regulatory.admin.runsLoadFailed')}
          </p>
        ) : !runs.data ? (
          <p className="text-xs text-gray-500" role="status">
            {t('regulatory.admin.runsLoading')}
          </p>
        ) : runs.data.length === 0 ? (
          <p className="text-xs text-gray-500">{t('regulatory.admin.runsEmpty')}</p>
        ) : (
          <RegulatoryRunsTable runs={runs.data} sourceName={sourceName} />
        )}
      </div>
    </div>
  );
}
