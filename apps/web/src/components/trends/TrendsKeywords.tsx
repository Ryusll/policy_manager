import { useEffect, useRef, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Plus, Tag, X } from 'lucide-react';
import { clsx } from 'clsx';
import { useI18n } from '../../i18n/useI18n';
import {
  KEYWORD_BACKFILL_DAYS,
  MAX_KEYWORD_LENGTH,
  REGULATORY_KEYWORDS_KEY,
  REGULATORY_MUTATION,
  invalidateRegulatory,
  regulatoryApi,
  type RegulatoryKeyword,
} from '../../api/regulatory';
import { useKeywordDraft } from '../../hooks/useTrendsLocal';
import { writeFailure } from '../../lib/trendsWrite';
import { toast } from '../../stores/toastStore';

type Props = {
  open: boolean;
  onToggle: () => void;
  /** 값이 바뀌면 입력 칸으로 포커스를 옮긴다 — 빈 상태의 '관심 키워드 더하기'가 이 구역을 열 때 */
  focusKey?: number;
};

/**
 * 관심 키워드(T-243, SRS LAW-33) — 화면 머리 아래의 접이식 구역. 제목에 키워드가 든 문서가 검토 항목으로 올라온다.
 * 길이(2~30자)·개수(30개)·중복 판정은 서버가 하고 그 문구를 그대로 보인다 — 화면은 뻔한 경우(빈 입력, 꽉 참)만 미리 막는다.
 * 지워도 이미 올라온 검토 항목은 남는다(서버 규칙) — 지운 뒤 그렇게 알린다.
 * 거절됐을 때의 알림 색과 목록을 다시 읽을지는 lib/trendsWrite 의 writeFailure 가 정한다 — 상한·중복으로 거절됐다면 다른 담당자가
 * 그사이 키워드를 더한 것이라 목록을 다시 읽는다
 */
export default function TrendsKeywords({ open, onToggle, focusKey = 0 }: Props) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useKeywordDraft();
  const { data, isPending, isError } = useQuery({ queryKey: REGULATORY_KEYWORDS_KEY, queryFn: regulatoryApi.keywords });

  useEffect(() => {
    if (focusKey > 0) inputRef.current?.focus();
  }, [focusKey]);

  const add = useMutation({
    mutationKey: REGULATORY_MUTATION.addKeyword,
    mutationFn: (keyword: string) => regulatoryApi.addKeyword(keyword),
    onSuccess: (res) => {
      setDraft('');
      const vars = { keyword: res.keyword.keyword, days: KEYWORD_BACKFILL_DAYS, count: res.matched };
      // 무엇이 올라왔는지 읽을 시간을 준다 — 기본보다 길게
      toast(t(res.matched > 0 ? 'regulatory.keywords.added' : 'regulatory.keywords.addedNone', vars), 'success', 7000);
      void invalidateRegulatory(qc);
    },
    // 길이·개수·중복은 서버가 까닭을 적어 준다 — 그 문구를 그대로, 서버 기본 문구뿐이면 정해 둔 안내를 보인다
    onError: (err) => {
      const failure = writeFailure(err, { fallback: t('regulatory.keywords.addFailed') });
      toast(failure.message, failure.variant, 7000);
      if (failure.reload) void invalidateRegulatory(qc);
    },
  });

  const remove = useMutation({
    mutationKey: REGULATORY_MUTATION.removeKeyword,
    mutationFn: (k: RegulatoryKeyword) => regulatoryApi.removeKeyword(k.id),
    onSuccess: (_res, k) => {
      toast(t('regulatory.keywords.removed', { keyword: k.keyword }), 'success');
      void invalidateRegulatory(qc);
    },
    onError: (err) => {
      // 다른 담당자가 먼저 지웠으면(404) 안내하고 목록을 다시 읽는다
      const failure = writeFailure(err, { gone: t('regulatory.keywords.gone'), fallback: t('regulatory.keywords.removeFailed') });
      toast(failure.message, failure.variant);
      if (failure.reload) void invalidateRegulatory(qc);
    },
  });

  const keywords = data?.keywords ?? [];
  const full = !!data && keywords.length >= data.max;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const keyword = draft.trim();
    if (!keyword || full || add.isPending) return;
    add.mutate(keyword);
  };

  return (
    <section className="card" data-testid="trends-keywords">
      <button
        type="button"
        className="w-full flex flex-wrap items-center gap-x-2 gap-y-0.5 px-4 py-3 text-left"
        aria-expanded={open}
        aria-controls="trends-keywords-body"
        onClick={onToggle}
      >
        <Tag size={15} className="text-navy-600 shrink-0" aria-hidden />
        <span className="text-sm font-semibold text-gray-800">{t('regulatory.keywords.title')}</span>
        {data && !isError && <span className="text-xs text-gray-500 tabular-nums">{t('regulatory.keywords.count', { count: keywords.length, max: data.max })}</span>}
        <ChevronDown size={16} className={clsx('ml-auto text-gray-400 transition-transform shrink-0', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div id="trends-keywords-body" className="px-4 pb-4 space-y-3 border-t border-gray-100 pt-3">
          <p className="text-xs text-gray-600">{t('regulatory.keywords.hint', { days: KEYWORD_BACKFILL_DAYS })}</p>
          {isPending ? (
            <p className="text-xs text-gray-500" role="status">
              {t('regulatory.keywords.loading')}
            </p>
          ) : isError ? (
            // 다시 읽기가 실패하면 남은 옛 목록을 지금 것처럼 보이지 않는다
            <p className="text-sm text-red-700" role="alert">
              {t('regulatory.keywords.loadFailed')}
            </p>
          ) : (
            <>
              {keywords.length === 0 ? (
                <p className="text-xs text-gray-500">{t('regulatory.keywords.empty')}</p>
              ) : (
                <ul className="flex flex-wrap gap-1.5" data-testid="trends-keyword-list">
                  {keywords.map((k) => (
                    <li key={k.id} className="inline-flex items-center gap-1 rounded-full border border-navy-200 bg-navy-50 pl-2.5 pr-1 py-0.5 text-xs text-navy-800">
                      <span className="break-all">{k.keyword}</span>
                      <button
                        type="button"
                        className="rounded-full p-0.5 text-navy-600 hover:bg-navy-100 disabled:opacity-50"
                        aria-label={t('regulatory.keywords.remove', { keyword: k.keyword })}
                        title={t('regulatory.keywords.remove', { keyword: k.keyword })}
                        disabled={remove.isPending}
                        onClick={() => remove.mutate(k)}
                        data-testid="trends-keyword-remove"
                      >
                        <X size={12} aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <form className="flex flex-wrap items-end gap-2" onSubmit={submit} data-testid="trends-keyword-form">
                <div className="min-w-0 flex-1 basis-48">
                  <label htmlFor="trends-keyword-input" className="block text-xs text-gray-600 mb-1">
                    {t('regulatory.keywords.inputLabel')}
                  </label>
                  <input
                    id="trends-keyword-input"
                    ref={inputRef}
                    className="input"
                    value={draft}
                    maxLength={MAX_KEYWORD_LENGTH}
                    placeholder={t('regulatory.keywords.placeholder')}
                    disabled={full}
                    aria-describedby="trends-keyword-rule"
                    onChange={(e) => setDraft(e.target.value)}
                  />
                </div>
                <button type="submit" className="btn-primary text-sm shrink-0" disabled={!draft.trim() || full || add.isPending} data-testid="trends-keyword-add">
                  <Plus size={14} aria-hidden />
                  {add.isPending ? t('regulatory.keywords.adding') : t('regulatory.keywords.add')}
                </button>
              </form>
              <p id="trends-keyword-rule" className={clsx('text-[11px]', full ? 'text-amber-800' : 'text-gray-500')}>
                {full
                  ? t('regulatory.keywords.full', { max: data.max })
                  : t('regulatory.keywords.rule', { length: MAX_KEYWORD_LENGTH, max: data.max })}
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
