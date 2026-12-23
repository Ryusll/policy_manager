import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../common/prisma/prisma.service';
import { RULESET_VERSION, type ConfidenceLevel } from './amendment-rules';

/**
 * 법령 변경이 닿는 조문의 개정 후보 규칙 (T-148).
 *
 * 영향은 바뀐 조항과 그 위 조항(조·항)에 건 확정 연결로 찾는다(`law-changes/law-link-reach.ts`). 위 조항에 건
 * 연결로 찾은 후보는 바뀐 항·호가 정말 이 조문에 해당하는지 사람이 봐야 한다 — 그래서 표시를 붙이고 신뢰도를 낮춘다.
 */

/** 바뀐 조항이 아니라 그 위 조항(조·항)에 건 연결로 찾았다 — `reviewFlags`·신뢰도 판정 이유에 쓴다 */
export const PARENT_LINK_FLAG = 'parent_link';

const LEVEL_ORDER: readonly ConfidenceLevel[] = ['low', 'medium', 'high'];

/** 신뢰도 상한 — 더 높으면 상한까지 낮추고, 같거나 낮으면 그대로 둔다 */
export function capConfidence(level: ConfidenceLevel, max: ConfidenceLevel): ConfidenceLevel {
  return LEVEL_ORDER.indexOf(level) > LEVEL_ORDER.indexOf(max) ? max : level;
}

/**
 * 이 변경으로 이미 후보가 있는 조문(상태와 상관없이). 자동 생성은 (회사, 변경, 조문)마다 한 번이다 — 그 사이 기준
 * 본문이 바뀌었어도 새로 만들지 않는다(지금 중복 키는 기준 본문까지 같아야 막는다). 지금 기준 본문으로 다시 만드는
 * 것은 사람이 고른다(T-107 "다시 만들기")
 */
export async function articlesWithCandidates(
  prisma: PrismaService,
  tenantId: string,
  changeEventId: string,
  articleIds: string[],
): Promise<Set<string>> {
  if (!articleIds.length) return new Set();
  const rows = await prisma.amendmentCandidate.findMany({
    where: { tenantId, changeEventId, articleId: { in: articleIds } },
    select: { articleId: true },
    distinct: ['articleId'],
  });
  return new Set(rows.map((r) => r.articleId));
}

/** 생성 응답(created·existing)에 싣는 후보의 칸 */
export const CANDIDATE_BRIEF_SELECT = { id: true, articleId: true, baseVersionId: true, confidence: true, reviewFlags: true } satisfies Prisma.AmendmentCandidateSelect;

/**
 * 넣으려던 행 가운데 같은 후보가 이미 있어 넣지 못한 것(ON CONFLICT DO NOTHING)의 그 이미 있던 후보 — 응답에 싣는다.
 * 넣지 못한 행이 없으면 읽지 않는다.
 *
 * 후보를 넣는 트랜잭션 안에서 부른다(T-159). 커밋한 뒤에 읽다가 던지면 부른 쪽에는 실패로 보이는데 후보는 저장돼 있다 — 동기화 끝
 * 처리와 따라잡기는 그 변경을 실패로 세고 방금 만든 후보를 알림에 넣지 못하며, 다음 실행도 이미 후보가 있는 조문을 건너뛰어
 * (articlesWithCandidates) 그 알림을 되살리지 못한다. 트랜잭션 안에서 던지면 저장까지 되돌려져, 다음 실행이 새로 만들고 알린다.
 */
export async function existingCandidates(
  db: Pick<Prisma.TransactionClient, 'amendmentCandidate'>,
  tenantId: string,
  changeEventId: string,
  rows: Prisma.AmendmentCandidateCreateManyInput[],
  made: Array<{ articleId: string }>,
) {
  const createdArticles = new Set(made.map((c) => c.articleId));
  const notCreated = rows.filter((r) => !createdArticles.has(r.articleId));
  if (!notCreated.length) return [];
  return db.amendmentCandidate.findMany({
    where: {
      tenantId,
      changeEventId,
      generationMethod: 'rule',
      variant: RULESET_VERSION,
      OR: notCreated.map((r) => ({
        articleId: r.articleId,
        baseVersionId: r.baseVersionId,
        baseFingerprint: r.baseFingerprint,
        plannedEffectiveDate: r.plannedEffectiveDate,
        variableFingerprint: r.variableFingerprint,
      })),
    },
    select: CANDIDATE_BRIEF_SELECT,
  });
}
