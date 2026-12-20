import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Pencil } from 'lucide-react';
import { useI18n } from '../../i18n/useI18n';
import { MEMO_MAX, REGULATORY_MUTATION, REVIEW_STATES, invalidateRegulatory, regulatoryApi, type ReviewItem, type ReviewState } from '../../api/regulatory';
import { useMemoEdit } from '../../hooks/useTrendsLocal';
import { actionLabelKey, reasonText, stateLabelKey, timeLabel } from '../../lib/regulatoryView';
import { MEMO_CLOSED, itemSavedText, memoDirty, memoPatch, statePatch, writeFailure, type ItemPatch } from '../../lib/trendsWrite';
import { toast } from '../../stores/toastStore';
import DocumentSummary from './DocumentSummary';

const CHIP = 'inline-flex items-center px-2 py-0.5 rounded text-xs border';

/**
 * 검토 항목 카드(T-243, SRS LAW-33·34) — 문서(배지·단계·원문), 제안하는 검토, 단계가 바뀐 표시, 닿은 까닭, 메모, 상태.
 * 상태·메모를 고치면 서버가 '단계 바뀜' 표시를 지운다(담당자가 본 것으로 친다). 고친 뒤에는 요약·목록을 함께 다시 읽는다.
 * 항목은 알림과 목록일 뿐이라 여기서 규정을 바꾸는 동작은 없다 — 법령 까닭은 법령 화면으로 가는 링크다.
 *
 * 상태와 메모는 요청 하나를 같이 쓴다. 메모를 쓰다가 상태를 고르면 쓰던 글도 함께 보낸다(lib/trendsWrite 의 statePatch) —
 * 상태만 보내면 카드가 목록에서 빠지면서 쓰던 글이 사라진다. 편집 칸은 메모를 보낸 저장이 끝났을 때만 닫는다
 */
export default function ReviewItemCard({ item }: { item: ReviewItem }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [edit, setEdit] = useMemoEdit();
  const memo = item.memo ?? '';

  const save = useMutation({
    mutationKey: REGULATORY_MUTATION.saveItem,
    mutationFn: (body: ItemPatch) => regulatoryApi.updateItem(item.id, body),
    onSuccess: async (_res, body) => {
      toast(itemSavedText(body, t), 'success');
      // 목록을 다시 받을 때까지 기다리는 중으로 둔다 — 응답과 다시 읽기 사이에 옛 상태·옛 메모가 잠깐 보이고 다시 고를 수 있게 되지 않게
      await invalidateRegulatory(qc);
      if (body.memo !== undefined) setEdit(MEMO_CLOSED);
    },
    onError: (err) => {
      const failure = writeFailure(err, { gone: t('regulatory.items.gone'), fallback: t('regulatory.items.saveFailed') });
      toast(failure.message, failure.variant);
      if (failure.reload) void invalidateRegulatory(qc);
    },
  });

  // 기다리는 동안에는 보낸 값을 보인다 — 고른 상태, 그리고 메모를 보낸 저장일 때만 '저장하는 중'
  const sending = save.isPending ? save.variables : undefined;
  const shownState = sending?.state ?? item.state;
  const savingMemo = sending?.memo !== undefined;
  const stateId = `trends-state-${item.id}`;
  const memoId = `trends-memo-${item.id}`;

  return (
    <li className="px-4 py-3.5 space-y-2.5" data-testid="trends-item">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <DocumentSummary
          doc={item.document}
          badges={
            <>
              <span className={`${CHIP} border-navy-200 bg-navy-50 text-navy-800 font-medium`} title={t(`regulatory.action.${item.suggestedAction}Title`)}>
                {t(actionLabelKey(item.suggestedAction))}
              </span>
              {item.stageChangedAt && (
                <span
                  className={`${CHIP} border-navy-700 bg-navy-700 text-white font-medium`}
                  title={t('regulatory.items.stageChangedTitle', { at: timeLabel(item.stageChangedAt) })}
                  data-testid="trends-item-stage-changed"
                >
                  {t('regulatory.items.stageChanged')}
                </span>
              )}
            </>
          }
        />
        <div className="shrink-0">
          <label htmlFor={stateId} className="sr-only">
            {t('regulatory.items.stateLabel')}
          </label>
          <select
            id={stateId}
            className="input w-auto py-1.5 text-sm"
            value={shownState}
            disabled={save.isPending}
            onChange={(e) => save.mutate(statePatch(e.target.value as ReviewState, edit, memo))}
          >
            {REVIEW_STATES.map((s) => (
              <option key={s} value={s}>
                {t(stateLabelKey(s))}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="trends-item-reasons">
        <span className="text-gray-500">{t('regulatory.items.reasonLabel')}</span>
        {item.matchReasons.map((r, i) =>
          r.type === 'law' ? (
            <Link
              key={`law:${r.lawId}`}
              to={`/laws/${r.lawId}`}
              title={t('regulatory.reason.toLaw', { law: r.lawName })}
              className={`${CHIP} border-gray-300 bg-white text-navy-700 hover:border-navy-300 hover:underline`}
            >
              {reasonText(r, t)}
            </Link>
          ) : (
            <span key={`${r.type}:${i}`} className={`${CHIP} border-gray-300 bg-white text-gray-700`}>
              {reasonText(r, t)}
            </span>
          ),
        )}
      </div>

      {edit.open ? (
        <div className="space-y-1.5">
          <label htmlFor={memoId} className="block text-xs text-gray-600">
            {t('regulatory.items.memo')}
          </label>
          <textarea
            id={memoId}
            className="input min-h-[5rem]"
            rows={3}
            maxLength={MEMO_MAX}
            value={edit.text}
            placeholder={t('regulatory.items.memoPlaceholder')}
            autoFocus
            // 보낸 뒤에 더 쓴 글은 편집 칸이 닫히면서 사라진다 — 기다리는 동안은 고치지 못하게 둔다
            readOnly={save.isPending}
            onChange={(e) => setEdit({ open: true, text: e.target.value })}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-primary text-xs py-1.5"
              disabled={save.isPending || !memoDirty(edit, memo)}
              onClick={() => save.mutate(memoPatch(edit))}
              data-testid="trends-memo-save"
            >
              {savingMemo ? t('regulatory.items.memoSaving') : t('regulatory.items.memoSave')}
            </button>
            <button
              type="button"
              className="btn-ghost text-xs py-1.5"
              disabled={save.isPending}
              onClick={() => setEdit(MEMO_CLOSED)}
              data-testid="trends-memo-cancel"
            >
              {t('regulatory.items.memoCancel')}
            </button>
            <span className="ml-auto text-[11px] text-gray-500 tabular-nums">{t('regulatory.items.memoCount', { count: edit.text.length, max: MEMO_MAX })}</span>
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          {memo && (
            <p className="whitespace-pre-wrap break-words rounded border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-800" data-testid="trends-item-memo">
              {memo}
            </p>
          )}
          <button
            type="button"
            className="inline-flex items-center gap-1 text-xs text-navy-700 hover:underline"
            onClick={() => setEdit({ open: true, text: memo })}
            data-testid="trends-memo-open"
          >
            <Pencil size={12} aria-hidden />
            {t(memo ? 'regulatory.items.memoEdit' : 'regulatory.items.memoAdd')}
          </button>
        </div>
      )}

      <p className="text-[11px] text-gray-400 tabular-nums">
        {t('regulatory.items.createdAt', { at: timeLabel(item.createdAt) })}
        {item.updatedBy && ` · ${t('regulatory.items.updatedBy', { name: item.updatedBy.name, at: timeLabel(item.updatedAt) })}`}
      </p>
    </li>
  );
}
