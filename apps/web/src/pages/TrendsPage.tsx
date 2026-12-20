import { useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { useI18n } from '../i18n/useI18n';
import { useTrendsListScroll } from '../hooks/useTrendsListScroll';
import { useKeywordsPanel } from '../hooks/useTrendsLocal';
import { BRIEFING_DAYS, REGULATORY_SUMMARY_KEY, regulatoryApi } from '../api/regulatory';
import { formatCount } from '../lib/regulatoryView';
import { parseTrendsQuery, patchTrendsFilter, trendsQuery, type TrendsFilter, type TrendsTab } from '../lib/trendsFilter';
import { PageHeader } from '../components/ui/PageHeader';
import TrendsBriefing from '../components/trends/TrendsBriefing';
import TrendsDocuments from '../components/trends/TrendsDocuments';
import TrendsKeywords from '../components/trends/TrendsKeywords';
import TrendsReviewItems from '../components/trends/TrendsReviewItems';
import TrendsSources from '../components/trends/TrendsSources';

const TABS: readonly TrendsTab[] = ['items', 'all'];

/**
 * 입법 동향(T-243, SRS LAW-34) — 국회 법률안과 공포 법령을 모아 보이고, 우리 회사 규정과 닿는 것을 검토 항목으로 다룬다.
 * 관리자·편집자만 연다(열람자는 PrivateRoute 가 막는다). 여기서 규정이 바뀌는 일은 없다 — 검토 항목은 알림과 목록이다(ADR-0030).
 *
 * 거르기 조건은 주소 쿼리에 둔다(lib/trendsFilter) — 요약 칸·대시보드·알림에서 조건이 걸린 채로 들어오고 뒤로 가기에도 남는다.
 * 요약 조회 하나가 숫자·원천 상태·검토 항목 수를 준다. 그 조회가 실패하면 수집이 멈췄는지 알 수 없다는 것을 알리고,
 * 아래 목록은 그대로 쓴다(목록은 따로 읽는다)
 */
export default function TrendsPage() {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const filter = useMemo(() => parseTrendsQuery(searchParams), [searchParams]);
  const [keywords, setKeywords] = useKeywordsPanel();
  const tabsRef = useRef<HTMLDivElement>(null);

  const summary = useQuery({ queryKey: REGULATORY_SUMMARY_KEY, queryFn: regulatoryApi.summary });
  // 다시 읽기가 실패하면 남은 옛 요약을 지금 것처럼 쓰지 않는다
  const current = summary.isError ? undefined : summary.data;

  const change = useCallback(
    (patch: Partial<TrendsFilter>, opts?: { replace?: boolean }) => {
      setSearchParams((prev) => new URLSearchParams(trendsQuery(patchTrendsFilter(parseTrendsQuery(prev), patch))), { replace: opts?.replace });
    },
    [setSearchParams],
  );

  // 요약 칸을 누르거나 쪽을 넘기면 탭 자리로 옮긴다 — 목록이 화면 아래에 있어 바뀐 것이 보이지 않는다
  useTrendsListScroll(tabsRef, filter);

  // 빈 상태의 '관심 키워드 더하기' — 구역을 펼치고 입력 칸으로 포커스를 옮긴다
  const openKeywords = useCallback(() => setKeywords((k) => ({ open: true, focus: k.focus + 1 })), [setKeywords]);

  const activeCount = current ? current.items.open + current.items.reviewing : 0;

  return (
    <div className="page-shell" data-testid="trends-page">
      <PageHeader title={t('layout.nav.trends')} description={t('regulatory.subtitle')} />

      <TrendsKeywords open={keywords.open} onToggle={() => setKeywords((k) => ({ ...k, open: !k.open }))} focusKey={keywords.focus} />

      {summary.isError ? (
        <p className="card px-4 py-3 text-sm text-red-700" role="alert" data-testid="trends-summary-error">
          {t('regulatory.summary.loadFailed')}
        </p>
      ) : !current ? (
        <p className="card px-4 py-3 text-sm text-gray-500" role="status">
          {t('regulatory.summary.loading')}
        </p>
      ) : (
        <>
          <TrendsBriefing summary={current} />
          <TrendsSources sources={current.sources} />
        </>
      )}

      <div ref={tabsRef} className="space-y-3 scroll-mt-4">
        <div role="tablist" aria-label={t('regulatory.tabs.label')} className="flex gap-1 border-b border-gray-200">
          {TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              id={`trends-tab-${tab}`}
              aria-selected={filter.tab === tab}
              aria-controls="trends-tabpanel"
              onClick={() => change({ tab })}
              className={clsx(
                '-mb-px px-3.5 py-2 text-sm border-b-2',
                filter.tab === tab ? 'border-navy-700 text-navy-800 font-semibold' : 'border-transparent text-gray-600 hover:text-navy-700',
              )}
            >
              {t(`regulatory.tabs.${tab}`)}
              {tab === 'items' && activeCount > 0 && (
                <span className="ml-1.5 inline-flex items-center rounded-full bg-navy-100 px-1.5 text-[11px] font-medium text-navy-800 tabular-nums">
                  {formatCount(activeCount)}
                </span>
              )}
            </button>
          ))}
        </div>
        <div role="tabpanel" id="trends-tabpanel" aria-labelledby={`trends-tab-${filter.tab}`}>
          {filter.tab === 'items' ? (
            <TrendsReviewItems filter={filter} onChange={change} sources={current?.sources} onAddKeyword={openKeywords} />
          ) : (
            <TrendsDocuments filter={filter} onChange={change} sources={current?.sources} briefingDays={current?.briefing.days ?? BRIEFING_DAYS} />
          )}
        </div>
      </div>
    </div>
  );
}
