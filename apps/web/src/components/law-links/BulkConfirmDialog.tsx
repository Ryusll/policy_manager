import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import type { BulkConfirmResult, BulkPreview } from '../../api/lawLinkFind';
import { bulkBusy, previewView, resultView, type BulkPhase } from '../../lib/lawLinkBulk';
import type { Line } from '../../lib/lawLinkFind';
import { useDialogFocus } from '../../lib/useDialogFocus';
import { useI18n } from '../../i18n/useI18n';

export type BulkConfirmDialogProps = {
  phase: BulkPhase;
  /** 미리 보기 응답 — 받은 뒤(ready·confirming·confirmFailed) */
  preview?: BulkPreview;
  /** 확정 응답 — 끝난 뒤(done) */
  result?: BulkConfirmResult;
  /** 미리 보기·확정 실패 문구 — 무엇을 하면 되는지까지 적은 글을 부르는 쪽이 넘긴다 */
  error?: string | null;
  onRetryPreview: () => void;
  onConfirm: () => void;
  onClose: () => void;
};

/**
 * 한꺼번에 확정 확인 창(T-166, SRS LAW-26) — 확정하기 전에 '확정하면 개정 후보 N건이 생깁니다'(0건이면 '지금 생길 개정 후보는 없습니다')와
 * 건너뛰는 건수를 보이고, 확정한 뒤에는 결과(확정·생긴 개정 후보·실패 안내)를 보인다.
 *
 * 확정하는 동안에는 닫지 않는다 — 닫으면 결과를 알릴 곳이 없다. 미리 보기는 아무것도 바꾸지 않으므로 받는 중에도 취소할 수 있다.
 */
export function BulkConfirmDialog({ phase, preview, result, error, onRetryPreview, onConfirm, onClose }: BulkConfirmDialogProps) {
  const { t } = useI18n();
  // 초점을 이 창으로 — 뒤에 있는 '선택한 N건 확정' 단추에 남아 있으면 Enter 가 그 단추를 다시 누른다
  const dialogRef = useDialogFocus<HTMLDivElement>();
  const line = (l: Line) => t(l.key, l.vars);
  const busy = bulkBusy(phase);
  const done = phase === 'done' && result ? resultView(result) : null;
  const ready = !done && preview && phase !== 'previewing' && phase !== 'previewFailed' ? previewView(preview) : null;
  const titleKey = done ? 'lawLinkFind.result.title' : 'lawLinkFind.preview.title';

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="law-find-bulk-title"
        className="bg-white border border-gray-300 shadow-xl w-full max-w-md outline-none"
        data-phase={phase}
      >
        <h3 id="law-find-bulk-title" className="bg-navy-800 text-white px-5 py-3 font-medium text-sm">
          {t(titleKey)}
        </h3>
        <div className="p-5 space-y-3">
          {phase === 'previewing' && (
            <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm text-gray-600">
              <Loader2 size={16} className="animate-spin text-navy-700" aria-hidden />
              {t('lawLinkFind.preview.loading')}
            </p>
          )}

          {ready && (
            <div className="space-y-2" data-testid="law-find-preview">
              <p className="text-sm text-gray-800">{line(ready.confirmable)}</p>
              {ready.canConfirm && (
                <div className="rounded border border-navy-200 bg-navy-50 px-3 py-2">
                  <p className="text-sm font-semibold text-navy-900" data-testid="law-find-preview-candidates">
                    {line(ready.candidates)}
                  </p>
                  <p className="text-[11px] text-gray-600 mt-0.5 leading-relaxed">{line(ready.hint)}</p>
                </div>
              )}
              <SkippedLines skipped={ready.skipped} parts={ready.skipParts} line={line} />
            </div>
          )}

          {done && (
            <div className="space-y-2" role="status" aria-live="polite" data-testid="law-find-result">
              <p className="text-sm font-semibold text-gray-900">{line(done.confirmed)}</p>
              {done.candidates && (
                <p className="text-sm text-gray-800">
                  {line(done.candidates)}{' '}
                  {done.toAmendments && (
                    <Link to="/amendments" className="text-navy-700 underline whitespace-nowrap">
                      {t('lawLinkFind.result.toAmendments')}
                    </Link>
                  )}
                </p>
              )}
              {done.failed && (
                <p role="alert" className="text-xs text-red-800 bg-red-50 border border-red-200 rounded px-3 py-2 leading-relaxed">
                  {t('lawLinkFind.result.failed')}
                </p>
              )}
              <SkippedLines skipped={done.skipped} parts={done.skipParts} line={line} />
            </div>
          )}

          {error && !done && (
            <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 leading-relaxed">
              {error}
            </p>
          )}
          {/* 미리 보기가 계속 실패해도 막히지 않게 — 하나씩 확정하는 길은 이때도 열려 있다 */}
          {phase === 'previewFailed' && (
            <p className="text-[11px] text-gray-600 leading-relaxed" data-testid="law-find-preview-failed-hint">
              {t('lawLinkFind.preview.failedHint')}
            </p>
          )}

          <div className="flex gap-2 pt-1">
            {phase === 'previewFailed' && (
              <button type="button" className="btn-primary" onClick={onRetryPreview}>
                {t('lawLinkFind.preview.retry')}
              </button>
            )}
            {ready && (
              <button type="button" className="btn-primary" disabled={!ready.canConfirm || busy} onClick={onConfirm}>
                {busy ? t('lawLinkFind.preview.confirming') : t('lawLinkFind.preview.confirm')}
              </button>
            )}
            <button type="button" className="btn-secondary disabled:opacity-50 disabled:cursor-not-allowed" disabled={busy} onClick={onClose}>
              {t(done || (ready && !ready.canConfirm) ? 'lawLinkFind.result.close' : 'lawLinkFind.preview.cancel')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 건너뛰는(건너뛴) 건수와 까닭별 수 — 없으면 그리지 않는다 */
function SkippedLines({ skipped, parts, line }: { skipped: Line | null; parts: Line[]; line: (l: Line) => string }) {
  if (!skipped) return null;
  return (
    <p className="text-xs text-gray-600" data-testid="law-find-skipped">
      {line(skipped)}
      {parts.length > 0 && <span className="text-gray-500"> ({parts.map(line).join(' · ')})</span>}
    </p>
  );
}
