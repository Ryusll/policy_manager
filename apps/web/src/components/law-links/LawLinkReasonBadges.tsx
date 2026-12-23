import { clsx } from 'clsx';
import type { ConfirmMethod, SuggestDetail, SuggestSource } from '../../api/lawLinkFind';
import { originKeys, reasonBadges, type ReasonBadge } from '../../lib/lawLinkFind';
import { useI18n } from '../../i18n/useI18n';

const TONE: Record<ReasonBadge['tone'], string> = {
  ok: 'bg-emerald-50 text-emerald-800 border-emerald-300',
  warn: 'bg-amber-50 text-amber-800 border-amber-300',
  plain: 'bg-gray-100 text-gray-600 border-gray-300',
};

/**
 * 추천 연결의 까닭 배지(T-166) — 자동 찾기가 인용을 어떻게 찾았는지(명시 인용·약칭·같은 법·부정문 등)를 보인다.
 * 규정 전체 찾기 창과 조문 패널이 함께 쓴다. 풀이는 마우스를 올리면 보이는 글에 둔다.
 */
export function LawLinkReasonBadges({ detail }: { detail: SuggestDetail | null | undefined }) {
  const { t } = useI18n();
  return (
    <>
      {reasonBadges(detail).map((badge) => (
        <span
          key={badge.id}
          data-reason={badge.id}
          title={t(`lawLinkFind.reason.${badge.id}Title`)}
          className={clsx('text-[10px] px-1.5 py-0.5 rounded border font-medium shrink-0', TONE[badge.tone])}
        >
          {t(`lawLinkFind.reason.${badge.id}`)}
        </span>
      ))}
    </>
  );
}

type OriginLink = {
  confirmState: 'suggested' | 'confirmed' | 'rejected';
  suggestSource?: SuggestSource | null;
  suggestDetail?: SuggestDetail | null;
  confirmMethod?: ConfirmMethod | null;
};

/**
 * 조문 패널의 연결 한 줄에 붙는 출처 표시(T-166, SRS LAW-26) — 추천이면 까닭 배지, 확정됐으면 추천 출처와 확정 방식
 * (자동 찾기·직접 연결 / 하나씩·한꺼번에). 반려한 연결에는 아무것도 보이지 않는다.
 * 서버가 이 값을 싣지 않으면(기록이 생기기 전의 응답) 확정된 연결에도 아무것도 그리지 않는다.
 */
export function LawLinkOrigin({ link }: { link: OriginLink }) {
  const { t } = useI18n();
  if (link.confirmState === 'suggested') {
    // 서버가 값을 싣지 않은 응답에는 '기록 없음'도 달지 않는다 — 기록이 없는 것과 응답에 없는 것은 다르다
    if (link.suggestDetail === undefined) return null;
    return (
      <div className="flex flex-wrap items-center gap-1 mt-1" data-testid="law-link-reasons">
        <LawLinkReasonBadges detail={link.suggestDetail} />
      </div>
    );
  }
  if (link.confirmState !== 'confirmed') return null;
  const keys = originKeys(link);
  if (!keys) return null;
  return (
    <p className="text-[10px] text-gray-500 mt-0.5" data-testid="law-link-origin">
      <span className="sr-only">{t('lawLinkFind.origin.label')} </span>
      {t(keys.source)} · {t(keys.method)}
    </p>
  );
}
