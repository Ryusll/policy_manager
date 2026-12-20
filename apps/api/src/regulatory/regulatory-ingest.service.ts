import { Injectable } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { RegulatoryMatchService } from './regulatory-match.service';
import {
  REGULATORY_SOURCES,
  REGULATORY_SOURCE_INFO,
  REGULATORY_STALE_HOURS,
  type RegulatoryRunDto,
  type RegulatoryRunResultDto,
  type RegulatoryRunStatus,
  type RegulatoryRunTrigger,
  type RegulatorySourceCode,
  type RegulatorySourceStatusDto,
} from './regulatory.types';

/** 원천마다 수집에 필요한 인증값이 서버에 있는가 — 값 자체는 어디에도 내보내지 않는다 */
export function sourceConfigured(source: RegulatorySourceCode): boolean {
  if (source === 'assembly_bill') return Boolean(process.env.ASSEMBLY_OPEN_API_KEY?.trim());
  return Boolean(process.env.LAW_GO_KR_OC?.trim());
}

/**
 * 입법 동향 수집 (T-241, SRS LAW-31, ADR-0030) — 원천(국회 법률안·법제처 공포 법령)마다 받아 저장한 값과 비교하고,
 * 새 문서와 단계 변화를 변경 기록으로 남긴다. 끝에 회사별 맞추기(`RegulatoryMatchService`)를 부른다.
 *
 * 예약 실행은 서버 cron 이 CLI(`regulatory.cli.ts`)를 부른다 — 법령 동기화(`laws/law-sync.service.ts`)와 같은 관례.
 */
@Injectable()
export class RegulatoryIngestService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly match: RegulatoryMatchService,
  ) {}

  /** 수집 한 번 — `sources` 를 주지 않으면 모든 원천. 원천마다 실행 기록 한 행 */
  async run(_opts: { trigger: RegulatoryRunTrigger; sources?: RegulatorySourceCode[]; triggeredBy?: string }): Promise<RegulatoryRunResultDto> {
    throw new Error('T-241 구현 전');
  }

  /** 원천별 상태 — 설정 여부, 마지막 성공, 36시간 경고, 문서 수. 고객 화면 요약과 통합 관리 패널이 함께 읽는다 */
  async status(): Promise<RegulatorySourceStatusDto[]> {
    const [lastSuccess, counts] = await Promise.all([
      this.prisma.regulatoryIngestionRun.groupBy({
        by: ['source'],
        where: { status: 'succeeded' },
        _max: { finishedAt: true },
      }),
      this.prisma.regulatoryDocument.groupBy({ by: ['source'], _count: { _all: true } }),
    ]);
    const staleBefore = Date.now() - REGULATORY_STALE_HOURS * 3600 * 1000;
    return REGULATORY_SOURCES.map((code) => {
      const info = REGULATORY_SOURCE_INFO[code];
      const last = lastSuccess.find((r) => r.source === code)?._max.finishedAt ?? null;
      return {
        code,
        name: info.name,
        attribution: info.attribution,
        configured: sourceConfigured(code),
        lastSuccessAt: last ? last.toISOString() : null,
        // 성공한 적이 없으면 경고하지 않는다 — 새 설치·인증키 발급 전의 잘못된 경고를 내지 않는다
        stale: last ? last.getTime() < staleBefore : false,
        documents: counts.find((r) => r.source === code)?._count._all ?? 0,
      };
    });
  }

  /** 실행 이력(최근 순) */
  async listRuns(limit = 20): Promise<RegulatoryRunDto[]> {
    const rows = await this.prisma.regulatoryIngestionRun.findMany({
      orderBy: { startedAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
    });
    return rows.map((r) => ({
      id: r.id,
      source: r.source as RegulatorySourceCode,
      trigger: r.trigger as RegulatoryRunTrigger,
      status: r.status as RegulatoryRunStatus,
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      fetchedCount: r.fetchedCount,
      newCount: r.newCount,
      changedCount: r.changedCount,
      eventCount: r.eventCount,
      error: r.error,
    }));
  }
}
