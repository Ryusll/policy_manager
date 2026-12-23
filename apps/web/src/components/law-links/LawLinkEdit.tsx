import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { lawLinksApi, type LawLink, type LawRelationType } from '../../api/lawLinks';
import { RELATION_TYPES, SCOPE_MAX, findErrorText, linkEditPatch, relationKey } from '../../lib/lawLinkFind';
import { useI18n } from '../../i18n/useI18n';

type Draft = { relationType: LawRelationType; scope: string };

/**
 * 연결의 관계 유형·적용 범위 수정 칸(T-166, SRS LAW-26) — 조문 패널의 연결 한 줄 아래에 접혀 있다. 반려한 연결에는 두지 않는다.
 *
 * 두 값은 개정 후보에 영향을 준다: 관계 유형이 '참고'이거나 적용 범위가 적힌 연결은 후보의 본문을 자동으로 고치지 않고 사람이 직접
 * 쓰게 한다(개정 규칙). 그래서 칸 아래에 그 사실을 적어 둔다. 저장한 뒤에는 부른 쪽이 목록과 개정 후보 숫자를 다시 받는다.
 */
export function LawLinkEdit({ link, onSaved }: { link: Pick<LawLink, 'id' | 'relationType' | 'scope' | 'confirmState'>; onSaved: () => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<Draft | null>(null);
  const save = useMutation({
    mutationFn: (patch: { relationType?: LawRelationType; scope?: string }) => lawLinksApi.update(link.id, patch),
    onSuccess: () => {
      setDraft(null);
      onSaved();
    },
  });
  if (link.confirmState === 'rejected') return null;
  const scope = (link.scope ?? '').trim();
  if (!draft) {
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1" data-testid="law-link-edit-closed">
        {scope && <span className="text-[10px] text-gray-600 break-words">{t('lawLinkFind.edit.scopeShown', { scope })}</span>}
        <button
          type="button"
          className="text-[10px] text-navy-700 hover:underline"
          onClick={() => {
            save.reset();
            setDraft({ relationType: link.relationType, scope: link.scope ?? '' });
          }}
        >
          {t('lawLinkFind.edit.open')}
        </button>
      </div>
    );
  }
  const patch = linkEditPatch(link, draft);
  return (
    <LawLinkEditForm
      idPrefix={`law-link-edit-${link.id}`}
      draft={draft}
      onChange={setDraft}
      canSave={patch !== null}
      busy={save.isPending}
      error={save.isError ? findErrorText(save.error, t('lawLinkFind.edit.failed')) : null}
      onSave={() => {
        if (patch) save.mutate(patch);
      }}
      onCancel={() => setDraft(null)}
    />
  );
}

/** 수정 칸의 그림 — 관계 유형 고르기, 적용 범위, 안내, 저장·취소. 바뀐 것이 없으면 저장을 누를 수 없다 */
export function LawLinkEditForm(p: {
  idPrefix: string;
  draft: Draft;
  onChange: (next: Draft) => void;
  canSave: boolean;
  busy: boolean;
  error: string | null;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="mt-1.5 space-y-1.5 border border-navy-200 rounded p-2 bg-white" data-testid="law-link-edit">
      <label className="block text-[10px] font-medium text-gray-600" htmlFor={`${p.idPrefix}-relation`}>
        {t('lawLinkFind.edit.relation')}
      </label>
      <select
        id={`${p.idPrefix}-relation`}
        className="input text-[11px] py-1"
        value={p.draft.relationType}
        disabled={p.busy}
        onChange={(e) => p.onChange({ ...p.draft, relationType: e.target.value as LawRelationType })}
      >
        {RELATION_TYPES.map((type) => (
          <option key={type} value={type}>
            {t(relationKey(type))}
          </option>
        ))}
      </select>
      <label className="block text-[10px] font-medium text-gray-600" htmlFor={`${p.idPrefix}-scope`}>
        {t('lawLinkFind.edit.scope')}
      </label>
      <input
        id={`${p.idPrefix}-scope`}
        className="input text-[11px] py-1"
        value={p.draft.scope}
        maxLength={SCOPE_MAX}
        placeholder={t('lawLinkFind.edit.scopePlaceholder')}
        disabled={p.busy}
        onChange={(e) => p.onChange({ ...p.draft, scope: e.target.value })}
      />
      <p className="text-[10px] text-gray-500 leading-relaxed">{t('lawLinkFind.edit.hint')}</p>
      {p.error && (
        <p role="alert" className="text-[10px] text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1">
          {p.error}
        </p>
      )}
      <div className="flex gap-2">
        <button type="button" className="btn-primary text-[11px] py-1 px-2.5" disabled={!p.canSave || p.busy} onClick={p.onSave}>
          {p.busy ? t('lawLinkFind.edit.saving') : t('lawLinkFind.edit.save')}
        </button>
        <button type="button" className="btn-secondary text-[11px] py-1 px-2.5 disabled:opacity-50 disabled:cursor-not-allowed" disabled={p.busy} onClick={p.onCancel}>
          {t('lawLinkFind.edit.cancel')}
        </button>
      </div>
    </div>
  );
}
