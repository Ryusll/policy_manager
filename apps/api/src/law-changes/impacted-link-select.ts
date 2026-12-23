import type { Prisma } from '@prisma/client';
import { AS_OF_VERSION_ORDER, asOfVersionWhere } from '../common/as-of';
import { EVIDENCE_VERSION_SELECT } from '../law-links/evidence-version';
import { LINK_TRAIL_SELECT } from '../law-links/our-links';

/**
 * 영향 조문을 고를 때 연결에서 읽는 열(`LawChangesService.impactedArticles`) — 연결과 그 조문, 그리고 조문마다 기준일의 제1 조문이
 * 될 판 하나(시점 조회 규칙, common/as-of). 서비스 파일의 줄 수를 줄이려고 따로 뒀다 — 읽는 열을 고칠 때는 여기서 고친다
 */
export const impactedLinkSelect = (asOfDate: Date) =>
  ({
    id: true,
    lawArticleId: true,
    lawArticle: { select: { nodeKey: true, label: true } },
    relationType: true,
    scope: true,
    evidenceText: true,
    // 근거 문구의 원천 판(T-177) — 개정 후보 근거(rationale.link)에 스냅샷으로 남는다. 본문은 읽지 않는다
    evidenceVersion: EVIDENCE_VERSION_SELECT,
    evidenceFromBody: true,
    confidence: true,
    confirmState: true,
    confirmedAt: true,
    // 추천 출처·세부와 확정 방식(T-166) — 근거 기록에 함께 남는다
    ...LINK_TRAIL_SELECT,
    article: {
      select: {
        id: true,
        number: true,
        branchNumber: true,
        clauseNumber: true,
        itemNumber: true,
        title: true,
        chapter: { select: { policy: { select: { id: true, code: true, title: true, isActive: true } } } },
        versions: {
          where: asOfVersionWhere(asOfDate),
          orderBy: AS_OF_VERSION_ORDER,
          take: 1,
          select: { id: true, versionNum: true, status: true, effectiveDate: true, content: true, repealedOn: true },
        },
      },
    },
  }) satisfies Prisma.LawLinkSelect;
