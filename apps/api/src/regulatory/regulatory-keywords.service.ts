import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { lockTenantTrends } from './regulatory-lock';
import { UNSTORABLE, checkKeyword } from './regulatory-match-rules';
import { RegulatoryMatchService } from './regulatory-match.service';
import { toKeywordDto } from './regulatory-rows';
import { MAX_WATCH_KEYWORDS, type RegulatoryKeywordDto } from './regulatory.types';

/** 화면이 가르는 오류 코드 — 상한(400)과 중복(409) */
export const KEYWORD_LIMIT = 'KEYWORD_LIMIT';
export const KEYWORD_DUPLICATE = 'KEYWORD_DUPLICATE';
const KEYWORD_NOT_FOUND = '관심 키워드를 찾을 수 없습니다.';

/** 키워드 등록과 최근 90일 문서 소급을 한 트랜잭션에 묶는다 — 문서가 많은 날에도 제한에 걸리지 않게 넉넉히 */
const ADD_TX_TIMEOUT_MS = 30_000;

/**
 * 회사의 관심 키워드 (T-242, SRS LAW-33) — 제목에 이 낱말이 든 문서를 검토 항목으로 모은다.
 * 회사마다 30개까지. 모든 조회·수정에 tenantId 를 건다(다른 회사의 키워드는 404).
 */
@Injectable()
export class RegulatoryKeywordsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly match: RegulatoryMatchService,
  ) {}

  async list(tenantId: string): Promise<{ keywords: RegulatoryKeywordDto[]; max: number }> {
    const rows = await this.prisma.regulatoryWatchKeyword.findMany({
      where: { tenantId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, keyword: true, createdAt: true },
    });
    return { keywords: rows.map(toKeywordDto), max: MAX_WATCH_KEYWORDS };
  }

  /**
   * 키워드를 더하고 최근 90일 문서에 바로 맞춘다(알림 없음). `matched` 는 새로 만든 검토 항목 수.
   * 등록과 소급은 함께 커밋한다 — 소급이 실패하면 키워드도 남지 않아, 다시 눌렀을 때 '이미 있다'로 막히고 소급은 빠진 채 남지 않는다.
   * 상한·중복은 회사 열쇠를 잡은 뒤에 센다(동시에 눌러도 30개를 넘지 않는다)
   */
  async add(tenantId: string, userId: string, raw: string): Promise<{ keyword: RegulatoryKeywordDto; matched: number }> {
    const checked = checkKeyword(raw);
    // `=== false` — 이 패키지는 strictNullChecks 를 끄고 있어 `!checked.ok` 로는 갈래가 좁혀지지 않는다
    if (checked.ok === false) throw new BadRequestException(checked.message);
    return this.prisma.$transaction(
      async (tx) => {
        await lockTenantTrends(tx, tenantId);
        const existing = await tx.regulatoryWatchKeyword.findMany({ where: { tenantId }, select: { keyword: true, keywordKey: true } });
        const same = existing.find((k) => k.keywordKey === checked.keywordKey);
        if (same) {
          throw new ConflictException({
            statusCode: 409,
            error: 'Conflict',
            code: KEYWORD_DUPLICATE,
            message: `이미 등록한 관심 키워드입니다(${same.keyword}). 공백과 기호는 무시하고 견줍니다.`,
          });
        }
        if (existing.length >= MAX_WATCH_KEYWORDS) {
          throw new BadRequestException({
            statusCode: 400,
            error: 'Bad Request',
            code: KEYWORD_LIMIT,
            message: `관심 키워드는 ${MAX_WATCH_KEYWORDS}개까지 등록할 수 있습니다. 쓰지 않는 키워드를 지운 뒤 다시 등록해 주세요.`,
          });
        }
        const row = await tx.regulatoryWatchKeyword.create({
          data: { tenantId, keyword: checked.keyword, keywordKey: checked.keywordKey, createdBy: userId },
          select: { id: true, keyword: true, createdAt: true },
        });
        const { matched } = await this.match.backfillKeyword(tenantId, row.id, tx);
        return { keyword: toKeywordDto(row), matched };
      },
      { timeout: ADD_TX_TIMEOUT_MS },
    );
  }

  /** 키워드를 지운다 — 이 키워드로 이미 만든 검토 항목은 남는다(담당자가 보고 있을 수 있다) */
  async remove(tenantId: string, id: string): Promise<{ ok: true }> {
    // 주소의 id 에 저장할 수 없는 글자가 있으면 그런 키워드는 없다 — 쿼리에 실으면 DB 오류(500)가 된다
    if (UNSTORABLE.test(id)) throw new NotFoundException(KEYWORD_NOT_FOUND);
    await this.prisma.$transaction(async (tx) => {
      await lockTenantTrends(tx, tenantId);
      const { count } = await tx.regulatoryWatchKeyword.deleteMany({ where: { id, tenantId } });
      if (!count) throw new NotFoundException(KEYWORD_NOT_FOUND);
    });
    return { ok: true };
  }
}
