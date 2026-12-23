import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { clsx } from 'clsx';
import { useI18n } from '../../i18n/useI18n';
import type { RegulatoryDocument } from '../../api/regulatory';
import { certaintyBadge, documentFacts, safeExternalUrl } from '../../lib/regulatoryView';

/**
 * 확정 정도 배지(SRS LAW-32) — 법률안(확정 아님) / 국회 통과(공포 전) / 공포(확정) / 폐기.
 * 서버가 준 `certainty` 로만 가른다(화면이 단계·날짜로 다시 판정하지 않는다)
 */
export function CertaintyBadge({ certainty }: { certainty: string }) {
  const { t } = useI18n();
  const badge = certaintyBadge(certainty);
  return (
    <span className={badge.className} data-testid="trends-certainty">
      {t(badge.labelKey)}
    </span>
  );
}

/**
 * 문서 한 건의 머리 — 배지, 제목, 단계·날짜 줄, 원천 이름과 원문 링크. 검토 항목 카드와 전체 동향 줄이 함께 쓴다.
 * 원문은 서버가 조립한 공개 주소를 새 창으로 연다
 */
export default function DocumentSummary({ doc, badges }: { doc: RegulatoryDocument; badges?: ReactNode }) {
  const { t } = useI18n();
  const url = safeExternalUrl(doc.officialUrl);
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <CertaintyBadge certainty={doc.certainty} />
        {badges}
      </div>
      {/* 폐기된 법률안은 제목도 흐리게 — 살아 있는 법률안과 한눈에 갈리게 */}
      <p className={clsx('text-sm font-medium break-words', doc.certainty === 'dropped' ? 'text-gray-500' : 'text-gray-900')}>{doc.title}</p>
      <p className="text-xs text-gray-600 break-words" data-testid="trends-doc-facts">
        {documentFacts(doc, t).join(' · ')}
      </p>
      <p className="text-xs text-gray-500">
        {doc.sourceName}
        {url && (
          <>
            {' · '}
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              title={t('regulatory.doc.originalTitle', { source: doc.sourceName })}
              className="inline-flex items-center gap-0.5 text-navy-700 hover:underline"
              data-testid="trends-doc-original"
            >
              {t('regulatory.doc.original')}
              <ExternalLink size={12} aria-hidden />
            </a>
          </>
        )}
      </p>
    </div>
  );
}
