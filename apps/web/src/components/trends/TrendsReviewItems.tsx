import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ClipboardList } from 'lucide-react';
import { useI18n } from '../../i18n/useI18n';
import { regulatoryApi, regulatoryItemsKey, type RegulatorySourceStatus, type ReviewItemList } from '../../api/regulatory';
import { collectionGap, formatCount } from '../../lib/regulatoryView';
import { ITEM_FILTER_STATES, TRENDS_PAGE_SIZE, type ItemsFilterState, type TrendsFilter } from '../../lib/trendsFilter';
import { EmptyState } from '../ui/EmptyState';
import { LoadingBlock } from '../ui/LoadingBlock';
import FilterChip from './FilterChip';
import Pager from './Pager';
import ReviewItemCard from './ReviewItemCard';

type Props = {
  filter: TrendsFilter;
  onChange: (patch: Partial<TrendsFilter>, opts?: { replace?: boolean }) => void;
  /** 원천별 수집 상태 — 받지 못했으면 undefined(빈 상태의 까닭을 수집 쪽으로 돌리지 않는다) */
  sources: RegulatorySourceStatus[] | undefined;
  /** 빈 상태의 '관심 키워드 더하기' — 키워드 구역을 열고 입력 칸으로 간다 */
  onAddKeyword: () => void;
};

/** 빈 상태의 설명은 좁은 칸에 들어간다 — 낱말 가운데('아스트룸/에')가 아니라 띄어쓰기에서 줄을 바꾼다 */
const EMPTY_CLASS = 'break-keep';

const countOf = (counts: ReviewItemList['counts'], state: ItemsFilterState) => (state === 'active' ? counts.open + counts.reviewing : counts[state]);

/**
 * '우리 회사 검토 항목' 탭(T-243, SRS LAW-33·34) — 상태로 거르고(확인 전·검토 중 / 검토 완료 / 해당 없음, 수 표시) 항목마다
 * 상태·메모를 고친다. 서버가 단계가 바뀐 항목을 앞에 세운다. 빈 상태는 다음에 할 일을 알려 준다 — 키워드를 더하거나 법령을
 * 연결하면 올라온다. 수집을 아직 시작하지 않았으면 그 사실을 먼저 알린다(빈 목록을 '소식 없음'으로 보이지 않는다)
 */
export default function TrendsReviewItems({ filter, onChange, sources, onAddKeyword }: Props) {
  const { t } = useI18n();
  const params = { state: filter.state, page: filter.page, limit: TRENDS_PAGE_SIZE };
  // 거르기를 바꾸는 동안 앞 목록의 수(counts)는 남겨 거르기 단추가 깜빡이지 않게 한다 — 목록은 새로 받을 때까지 그리지 않는다
  const { data, isError, isPlaceholderData } = useQuery({
    queryKey: regulatoryItemsKey(params),
    queryFn: () => regulatoryApi.items(params),
    placeholderData: keepPreviousData,
  });

  // 상태를 고쳐 항목이 빠지면 마지막 쪽이 비어 버린다 — 남은 마지막 쪽으로 돌아간다
  const lastPage = data && !isPlaceholderData ? Math.max(1, Math.ceil(data.total / TRENDS_PAGE_SIZE)) : null;
  useEffect(() => {
    if (lastPage !== null && filter.page > lastPage) onChange({ page: lastPage }, { replace: true });
  }, [lastPage, filter.page, onChange]);

  const gap = collectionGap(sources, null);

  return (
    <div className="space-y-3">
      <p className="text-xs text-gray-600 break-keep" data-testid="trends-items-note">
        {t('regulatory.items.note')}
      </p>
      <div role="group" aria-label={t('regulatory.items.filterLabel')} className="flex flex-wrap gap-1.5">
        {ITEM_FILTER_STATES.map((s) => (
          <FilterChip key={s} pressed={filter.state === s} onClick={() => onChange({ state: s })} testId={`trends-items-filter-${s}`}>
            {t(`regulatory.items.filter.${s}`)}
            {data && !isError && <span className="ml-1.5 tabular-nums">{formatCount(countOf(data.counts, s))}</span>}
          </FilterChip>
        ))}
      </div>

      <div className="card overflow-hidden" data-testid="trends-items">
        {isError ? (
          // 다시 읽기가 실패하면 이전 목록이 남는다 — 옛 항목을 지금 것처럼 보이지 않는다
          <p className="px-4 py-6 text-sm text-red-700" role="alert">
            {t('regulatory.items.loadFailed')}
          </p>
        ) : !data || isPlaceholderData ? (
          <LoadingBlock label={t('regulatory.items.loading')} />
        ) : data.items.length === 0 ? (
          <ItemsEmpty state={filter.state} gap={gap} onAddKeyword={onAddKeyword} onShowAll={() => onChange({ tab: 'all' })} />
        ) : (
          <ul className="divide-y divide-gray-100">
            {data.items.map((item) => (
              <ReviewItemCard key={item.id} item={item} />
            ))}
          </ul>
        )}
        {data && !isError && !isPlaceholderData && <Pager page={filter.page} total={data.total} pageSize={TRENDS_PAGE_SIZE} onPage={(page) => onChange({ page })} />}
      </div>
    </div>
  );
}

function ItemsEmpty({
  state,
  gap,
  onAddKeyword,
  onShowAll,
}: {
  state: ItemsFilterState;
  gap: ReturnType<typeof collectionGap>;
  onAddKeyword: () => void;
  onShowAll: () => void;
}) {
  const { t } = useI18n();
  if (state === 'active' && gap === 'notCollected') {
    return (
      <EmptyState
        className={EMPTY_CLASS}
        icon={ClipboardList}
        title={t('regulatory.items.empty.notCollected.title')}
        description={t('regulatory.items.empty.notCollected.desc')}
      />
    );
  }
  return (
    <EmptyState
      className={EMPTY_CLASS}
      icon={ClipboardList}
      title={t(`regulatory.items.empty.${state}.title`)}
      description={[t(`regulatory.items.empty.${state}.desc`), state === 'active' && gap === 'partial' ? t('regulatory.items.empty.partial') : '']
        .filter(Boolean)
        .join(' ')}
      action={
        state === 'active' ? (
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button type="button" className="btn-primary text-sm" onClick={onAddKeyword} data-testid="trends-items-add-keyword">
              {t('regulatory.items.empty.addKeyword')}
            </button>
            <Link to="/laws" className="btn-secondary text-sm">
              {t('regulatory.items.empty.toLaws')}
            </Link>
            <button type="button" className="btn-secondary text-sm" onClick={onShowAll} data-testid="trends-items-to-all">
              {t('regulatory.items.empty.toAll')}
            </button>
          </div>
        ) : undefined
      }
    />
  );
}
