import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookmarkPlus, Check, ScrollText, Search, X } from 'lucide-react';
import { useI18n } from '../../i18n/useI18n';
import {
  DOCUMENT_DAYS,
  REGULATORY_MUTATION,
  invalidateRegulatory,
  regulatoryApi,
  regulatoryDocumentsKey,
  type RegulatoryDocumentRow,
  type RegulatorySourceStatus,
} from '../../api/regulatory';
import { collectionGap, formatCount } from '../../lib/regulatoryView';
import { DOCS_TYPES, TRENDS_PAGE_SIZE, TRENDS_SEARCH_MAX, documentsParams, filterDocType, type TrendsFilter } from '../../lib/trendsFilter';
import { writeFailure } from '../../lib/trendsWrite';
import { toast } from '../../stores/toastStore';
import { EmptyState } from '../ui/EmptyState';
import { LoadingBlock } from '../ui/LoadingBlock';
import DocumentSummary from './DocumentSummary';
import FilterChip from './FilterChip';
import Pager from './Pager';

/** 빈 상태의 설명은 좁은 칸에 들어간다 — 낱말 가운데('아스트룸/에')가 아니라 띄어쓰기에서 줄을 바꾼다 */
const EMPTY_CLASS = 'break-keep';

type Props = {
  filter: TrendsFilter;
  onChange: (patch: Partial<TrendsFilter>, opts?: { replace?: boolean }) => void;
  /** 원천별 수집 상태 — 받지 못했으면 undefined(빈 목록의 까닭을 수집 쪽으로 돌리지 않는다) */
  sources: RegulatorySourceStatus[] | undefined;
  /** 요약의 '최근 N일' — 요약에서 고른 조건을 풀어 적을 때 쓴다 */
  briefingDays: number;
};

/**
 * '전체 동향' 탭(T-243, SRS LAW-34) — 수집한 법률안·공포 법령을 종류·기간·제목 검색어로 거르고, 줄마다 검토 목록에 담는다.
 * 요약 칸에서 들어오면 서버의 요약과 같은 조건(preset)이 걸린다 — 그때 서버는 종류·기간을 보지 않으므로 그 단추들은 눌리지
 * 않은 것으로 그리고, 하나를 고르면 preset 이 풀린다. 검색어는 preset 과 함께 걸린다.
 * 담기는 회사의 검토 항목을 만들 뿐이다 — 규정은 바뀌지 않는다
 */
export default function TrendsDocuments({ filter, onChange, sources, briefingDays }: Props) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const params = documentsParams(filter);
  const { data, isPending, isError } = useQuery({ queryKey: regulatoryDocumentsKey(params), queryFn: () => regulatoryApi.documents(params) });
  // 담은 직후 목록을 다시 받기 전에도 '담음'으로 보인다(같은 줄을 한 번 더 누르지 않게) — 검토 항목은 지워지지 않으므로 되돌릴 일이 없다
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set());

  // 주소로 들어온 쪽 번호가 마지막 쪽을 넘으면 마지막 쪽으로 돌아간다
  const lastPage = data ? Math.max(1, Math.ceil(data.total / TRENDS_PAGE_SIZE)) : null;
  useEffect(() => {
    if (lastPage !== null && filter.page > lastPage) onChange({ page: lastPage }, { replace: true });
  }, [lastPage, filter.page, onChange]);

  const add = useMutation({
    mutationKey: REGULATORY_MUTATION.addItem,
    mutationFn: (doc: RegulatoryDocumentRow) => regulatoryApi.addItem(doc.id),
    onSuccess: (res, doc) => {
      setAdded((prev) => new Set(prev).add(doc.id));
      // 다른 담당자가 먼저 담았거나 맞추기가 방금 올렸으면 200 — 그 사실을 알린다
      toast(t(res.created ? 'regulatory.docs.addedToast' : 'regulatory.docs.alreadyToast'), res.created ? 'success' : 'info');
      void invalidateRegulatory(qc);
    },
    onError: (err) => {
      // 문서가 없어졌으면(404) 안내하고 목록을 다시 읽는다. 다른 작업이 검토 항목을 고치는 중(409)이면 오류가 아니라 안내로 알린다
      const failure = writeFailure(err, { gone: t('regulatory.docs.gone'), fallback: t('regulatory.docs.addFailed') });
      toast(failure.message, failure.variant);
      if (failure.reload) void invalidateRegulatory(qc);
    },
  });

  const gap = collectionGap(sources, filterDocType(filter));

  return (
    <div className="space-y-3">
      <div className="card px-4 py-3 space-y-3">
        {filter.preset && (
          <div
            className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded border border-navy-200 bg-navy-50 px-3 py-2 text-xs text-navy-900"
            data-testid="trends-docs-preset"
          >
            <span className="text-gray-600">{t('regulatory.docs.presetLabel')}</span>
            <span className="font-medium">{t(`regulatory.docs.preset.${filter.preset}`, { days: briefingDays })}</span>
            <button
              type="button"
              className="ml-auto inline-flex items-center gap-1 text-navy-700 hover:underline"
              onClick={() => onChange({ preset: null })}
              data-testid="trends-docs-preset-clear"
            >
              <X size={12} aria-hidden />
              {t('regulatory.docs.presetClear')}
            </button>
          </div>
        )}
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <div role="group" aria-labelledby="trends-docs-type-label">
            <div id="trends-docs-type-label" className="text-xs text-gray-600 mb-1">
              {t('regulatory.docs.typeLabel')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {DOCS_TYPES.map((type) => (
                <FilterChip key={type} pressed={!filter.preset && filter.type === type} onClick={() => onChange({ type })} testId={`trends-docs-type-${type}`}>
                  {t(`regulatory.docs.type.${type}`)}
                </FilterChip>
              ))}
            </div>
          </div>
          <div role="group" aria-labelledby="trends-docs-days-label">
            <div id="trends-docs-days-label" className="text-xs text-gray-600 mb-1">
              {t('regulatory.docs.daysLabel')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {DOCUMENT_DAYS.map((days) => (
                <FilterChip key={days} pressed={!filter.preset && filter.days === days} onClick={() => onChange({ days })} testId={`trends-docs-days-${days}`}>
                  {t('regulatory.docs.days', { days })}
                </FilterChip>
              ))}
            </div>
          </div>
          {/* 주소의 검색어가 바뀌면(뒤로 가기 등) 입력 칸도 그 값으로 다시 시작한다 */}
          <SearchBox key={filter.q} value={filter.q} onSearch={(q) => onChange({ q })} />
        </div>
      </div>

      <div className="card overflow-hidden" data-testid="trends-docs">
        {isError ? (
          // 다시 읽기가 실패하면 이전 목록이 남는다 — 옛 목록을 지금 것처럼 보이지 않는다
          <p className="px-4 py-6 text-sm text-red-700" role="alert">
            {t('regulatory.docs.loadFailed')}
          </p>
        ) : isPending ? (
          <LoadingBlock label={t('regulatory.docs.loading')} />
        ) : data.documents.length === 0 ? (
          <DocsEmpty preset={!!filter.preset} gap={gap} />
        ) : (
          <>
            <p className="px-4 py-2 border-b border-gray-100 text-xs text-gray-600 tabular-nums" aria-live="polite" data-testid="trends-docs-count">
              {t('regulatory.docs.count', { count: formatCount(data.total) })}
            </p>
            <ul className="divide-y divide-gray-100">
              {data.documents.map((doc) => {
                const isAdded = !!doc.itemId || added.has(doc.id);
                const adding = add.isPending && add.variables?.id === doc.id;
                return (
                  <li key={doc.id} className="px-4 py-3 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4" data-testid="trends-doc">
                    <DocumentSummary doc={doc} />
                    {isAdded ? (
                      <span
                        className="shrink-0 inline-flex items-center gap-1 text-xs text-gray-600 sm:py-1.5"
                        title={t('regulatory.docs.addedTitle')}
                        data-testid="trends-doc-added"
                      >
                        <Check size={13} aria-hidden />
                        {t('regulatory.docs.added')}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn-secondary shrink-0 self-start text-xs py-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                        disabled={add.isPending}
                        onClick={() => add.mutate(doc)}
                        data-testid="trends-doc-add"
                      >
                        <BookmarkPlus size={13} aria-hidden />
                        {adding ? t('regulatory.docs.adding') : t('regulatory.docs.add')}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {data && !isError && <Pager page={filter.page} total={data.total} pageSize={TRENDS_PAGE_SIZE} onPage={(page) => onChange({ page })} />}
      </div>
    </div>
  );
}

function SearchBox({ value, onSearch }: { value: string; onSearch: (q: string) => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(value);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSearch(draft.trim());
  };
  return (
    <form role="search" className="flex items-end gap-2 min-w-0 flex-1 basis-56" onSubmit={submit} data-testid="trends-docs-search-form">
      <div className="min-w-0 flex-1">
        <label htmlFor="trends-docs-search" className="block text-xs text-gray-600 mb-1">
          {t('regulatory.docs.searchLabel')}
        </label>
        <input
          id="trends-docs-search"
          type="search"
          className="input py-1.5"
          value={draft}
          maxLength={TRENDS_SEARCH_MAX}
          placeholder={t('regulatory.docs.searchPlaceholder')}
          onChange={(e) => setDraft(e.target.value)}
        />
      </div>
      <button type="submit" className="btn-secondary shrink-0 text-xs py-2">
        <Search size={13} aria-hidden />
        {t('regulatory.docs.search')}
      </button>
    </form>
  );
}

/** 빈 목록 — 볼 원천이 모두 수집 전이면 그 사실을 알린다('맞는 문서가 없다'로 읽히지 않게). 일부만 그러면 한 줄을 덧붙인다 */
function DocsEmpty({ preset, gap }: { preset: boolean; gap: ReturnType<typeof collectionGap> }) {
  const { t } = useI18n();
  if (gap === 'notCollected') {
    return <EmptyState className={EMPTY_CLASS} icon={ScrollText} title={t('regulatory.docs.empty.notCollected.title')} description={t('regulatory.docs.empty.notCollected.desc')} />;
  }
  return (
    <EmptyState
      className={EMPTY_CLASS}
      icon={ScrollText}
      title={t('regulatory.docs.empty.title')}
      description={[t(preset ? 'regulatory.docs.empty.presetDesc' : 'regulatory.docs.empty.desc'), gap === 'partial' ? t('regulatory.docs.empty.partial') : '']
        .filter(Boolean)
        .join(' ')}
    />
  );
}
