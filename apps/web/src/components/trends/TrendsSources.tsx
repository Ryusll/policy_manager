import { useI18n } from '../../i18n/useI18n';
import { REGULATORY_STALE_HOURS, SOURCE_DOC_TYPE, type RegulatorySourceStatus } from '../../api/regulatory';
import { formatCount, sourceNotice, timeLabel } from '../../lib/regulatoryView';

/**
 * 원천별 수집 상태 줄(T-243, SRS LAW-32·34) — 원천 이름, 마지막 수집 시각, 문서 수, 출처 문구(공공누리 제1유형이라 화면에 적는다).
 * 수집 전·36시간 넘게 멈춤은 여기서 알린다 — 빈 목록이 '소식 없음'으로 읽히지 않게. 고객 화면이라 '아스트룸에 문의'로 안내하고
 * 서버 설정 같은 운영 사정은 싣지 않는다(그것은 통합 관리의 수집 패널에 있다)
 */
export default function TrendsSources({ sources }: { sources: RegulatorySourceStatus[] }) {
  const { t } = useI18n();
  return (
    <section className="card px-4 py-3" aria-labelledby="trends-sources-title" data-testid="trends-sources">
      <h2 id="trends-sources-title" className="text-sm font-semibold text-gray-800">
        {t('regulatory.sources.title')}
      </h2>
      <ul className="mt-2 divide-y divide-gray-100">
        {sources.map((s) => {
          const notice = sourceNotice(s);
          const kind = SOURCE_DOC_TYPE[s.code] as string | undefined;
          return (
            <li key={s.code} className="py-2.5 first:pt-0 last:pb-0 space-y-1" data-testid={`trends-source-${s.code}`}>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="text-sm font-medium text-gray-900">{s.name}</span>
                {kind && <span className="text-xs text-gray-600">{t(`regulatory.sources.kind.${kind}`)}</span>}
                {s.lastSuccessAt && (
                  <span className="text-xs text-gray-600 tabular-nums">{t('regulatory.sources.lastSuccess', { at: timeLabel(s.lastSuccessAt) })}</span>
                )}
                {(s.lastSuccessAt || s.documents > 0) && (
                  <span className="text-xs text-gray-600 tabular-nums">{t('regulatory.sources.documents', { count: formatCount(s.documents) })}</span>
                )}
              </div>
              {notice && (
                <p
                  role="status"
                  className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5 break-keep"
                  data-testid={`trends-source-notice-${notice}`}
                >
                  {t(`regulatory.sources.${notice}`, { hours: REGULATORY_STALE_HOURS })}
                </p>
              )}
              <p className="text-[11px] text-gray-500">{s.attribution}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
