import { clsx } from 'clsx';
import type { SuggestedLinkRow } from '../../api/lawLinkFind';
import { isBulkSelectable, relationKey, type SuggestionGroup } from '../../lib/lawLinkFind';
import { useI18n } from '../../i18n/useI18n';
import { LawLinkReasonBadges } from './LawLinkReasonBadges';

type Props = {
  groups: SuggestionGroup[];
  /** 사용자가 선택을 푼 줄 — 명시 인용은 여기에 없으면 선택된 것이다 */
  unchecked: ReadonlySet<string>;
  onToggle: (row: SuggestedLinkRow) => void;
  /** 창을 닫고 그 조문으로 간다 — 명시 인용이 아닌 추천은 조문 패널에서 하나씩 확정한다 */
  onOpenArticle?: (articleId: string) => void;
  /** 찾는 중·확정하는 중에는 고르지 못한다 */
  disabled?: boolean;
  /** 확정하는 중에는 '조문 열기'도 막는다 — 창이 내려가면 확정 결과(생긴 개정 후보·실패 안내)를 볼 곳이 없다. 다시 찾는 중에는 막지 않는다 */
  openDisabled?: boolean;
};

/**
 * 규정 전체 찾기 창의 추천 목록(T-166) — 조문별로 묶는다. 명시 인용은 미리 선택돼 있고, 아닌 줄은 고를 수 없으며 흐리게 보인다
 * (하나씩 확인해 확정 — SRS LAW-26, 자동 확정은 하지 않는다).
 */
export function LawFindSuggestionList({ groups, unchecked, onToggle, onOpenArticle, disabled, openDisabled }: Props) {
  const { t } = useI18n();
  return (
    <ul className="space-y-3" data-testid="law-find-groups">
      {groups.map((group) => (
        <li key={group.articleId} className="border border-gray-200 rounded-md overflow-hidden" data-testid="law-find-group">
          <div className="flex items-center justify-between gap-2 px-3 py-2 bg-gray-50 border-b border-gray-200">
            <h4 className="text-xs font-semibold text-gray-900 min-w-0 break-words">
              {group.articleLabel}
              <span className="font-normal text-gray-500"> · {t('lawLinkFind.list.groupCount', { n: group.rows.length })}</span>
            </h4>
            {onOpenArticle && (
              <button
                type="button"
                className="text-[11px] text-navy-700 hover:underline shrink-0 disabled:opacity-50 disabled:cursor-not-allowed disabled:no-underline"
                title={t('lawLinkFind.list.openArticleTitle')}
                disabled={openDisabled}
                onClick={() => onOpenArticle(group.articleId)}
              >
                {t('lawLinkFind.list.openArticle')}
              </button>
            )}
          </div>
          <ul className="divide-y divide-gray-100">
            {group.rows.map((row) => {
              const selectable = isBulkSelectable(row);
              const checked = selectable && !unchecked.has(row.id);
              return (
                // 고를 수 없는 줄은 흐리게 — 글은 읽을 수 있는 회색까지만 낮춘다(줄 전체를 투명하게 하면 안내 글까지 흐려진다)
                <li key={row.id} className={clsx('flex items-start gap-2.5 px-3 py-2', !selectable && 'bg-gray-50/70')} data-testid="law-find-row" data-explicit={selectable}>
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 shrink-0 accent-navy-700 disabled:cursor-not-allowed disabled:opacity-50"
                    checked={checked}
                    disabled={!selectable || disabled}
                    onChange={() => onToggle(row)}
                    aria-label={t('lawLinkFind.row.select', { law: row.lawName, label: row.lawArticleLabel })}
                    title={selectable ? undefined : t('lawLinkFind.row.oneByOneTitle')}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={clsx('text-xs font-medium break-words', selectable ? 'text-gray-900' : 'text-gray-500')}>
                        {row.lawName} {row.lawArticleLabel}
                      </span>
                      <span className="text-[10px] text-gray-500">{t(relationKey(row.relationType))}</span>
                      <LawLinkReasonBadges detail={row.suggestDetail} />
                      {row.isNew && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded border font-medium shrink-0 bg-sky-50 text-sky-800 border-sky-300" data-testid="law-find-new">
                          {t('lawLinkFind.row.new')}
                        </span>
                      )}
                    </div>
                    <p className={clsx('text-[11px] mt-0.5 break-words', row.evidenceText && selectable ? 'text-gray-700' : 'text-gray-500')}>
                      {row.evidenceText || t('lawLinkFind.row.noEvidence')}
                    </p>
                    {(row.scope ?? '').trim() && <p className="text-[11px] text-gray-500 mt-0.5">{t('lawLinkFind.row.scope', { scope: (row.scope ?? '').trim() })}</p>}
                    {!selectable && (
                      <p className="text-[11px] text-amber-800 mt-0.5" title={t('lawLinkFind.row.oneByOneTitle')}>
                        {t('lawLinkFind.row.oneByOne')}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ul>
  );
}
