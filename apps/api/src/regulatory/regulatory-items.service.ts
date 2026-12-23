import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { todayDateOnly } from '../common/date-only';
import { PrismaService } from '../common/prisma/prisma.service';
import { lockTenantTrends } from './regulatory-lock';
import { UNSTORABLE, mergeReasons, suggestedActionFor } from './regulatory-match-rules';
import { ITEM_SELECT, toItemDtos } from './regulatory-rows';
import type { ItemListQueryDto, UpdateItemDto } from './regulatory.dto';
import { REVIEW_STATES, type MatchReason, type RegulatoryReviewItemDto, type ReviewState } from './regulatory.types';

/** 목록의 기본 거르기 — 처리할 것(확인 전·검토 중) */
const ACTIVE_STATES: ReviewState[] = ['open', 'reviewing'];
const DEFAULT_PAGE_SIZE = 20;
const ITEM_NOT_FOUND = '검토 항목을 찾을 수 없습니다.';
const MANUAL: MatchReason[] = [{ type: 'manual' }];

/**
 * 회사의 입법 동향 검토 항목 (T-242, SRS LAW-33) — 목록, 상태·메모 고치기, 직접 담기.
 * 모든 조회·수정에 tenantId 를 건다: 다른 회사의 항목은 '없는 것'과 같은 404 다. 문서(`regulatory_documents`)는 회사 공용이다.
 * 검토 항목은 목록일 뿐이다 — 여기서 규정이나 개정 후보를 만들지 않는다(ADR-0030).
 */
@Injectable()
export class RegulatoryItemsService {
  constructor(private readonly prisma: PrismaService) {}

  /** 단계가 바뀐 항목이 먼저(가장 최근에 바뀐 것부터), 그다음 만든 때 내림차순. `counts` 는 거르지 않은 상태별 수 */
  async list(tenantId: string, query: ItemListQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const states = !query.state || query.state === 'active' ? ACTIVE_STATES : [query.state];
    const where: Prisma.RegulatoryReviewItemWhereInput = { tenantId, state: { in: states } };
    const [rows, total, byState] = await Promise.all([
      this.prisma.regulatoryReviewItem.findMany({
        where,
        orderBy: [{ stageChangedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: ITEM_SELECT,
      }),
      this.prisma.regulatoryReviewItem.count({ where }),
      this.prisma.regulatoryReviewItem.groupBy({ by: ['state'], where: { tenantId }, _count: { _all: true } }),
    ]);
    const counts = Object.fromEntries(REVIEW_STATES.map((s) => [s, byState.find((r) => r.state === s)?._count._all ?? 0])) as Record<ReviewState, number>;
    return { items: await toItemDtos(this.prisma, tenantId, rows, todayDateOnly()), total, page, limit, counts };
  }

  /**
   * 상태·메모를 고친다 — 고친 사람을 적고 '단계 바뀜' 표시를 지운다(담당자가 바뀐 단계를 보고 판단을 남긴 것이다).
   * 맞추기가 이미 다룬 단계 변경의 시각(`stageSeenAt`)은 지우지 않는다 — 아직 다루지 않은 변경은 고친 뒤에도 표시되고 알림이 간다
   */
  async update(tenantId: string, userId: string, id: string, dto: UpdateItemDto): Promise<RegulatoryReviewItemDto> {
    // null 은 상태에서는 '주지 않음', 메모에서는 '지움'으로 읽는다(검증의 @IsOptional 이 null 을 통과시킨다)
    const state = dto.state ?? undefined;
    const memo = dto.memo === undefined ? undefined : (dto.memo ?? '').trim() || null;
    if (state === undefined && memo === undefined) throw new BadRequestException('상태나 메모 가운데 하나는 보내야 합니다.');
    // 주소의 id 에 저장할 수 없는 글자가 있으면 그런 항목은 없다 — 쿼리에 실으면 DB 오류(500)가 된다
    if (UNSTORABLE.test(id)) throw new NotFoundException(ITEM_NOT_FOUND);
    await this.prisma.$transaction(async (tx) => {
      await lockTenantTrends(tx, tenantId);
      if (state && state !== 'dismissed') {
        // '해당 없음'에서 되살린다 — 그동안의 단계 변경은 지금 본 것으로 둔다(되살린 뒤의 변경만 표시하고 알린다)
        await tx.regulatoryReviewItem.updateMany({ where: { id, tenantId, state: 'dismissed' }, data: { stageSeenAt: new Date() } });
      }
      const { count } = await tx.regulatoryReviewItem.updateMany({
        where: { id, tenantId },
        data: { ...(state ? { state } : {}), ...(memo !== undefined ? { memo } : {}), updatedBy: userId, stageChangedAt: null },
      });
      if (!count) throw new NotFoundException(ITEM_NOT_FOUND);
    });
    return this.one(tenantId, id);
  }

  /**
   * 전체 동향에서 문서를 골라 직접 담는다 — 새로 담으면 `created: true`, 이미 있으면 그 항목을 그대로 돌려준다.
   * '해당 없음'으로 둔 항목을 다시 담으면 확인 전으로 되돌리고 '직접 담음' 까닭을 더한다.
   * 폐기된 법률안도 담을 수 있다 — 폐기 문서를 거르는 것은 저절로 맞추는 쪽의 규칙이고, 여기는 사람이 고른 것이다
   */
  async add(tenantId: string, userId: string, documentId: string): Promise<{ item: RegulatoryReviewItemDto; created: boolean }> {
    const doc = await this.prisma.regulatoryDocument.findUnique({ where: { id: documentId }, select: { id: true, revisionType: true } });
    if (!doc) throw new NotFoundException('입법 동향 문서를 찾을 수 없습니다.');
    const { id, created } = await this.prisma.$transaction(async (tx) => {
      // 맞추기·키워드 소급이 같은 문서의 항목을 막 만들었을 수 있다 — 잠근 뒤에 다시 읽는다
      await lockTenantTrends(tx, tenantId);
      const existing = await tx.regulatoryReviewItem.findUnique({
        where: { tenantId_documentId: { tenantId, documentId } },
        select: { id: true, state: true, matchReasons: true },
      });
      if (!existing) {
        const row = await tx.regulatoryReviewItem.create({
          data: {
            tenantId,
            documentId,
            matchReasons: MANUAL as unknown as Prisma.InputJsonValue,
            suggestedAction: suggestedActionFor(MANUAL, doc.revisionType),
            state: 'open',
            updatedBy: userId,
          },
          select: { id: true },
        });
        return { id: row.id, created: true };
      }
      if (existing.state === 'dismissed') {
        const { reasons } = mergeReasons(existing.matchReasons, MANUAL);
        await tx.regulatoryReviewItem.update({
          where: { id: existing.id },
          data: {
            state: 'open',
            matchReasons: reasons as unknown as Prisma.InputJsonValue,
            suggestedAction: suggestedActionFor(reasons, doc.revisionType),
            updatedBy: userId,
            stageChangedAt: null,
            // 그동안의 단계 변경은 지금 본 것으로 둔다 — 되살린 뒤의 변경만 표시하고 알린다
            stageSeenAt: new Date(),
          },
        });
      }
      return { id: existing.id, created: false };
    });
    return { item: await this.one(tenantId, id), created };
  }

  private async one(tenantId: string, id: string): Promise<RegulatoryReviewItemDto> {
    const row = await this.prisma.regulatoryReviewItem.findFirst({ where: { id, tenantId }, select: ITEM_SELECT });
    if (!row) throw new NotFoundException(ITEM_NOT_FOUND);
    const [dto] = await toItemDtos(this.prisma, tenantId, [row], todayDateOnly());
    return dto;
  }
}
