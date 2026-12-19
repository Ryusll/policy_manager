import { Injectable } from '@nestjs/common';
import { todayDateOnly } from '../common/date-only';
import { PrismaService } from '../common/prisma/prisma.service';
import { RegulatoryIngestService } from './regulatory-ingest.service';
import { DOCUMENT_ROW_SELECT } from './regulatory-rows';
import { briefingCounts, documentPage } from './regulatory-summary';
import { toDocumentDto } from './regulatory-view';
import type { DocumentListQueryDto } from './regulatory.dto';
import type { RegulatoryDocumentListRow, RegulatorySummaryDto } from './regulatory.types';

const DEFAULT_PAGE_SIZE = 20;

/**
 * 입법 동향 화면의 읽기 (T-242, SRS LAW-34) — 최근 7일 요약과 전체 동향 목록.
 * 문서와 수집 상태는 회사 공용이고, 이 회사 것은 검토 항목 수·키워드 수·줄마다의 '이미 담음'뿐이다(모두 tenantId 로 건다).
 */
@Injectable()
export class RegulatoryTrendsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ingest: RegulatoryIngestService,
  ) {}

  async summary(tenantId: string): Promise<RegulatorySummaryDto> {
    const [briefing, sources, byState, keywords] = await Promise.all([
      briefingCounts(this.prisma, todayDateOnly()),
      this.ingest.status(),
      this.prisma.regulatoryReviewItem.groupBy({ by: ['state'], where: { tenantId, state: { in: ['open', 'reviewing'] } }, _count: { _all: true } }),
      this.prisma.regulatoryWatchKeyword.count({ where: { tenantId } }),
    ]);
    const countOf = (state: string) => byState.find((r) => r.state === state)?._count._all ?? 0;
    return { briefing, sources, items: { open: countOf('open'), reviewing: countOf('reviewing') }, keywords };
  }

  /** 전체 동향 — 기준 날짜 내림차순. `preset` 을 주면 요약 숫자와 같은 조건으로 거른다(`regulatory-summary.ts`) */
  async documents(tenantId: string, query: DocumentListQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const today = todayDateOnly();
    const { rows, total } = await documentPage(
      this.prisma,
      tenantId,
      { type: query.type, q: query.q, days: query.days, preset: query.preset },
      today,
      { offset: (page - 1) * limit, limit },
    );
    const found = rows.length
      ? await this.prisma.regulatoryDocument.findMany({ where: { id: { in: rows.map((r) => r.id) } }, select: DOCUMENT_ROW_SELECT })
      : [];
    const byId = new Map(found.map((d) => [d.id, d]));
    const documents: RegulatoryDocumentListRow[] = rows.flatMap((r) => {
      const doc = byId.get(r.id);
      return doc ? [{ ...toDocumentDto(doc, today), itemId: r.itemId }] : [];
    });
    return { documents, total, page, limit };
  }
}
