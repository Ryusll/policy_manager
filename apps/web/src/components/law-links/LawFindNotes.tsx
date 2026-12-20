import { clsx } from 'clsx';
import { BookPlus } from 'lucide-react';
import type { LawMention, UnregisteredLaw } from '../../api/lawLinkFind';
import { useI18n } from '../../i18n/useI18n';

type Props = {
  /** 본문이 인용했지만 등록되지 않은 법령 — 이름과 인용 수 */
  unregistered: UnregisteredLaw[];
  /** 법령 이름만 언급한 곳의 수 — 조문 패널에서는 mentions 의 길이 */
  mentionCount: number;
  /** 조문 하나를 찾았을 때만 온다 — 어느 법령을 어떤 문구로 언급했는지 */
  mentions?: LawMention[];
  /** 'policy': 규정 전체 찾기 창, 'article': 조문 패널(좁은 칸이라 글이 작다) */
  scope: 'policy' | 'article';
  /** 그 이름으로 법령 등록 창을 연다 */
  onRegister: (name: string) => void;
  /** 찾는 중·확정하는 중에는 등록을 열지 않는다 */
  disabled?: boolean;
};

/**
 * 자동 찾기가 연결로 만들지 못한 것 둘(T-166·T-165) — 등록되지 않은 법령과 법령 단위 언급. 규정 전체 찾기 창과 조문 패널이 같은 조각을 쓴다.
 *
 * - 등록되지 않은 법령: 이름을 짚어 바로 등록하게 한다(SRS LAW-26). 등록 창은 부르는 쪽이 연다 — 등록이 끝나면 다시 찾는다
 * - 법령 단위 언급: 조 번호 없이 법령만 언급한 곳. 연결이 아니라서 개정 후보는 생기지 않고, 그 법령이 개정되면 확인 알림의 대상이 된다(LAW-30)
 * 둘 다 없으면 아무것도 그리지 않는다.
 */
export function LawFindNotes({ unregistered, mentionCount, mentions, scope, onRegister, disabled }: Props) {
  const { t } = useI18n();
  if (unregistered.length === 0 && mentionCount <= 0) return null;
  const small = scope === 'article';
  const text = small ? 'text-[11px]' : 'text-xs';
  return (
    <div className="space-y-2" data-testid="law-find-notes">
      {unregistered.length > 0 && (
        <section className={clsx('rounded border border-amber-200 bg-amber-50', small ? 'px-2 py-1.5' : 'px-3 py-2.5')} data-testid="law-find-unregistered">
          <h4 className={clsx('font-semibold text-amber-900', text)}>{t('lawLinkFind.unregistered.title', { n: unregistered.length })}</h4>
          <p className={clsx('text-amber-900 mt-0.5 leading-relaxed', small ? 'text-[10px]' : 'text-[11px]')}>{t('lawLinkFind.unregistered.desc')}</p>
          <ul className="mt-1.5 space-y-1">
            {unregistered.map((law) => (
              <li key={law.name} className="flex items-center justify-between gap-2">
                <span className={clsx('min-w-0 text-gray-900 break-words', text)}>
                  {law.name}
                  <span className="text-gray-500"> · {t('lawLinkFind.unregistered.count', { n: law.count })}</span>
                </span>
                <button
                  type="button"
                  className={clsx('btn-secondary shrink-0 whitespace-nowrap', small ? 'text-[10px] py-0.5 px-1.5' : 'text-[11px] py-1 px-2')}
                  aria-label={t('lawLinkFind.unregistered.registerLabel', { name: law.name })}
                  disabled={disabled}
                  onClick={() => onRegister(law.name)}
                >
                  <BookPlus size={small ? 11 : 13} aria-hidden />
                  {t('lawLinkFind.unregistered.register')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {mentionCount > 0 && (
        <section className={clsx('rounded border border-sky-200 bg-sky-50 text-sky-900', small ? 'px-2 py-1.5' : 'px-3 py-2.5')} data-testid="law-find-mentions">
          <p className={clsx('leading-relaxed', text)}>{t(scope === 'policy' ? 'lawLinkFind.mentions.policy' : 'lawLinkFind.mentions.article', { n: mentionCount })}</p>
          {mentions && mentions.length > 0 && (
            <ul className={clsx('mt-1 space-y-0.5', small ? 'text-[10px]' : 'text-[11px]')}>
              {mentions.map((m) => (
                <li key={m.lawId} className="break-words">
                  <span className="font-medium">{m.lawName}</span>
                  {m.evidenceText && <span className="text-sky-800"> — {m.evidenceText}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
