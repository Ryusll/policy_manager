import { useI18n } from '../../i18n/useI18n';

/**
 * 목록 쪽 넘기기 — 한 쪽에 다 들어가면 그리지 않는다. 주소로 들어온 쪽 번호가 마지막 쪽을 넘었을 때도 돌아갈 수 있게
 * 첫 쪽이 아니면 그린다
 */
export default function Pager({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (page: number) => void }) {
  const { t } = useI18n();
  const last = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize && page <= 1) return null;
  return (
    <div className="px-4 py-2.5 border-t border-gray-200 bg-gray-50 flex items-center gap-2" data-testid="trends-pager">
      <span className="text-xs text-gray-600 tabular-nums">{t('regulatory.page.of', { page, last })}</span>
      <div className="ml-auto flex gap-2">
        <button
          type="button"
          className="btn-secondary text-xs disabled:opacity-50 disabled:cursor-not-allowed"
          disabled={page <= 1}
          onClick={() => onPage(Math.max(1, Math.min(page - 1, last)))}
          data-testid="trends-pager-prev"
        >
          {t('regulatory.page.prev')}
        </button>
        <button
          type="button"
          className="btn-secondary text-xs disabled:opacity-50 disabled:cursor-not-allowed"
          disabled={page >= last}
          onClick={() => onPage(page + 1)}
          data-testid="trends-pager-next"
        >
          {t('regulatory.page.next')}
        </button>
      </div>
    </div>
  );
}
