import { clsx } from 'clsx';
import { useI18n } from '../../i18n/useI18n';
import type { RegulatoryRun } from '../../api/regulatoryAdmin';
import { RUN_ERROR_TITLE_MAX, runStatusBadge, shortError } from '../../lib/regulatoryIngest';
import { formatCount, timeLabel } from '../../lib/regulatoryView';

const NUM = 'px-2 py-1.5 text-right tabular-nums whitespace-nowrap';
const HEAD = 'px-2 py-1.5 font-medium text-gray-600 whitespace-nowrap';

/**
 * 입법 동향 수집의 실행 이력 표(T-243) — 시각, 원천, 구분, 상태, 받은 수·새 문서·바뀐 문서·변경 기록, 오류.
 * 오류 문구는 한 줄로 줄이고 주소에 실린 인증값을 가려 보인다(lib/regulatoryIngest 의 shortError). 좁은 화면에서는 표만 가로로 민다
 */
export default function RegulatoryRunsTable({ runs, sourceName }: { runs: RegulatoryRun[]; sourceName: (code: string) => string }) {
  const { t } = useI18n();
  return (
    <div className="overflow-x-auto border border-gray-200 rounded">
      <table className="w-full min-w-[44rem] text-xs" data-testid="regulatory-ingest-runs">
        <thead className="bg-gray-50 text-left">
          <tr>
            <th scope="col" className={HEAD}>
              {t('regulatory.admin.col.startedAt')}
            </th>
            <th scope="col" className={HEAD}>
              {t('regulatory.admin.col.source')}
            </th>
            <th scope="col" className={HEAD}>
              {t('regulatory.admin.col.trigger')}
            </th>
            <th scope="col" className={HEAD}>
              {t('regulatory.admin.col.status')}
            </th>
            {(['fetched', 'new', 'changed', 'events'] as const).map((col) => (
              <th key={col} scope="col" className={clsx(HEAD, 'text-right')}>
                {t(`regulatory.admin.col.${col}`)}
              </th>
            ))}
            <th scope="col" className={HEAD}>
              {t('regulatory.admin.col.error')}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {runs.map((run) => {
            const badge = runStatusBadge(run.status);
            const error = shortError(run.error);
            return (
              <tr key={run.id} data-testid="regulatory-ingest-run">
                <td className="px-2 py-1.5 tabular-nums text-gray-600 whitespace-nowrap">{timeLabel(run.startedAt)}</td>
                <td className="px-2 py-1.5 text-gray-800 whitespace-nowrap">{sourceName(run.source)}</td>
                <td className="px-2 py-1.5 text-gray-600 whitespace-nowrap">
                  {run.trigger === 'schedule' || run.trigger === 'manual' ? t(`regulatory.admin.trigger.${run.trigger}`) : run.trigger}
                </td>
                <td className="px-2 py-1.5 whitespace-nowrap">
                  <span className={clsx('px-1.5 py-0.5 rounded border text-[11px]', badge.className)}>{badge.labelKey ? t(badge.labelKey) : run.status}</span>
                </td>
                <td className={NUM}>{formatCount(run.fetchedCount)}</td>
                <td className={NUM}>{formatCount(run.newCount)}</td>
                <td className={NUM}>{formatCount(run.changedCount)}</td>
                <td className={NUM}>{formatCount(run.eventCount)}</td>
                <td className="px-2 py-1.5 text-red-700 break-words min-w-[12rem]" title={shortError(run.error, RUN_ERROR_TITLE_MAX) ?? undefined}>
                  {error}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
