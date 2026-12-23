import type { Prisma } from '@prisma/client';
import { ARTICLE_ORDER } from '../common/article-label';
import type { PrismaService } from '../common/prisma/prisma.service';

/**
 * 규정의 조문 행을 읽는 순서(T-166) — 장 번호, 그 안에서 조 → 가지 → 항 → 목(화면의 조문 순서와 같다).
 *
 * 규정 단위 찾기가 이 순서로 훑는다. 앞 조문에서 정한 줄임말(`(이하 "법"이라 한다)`)을 뒤 조문에 이어 주려면 사람이 읽는 순서여야
 * 하고, 조문 하나만 훑을 때도 같은 순서로 '앞 조문'을 골라야 두 길의 결과가 같다. 번호가 같은 행은 id 순으로 두어 늘 같은 순서가 된다.
 */
export const POLICY_ARTICLE_ORDER: Prisma.ArticleOrderByWithRelationInput[] = [
  { chapter: { number: 'asc' } },
  { chapterId: 'asc' },
  ...ARTICLE_ORDER,
  { id: 'asc' },
];

export interface PolicyArticleRow {
  id: string;
  number: number;
  branchNumber: number | null;
  clauseNumber: number | null;
  itemNumber: number | null;
  title: string;
}

/** 이 회사 규정의 조문 행 — 폐지된 조문도 든다(조문 행은 남아 있고 목록·상세도 보여 준다). 다른 회사의 규정이면 빈 목록 */
export function policyArticleRows(db: Pick<PrismaService, 'article'>, tenantId: string, policyId: string): Promise<PolicyArticleRow[]> {
  return db.article.findMany({
    where: { chapter: { policyId, policy: { tenantId } } },
    select: { id: true, number: true, branchNumber: true, clauseNumber: true, itemNumber: true, title: true },
    orderBy: POLICY_ARTICLE_ORDER,
  });
}
