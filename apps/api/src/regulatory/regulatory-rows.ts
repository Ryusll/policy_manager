import type { Prisma } from '@prisma/client';
import { parseReasons } from './regulatory-match-rules';
import { toDocumentDto } from './regulatory-view';
import type { RegulatoryKeywordDto, RegulatoryReviewItemDto, ReviewState, SuggestedAction } from './regulatory.types';

/**
 * 입법 동향 고객사 API 가 읽는 칸과 응답 변환 (T-242). 문서의 응답 모양은 `regulatory-view.ts` 의 `toDocumentDto` 하나다 —
 * 여기서는 그 함수가 읽는 칸만 골라 읽고(원천 값 `payload`·지문은 응답에 싣지 않는다) 검토 항목·키워드를 응답으로 바꾼다.
 */

/** `toDocumentDto` 가 읽는 칸 */
export const DOCUMENT_ROW_SELECT = {
  id: true,
  source: true,
  externalId: true,
  docType: true,
  title: true,
  lawName: true,
  revisionType: true,
  stage: true,
  stageDate: true,
  result: true,
  billNo: true,
  proposerKind: true,
  proposer: true,
  committee: true,
  ministry: true,
  lawType: true,
  promulgationNo: true,
  proposedDate: true,
  plenaryDate: true,
  promulgatedDate: true,
  effectiveDate: true,
  firstSeenAt: true,
  lastChangedAt: true,
} satisfies Prisma.RegulatoryDocumentSelect;

export const ITEM_SELECT = {
  id: true,
  state: true,
  suggestedAction: true,
  matchReasons: true,
  memo: true,
  stageChangedAt: true,
  createdAt: true,
  updatedAt: true,
  updatedBy: true,
  document: { select: DOCUMENT_ROW_SELECT },
} satisfies Prisma.RegulatoryReviewItemSelect;

export type ItemRow = Prisma.RegulatoryReviewItemGetPayload<{ select: typeof ITEM_SELECT }>;

/**
 * 검토 항목 행 → 응답. 마지막으로 고친 사람의 이름은 이 회사 사용자 가운데서만 찾는다 — 지워진 계정이면 null.
 * `today` 는 한국 날짜의 UTC 자정(`todayDateOnly()`)
 */
export async function toItemDtos(
  db: Pick<Prisma.TransactionClient, 'user'>,
  tenantId: string,
  rows: ItemRow[],
  today: Date,
): Promise<RegulatoryReviewItemDto[]> {
  const userIds = [...new Set(rows.map((r) => r.updatedBy).filter((id): id is string => !!id))];
  const users = userIds.length ? await db.user.findMany({ where: { tenantId, id: { in: userIds } }, select: { id: true, name: true } }) : [];
  const nameOf = new Map(users.map((u) => [u.id, u.name]));
  return rows.map((r) => ({
    id: r.id,
    state: r.state as ReviewState,
    suggestedAction: r.suggestedAction as SuggestedAction,
    matchReasons: parseReasons(r.matchReasons),
    memo: r.memo,
    stageChangedAt: r.stageChangedAt ? r.stageChangedAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    updatedBy: r.updatedBy && nameOf.has(r.updatedBy) ? { id: r.updatedBy, name: nameOf.get(r.updatedBy)! } : null,
    document: toDocumentDto(r.document, today),
  }));
}

export function toKeywordDto(row: { id: string; keyword: string; createdAt: Date }): RegulatoryKeywordDto {
  return { id: row.id, keyword: row.keyword, createdAt: row.createdAt.toISOString() };
}
