import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { useI18n } from '../../i18n/useI18n';
import { REGULATORY_SUMMARY_KEY, regulatoryApi } from '../../api/regulatory';
import { briefingCells, collectionGap, formatCount } from '../../lib/regulatoryView';

/**
 * 대시보드의 입법 동향 입구(T-243, SRS LAW-34) — 확인 전 검토 항목 수와 최근 7일 숫자, `/trends` 로 가는 링크.
 * 관리자·편집자에게만 그린다(부르는 쪽 `DashboardPage` 가 가른다 — 열람자는 이 조회가 403 이다).
 *
 * 요약 조회가 실패하면 구역을 통째로 숨긴다 — 입구일 뿐이라 대시보드의 다른 부분에 오류를 싣지 않는다. 다시 읽기가 실패해
 * 옛 값이 남았을 때도 숨긴다(옛 숫자를 지금 것처럼 보이지 않는다). 수집을 아직 시작하지 않았으면 '항목 없음' 대신 그 사실을
 * 알린다(빈 목록을 '소식 없음'으로 보이지 않는다). 문구 키는 모두 `dashboard.` 로 시작한다(tests/dashboardWording.test.ts)
 */
export default function TrendsEntry() {
  const { t } = useI18n();
  const { data, isError } = useQuery({ queryKey: REGULATORY_SUMMARY_KEY, queryFn: regulatoryApi.summary });
  if (isError) return null;

  const gap = data ? collectionGap(data.sources, null) : null;

  return (
    <section className="section-card" aria-labelledby="dashboard-trends-title" data-testid="dashboard-trends">
      <div className="section-card__head">
        <h2 id="dashboard-trends-title">{t('dashboard.trends.title')}</h2>
        <Link to="/trends" className="text-xs text-navy-200 hover:text-white inline-flex items-center gap-1">
          {t('dashboard.trends.link')} <ArrowRight size={12} aria-hidden />
        </Link>
      </div>
      <div className="px-4 py-3 space-y-1.5">
        {!data ? (
          <p className="text-sm text-gray-500" role="status">
            {t('dashboard.trends.loading')}
          </p>
        ) : gap === 'notCollected' ? (
          <p className="text-sm text-gray-700" data-testid="dashboard-trends-notstarted">
            {t('dashboard.trends.notStarted')}
          </p>
        ) : (
          <>
            <p className="text-sm text-gray-800" data-testid="dashboard-trends-items">
              {data.items.open > 0 ? (
                <Link to="/trends" className="font-semibold text-navy-800 hover:underline">
                  {t('dashboard.trends.open', { n: formatCount(data.items.open) })}
                </Link>
              ) : (
                t('dashboard.trends.openNone')
              )}
              {data.items.reviewing > 0 && ` · ${t('dashboard.trends.reviewing', { n: formatCount(data.items.reviewing) })}`}
            </p>
            <p className="text-xs text-gray-600 flex flex-wrap items-center gap-x-2 gap-y-0.5" data-testid="dashboard-trends-briefing">
              <span className="text-gray-500">{t('dashboard.trends.briefing', { days: data.briefing.days })}</span>
              {briefingCells(data).map((c) => (
                <Link key={c.preset} to={c.to} className="text-navy-700 hover:underline tabular-nums">
                  {t(`dashboard.trends.${c.preset}`, { n: c.value === null ? t('dashboard.trends.notCollected') : formatCount(c.value) })}
                </Link>
              ))}
            </p>
            {gap === 'partial' && <p className="text-xs text-amber-800">{t('dashboard.trends.gap')}</p>}
          </>
        )}
      </div>
    </section>
  );
}
