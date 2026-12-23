import { useEffect, type ReactNode } from 'react';
import { RefreshCw, SearchX, X } from 'lucide-react';
import { BULK_CONFIRM_MAX, type SuggestedLinkRow } from '../../api/lawLinkFind';
import { bulkBatch, groupSuggestions, listCounts, policyEmptyLine, selectedIds, type FindView } from '../../lib/lawLinkFind';
import { useDialogFocus } from '../../lib/useDialogFocus';
import { useI18n } from '../../i18n/useI18n';
import { EmptyState } from '../ui/EmptyState';
import { LoadingBlock } from '../ui/LoadingBlock';
import { LawFindNotes } from './LawFindNotes';
import { LawFindSuggestionList } from './LawFindSuggestionList';

export type PolicyLawFindViewProps = {
  policyTitle: string;
  view: FindView;
  /** 찾지 못했을 때, 또는 결과를 본 채 다시 찾다 실패했을 때의 글 — 무엇을 하면 되는지까지 */
  error: string | null;
  /** 다시 찾는 중 — 앞 결과는 그대로 보인다 */
  rescanning: boolean;
  /** 확정 뒤 목록을 새로 받는 중 · 새로 받지 못함 */
  listRefreshing: boolean;
  listFailed: boolean;
  unchecked: ReadonlySet<string>;
  onToggle: (row: SuggestedLinkRow) => void;
  onSelectAll: () => void;
  onClearAll: () => void;
  onRescan: () => void;
  onRegister: (name: string) => void;
  onOpenArticle?: (articleId: string) => void;
  /** 고른 줄(한 번에 보낼 수 있는 만큼)을 확정하러 간다 — 확인 창이 미리 보기를 보인다 */
  onBulk: (ids: string[]) => void;
  onClose: () => void;
  /** 확정하는 중 — 닫기·다시 찾기·고르기·조문 열기를 막는다 */
  locked: boolean;
  /** 이 창 위에 뜨는 창(확정 확인·법령 등록) */
  children?: ReactNode;
  /** 위에 창이 떠 있는가 — 그 창이 닫히며 초점이 문서로 떨어지면 이 창으로 되돌린다 */
  overlayOpen?: boolean;
};

/**
 * 규정 전체 법령 인용 찾기 창의 그림(T-166, SRS LAW-26) — 요약 줄, 등록되지 않은 법령·법령 단위 언급, 조문별 추천 목록, 한꺼번에 확정 단추.
 * 조회·확정은 `PolicyLawFindModal` 이 하고 여기서는 받은 상태만 그린다(그리기 시험이 조회 없이 돈다).
 */
export function PolicyLawFindView(p: PolicyLawFindViewProps) {
  const { t } = useI18n();
  // 열리면 창으로 초점을 옮기고, 닫히면 열기 전 자리로 돌려놓는다
  const dialogRef = useDialogFocus<HTMLDivElement>();
  // 위에 떴던 창(법령 등록 창은 초점을 돌려놓지 않는다)이 닫힌 뒤 초점이 문서로 떨어져 있으면 이 창으로 — Tab 이 창 뒤 화면으로 가지 않게
  const overlayOpen = p.overlayOpen === true;
  useEffect(() => {
    if (!overlayOpen && document.activeElement === document.body) dialogRef.current?.focus();
  }, [overlayOpen, dialogRef]);

  const ready = p.view.status === 'ready' ? p.view : null;
  const rows = ready?.rows ?? [];
  const counts = listCounts(rows, p.unchecked);
  const batch = bulkBatch(selectedIds(rows, p.unchecked));
  const busy = p.locked || p.rescanning;

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-2 sm:p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="law-find-title"
        className="bg-white border border-gray-300 shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col outline-none"
        data-testid="law-find-dialog"
      >
        <div className="bg-navy-800 text-white px-4 py-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="law-find-title" className="text-sm font-semibold">
              {t('lawLinkFind.title')}
            </h2>
            <p className="text-[11px] text-navy-200 mt-0.5 break-words">{p.policyTitle}</p>
          </div>
          <button type="button" onClick={p.onClose} disabled={p.locked} aria-label={t('lawLinkFind.close')} className="text-navy-100 hover:text-white disabled:opacity-40 shrink-0">
            <X size={16} aria-hidden />
          </button>
        </div>

        <div className="px-4 py-2.5 border-b border-gray-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center gap-2 sm:justify-between">
          <p className="text-[11px] text-gray-600 leading-relaxed">{t('lawLinkFind.desc')}</p>
          <button
            type="button"
            className="btn-secondary text-xs py-1.5 px-2.5 shrink-0 self-start sm:self-auto disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={busy || p.view.status === 'loading'}
            onClick={p.onRescan}
          >
            <RefreshCw size={13} className={p.rescanning ? 'animate-spin' : undefined} aria-hidden />
            {p.rescanning ? t('lawLinkFind.rescanning') : t('lawLinkFind.rescan')}
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3" aria-busy={p.view.status === 'loading' || p.rescanning}>
          {p.view.status === 'loading' && <LoadingBlock label={t('lawLinkFind.scanning')} />}

          {p.error && (
            <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 leading-relaxed">
              {p.error}
            </p>
          )}

          {ready && (
            <>
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-700" aria-label={t('lawLinkFind.summary.label')} data-testid="law-find-summary">
                <li>{t('lawLinkFind.summary.articles', { n: ready.summary.articles })}</li>
                <li>{t('lawLinkFind.summary.scanned', { n: ready.summary.scanned })}</li>
                <li className="font-semibold text-navy-800">{t('lawLinkFind.summary.created', { n: ready.summary.created })}</li>
                <li>{t('lawLinkFind.summary.mentions', { n: ready.summary.mentions })}</li>
              </ul>
              {ready.summary.truncated && (
                <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded px-3 py-2 leading-relaxed" data-testid="law-find-truncated">
                  {t('lawLinkFind.truncated')}
                </p>
              )}
              <LawFindNotes scope="policy" unregistered={ready.summary.unregistered} mentionCount={ready.summary.mentions} onRegister={p.onRegister} disabled={busy} />

              {rows.length === 0 ? (
                <EmptyState
                  compact
                  icon={SearchX}
                  title={t('lawLinkFind.empty.title')}
                  description={t(policyEmptyLine(ready.summary).key, policyEmptyLine(ready.summary).vars)}
                  className="border border-gray-200 rounded-md"
                />
              ) : (
                <section aria-labelledby="law-find-list-title" className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <h3 id="law-find-list-title" className="text-xs font-semibold text-gray-800">
                      {t('lawLinkFind.list.title', { n: counts.total })}
                      <span className="font-normal text-gray-500"> · {t('lawLinkFind.list.explicit', { n: counts.explicit })}</span>
                    </h3>
                    {counts.explicit > 0 && (
                      <div className="flex items-center gap-3 text-[11px]">
                        <button type="button" className="text-navy-700 hover:underline disabled:opacity-50" disabled={busy || counts.selected === counts.explicit} onClick={p.onSelectAll}>
                          {t('lawLinkFind.list.selectAll')}
                        </button>
                        <button type="button" className="text-navy-700 hover:underline disabled:opacity-50" disabled={busy || counts.selected === 0} onClick={p.onClearAll}>
                          {t('lawLinkFind.list.clearAll')}
                        </button>
                      </div>
                    )}
                  </div>
                  {/* 알림 영역은 늘 그려 두고 글만 바꾼다 — 새로 생기는 영역은 화면 읽기 프로그램이 읽지 않는다 */}
                  <p role="status" aria-live="polite" className="text-[11px] text-gray-500 empty:hidden">
                    {p.listRefreshing ? t('lawLinkFind.list.refreshing') : ''}
                  </p>
                  {p.listFailed && !p.listRefreshing && (
                    <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2">
                      {t('lawLinkFind.list.refreshFailed')}
                    </p>
                  )}
                  <LawFindSuggestionList
                    groups={groupSuggestions(rows)}
                    unchecked={p.unchecked}
                    onToggle={p.onToggle}
                    onOpenArticle={p.onOpenArticle}
                    disabled={busy}
                    openDisabled={p.locked}
                  />
                </section>
              )}
            </>
          )}
        </div>

        <div className="border-t border-gray-200 px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:justify-between">
          <p className="text-[11px] text-gray-500 leading-relaxed" data-testid="law-find-bulk-note">
            {ready && rows.length > 0 && (batch.rest > 0 ? t('lawLinkFind.bulk.limit', { max: BULK_CONFIRM_MAX, rest: batch.rest }) : t('lawLinkFind.bulk.note'))}
          </p>
          <div className="flex gap-2 shrink-0">
            {ready && rows.length > 0 && (
              <button
                type="button"
                className="btn-primary text-xs"
                disabled={batch.ids.length === 0 || busy || p.listRefreshing}
                title={batch.ids.length === 0 ? t('lawLinkFind.bulk.none') : undefined}
                onClick={() => p.onBulk(batch.ids)}
                data-testid="law-find-bulk"
              >
                {t('lawLinkFind.bulk.button', { n: batch.ids.length })}
              </button>
            )}
            <button type="button" className="btn-secondary text-xs disabled:opacity-50 disabled:cursor-not-allowed" disabled={p.locked} onClick={p.onClose}>
              {t('lawLinkFind.close')}
            </button>
          </div>
        </div>
      </div>
      {p.children}
    </div>
  );
}
