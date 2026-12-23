import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type { Prisma, RegulatoryIngestionRun } from '@prisma/client';
import { todayDateOnly } from '../common/date-only';
import { PrismaService } from '../common/prisma/prisma.service';
import { LawGoKrService } from '../lawgokr/lawgokr.service';
import { AssemblyBillClient } from './assembly-bill.client';
import { collectAssemblyBills, collectMolegLaws } from './regulatory-collect';
import { diffDocuments } from './regulatory-diff';
import { IngestSourceError, UNEXPECTED_INGEST_ERROR, safeErrorText } from './regulatory-ingest.errors';
import { RegulatoryMatchService } from './regulatory-match.service';
import { SOURCE_LABEL, regressedCount, suspectDiff } from './regulatory-plausibility';
import { loadStored, saveDiff } from './regulatory-store';
import {
  REGULATORY_SOURCES,
  REGULATORY_SOURCE_INFO,
  REGULATORY_STALE_HOURS,
  type RegulatoryMatchResult,
  type RegulatoryRunDto,
  type RegulatoryRunResultDto,
  type RegulatoryRunStatus,
  type RegulatoryRunTrigger,
  type RegulatorySourceCode,
  type RegulatorySourceStatusDto,
} from './regulatory.types';

/** 이보다 오래 '진행 중'인 실행은 끝나지 못한 것으로 보고 닫는다(법령 동기화와 같은 값) — 영원히 다음 실행을 막지 않게 */
const STALE_RUN_MS = 30 * 60 * 1000;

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
  private readonly log = new Logger(RegulatoryIngestService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly match: RegulatoryMatchService,
    private readonly lawGoKr: LawGoKrService,
    private readonly assembly: AssemblyBillClient,
  ) {}

  /**
   * 수집 한 번 — `sources` 를 주지 않으면 모든 원천. 원천마다 실행 기록 한 행.
   *
   * 원천을 차례로 받는다. 하나가 실패해도(또는 인증값이 없어도) 그 실행만 그렇게 닫고 다음 원천으로 간다.
   * 끝에 회사별 맞추기를 부른다 — 이번에 만든 변경 기록이 없어도 부른다(지난 실행에서 맞추지 못한 기록이 남아 있을 수 있다).
   * 맞추기가 실패해도 수집 기록은 그대로 두고 `match: null` 로 돌려준다(변경 기록은 `matchedAt` 이 비어 다음 실행이 다시 본다).
   */
  async run(opts: { trigger: RegulatoryRunTrigger; sources?: RegulatorySourceCode[]; triggeredBy?: string }): Promise<RegulatoryRunResultDto> {
    const sources = REGULATORY_SOURCES.filter((source) => !opts.sources?.length || opts.sources.includes(source));
    const started = await this.start(sources, opts.trigger, opts.triggeredBy ?? null);
    const runs: RegulatoryRunDto[] = [];
    try {
      for (const run of started) runs.push(toRunDto(await this.ingest(run)));
    } catch (error) {
      // 실행 기록을 고치다 난 오류(DB 연결 등)다. 그대로 두면 이 실행과 아직 차례가 오지 않은 원천의 실행이 '진행 중'으로 남아
      // 그 원천의 수집을 30분 동안 막는다 — 닫아 두고 오류는 그대로 올린다
      this.log.error(`입법 동향 수집이 중간에 끊겼습니다: ${safeErrorText(error)}`);
      await this.abandon(started.slice(runs.length).map((run) => run.id));
      throw error;
    }

    let match: RegulatoryMatchResult | null = null;
    try {
      match = await this.match.processPendingEvents();
    } catch (error) {
      this.log.error(`입법 동향 회사별 맞추기 실패: ${safeErrorText(error)}`);
    }
    return { runs, match };
  }

  /**
   * 실행 기록을 만든다. 예약 실행과 화면의 수동 실행이 겹치면 같은 목록을 두 번 받고 같은 문서를 두 번 넣으려 한다 —
   * "진행 중 확인 → 생성"을 원천마다 한 줄로 세운다(법령 동기화와 같은 방식, 잠금 키는 원천마다 따로).
   * 청한 원천 가운데 하나라도 진행 중이면 아무것도 만들지 않고 409 다.
   */
  private start(sources: RegulatorySourceCode[], trigger: RegulatoryRunTrigger, triggeredBy: string | null): Promise<RegulatoryIngestionRun[]> {
    return this.prisma.$transaction(async (tx) => {
      // 잠금은 이 트랜잭션이 끝나면 풀린다. 늘 같은 순서로 잡아 서로 기다리다 멈추지 않게 한다
      for (const source of sources) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`regulatory-ingest:${source}`}))`;
      await tx.regulatoryIngestionRun.updateMany({
        where: { source: { in: sources }, status: 'running', startedAt: { lt: new Date(Date.now() - STALE_RUN_MS) } },
        data: { status: 'failed', finishedAt: new Date(), error: '중단됨 — 끝나지 않은 실행입니다(실행 중 프로세스가 종료된 것으로 보입니다).' },
      });
      const running = await tx.regulatoryIngestionRun.findFirst({ where: { source: { in: sources }, status: 'running' } });
      if (running) throw new ConflictException('입법 동향 수집이 이미 진행 중입니다. 끝난 뒤 다시 실행하세요.');
      const runs: RegulatoryIngestionRun[] = [];
      for (const source of sources) runs.push(await tx.regulatoryIngestionRun.create({ data: { source, trigger, triggeredBy } }));
      return runs;
    });
  }

  /** 원천 하나 — 끝까지 받고(여기까지 DB 에 쓰지 않는다), 저장된 문서와 견주고, 차이만 쓴다 */
  private async ingest(run: RegulatoryIngestionRun): Promise<RegulatoryIngestionRun> {
    const source = run.source as RegulatorySourceCode;
    // 앞 원천을 받는 동안 기다렸다 — 시작한 때를 지금으로 고친다(중단 판정 30분도 여기서부터 센다)
    const began = await this.prisma.regulatoryIngestionRun.updateMany({ where: { id: run.id, status: 'running' }, data: { startedAt: new Date() } });
    if (!began.count) return this.prisma.regulatoryIngestionRun.findUniqueOrThrow({ where: { id: run.id } });
    try {
      const today = todayDateOnly();
      const collected = source === 'assembly_bill' ? await collectAssemblyBills(this.assembly) : await collectMolegLaws(this.lawGoKr, today);
      const diff = diffDocuments(await loadStored(this.prisma, source), collected.drafts, today);
      // 저장된 단계보다 뒤로 가는 문서가 한꺼번에 나오면 원천의 형식이 바뀐 것이다 — 거짓 단계 변경 기록을 만들지 않게 쓰지 않는다
      const detail = { ...collected.detail, regressed: regressedCount(diff) };
      const suspect = suspectDiff(SOURCE_LABEL[source], diff);
      if (suspect) throw new IngestSourceError('failed', suspect, detail);
      return await saveDiff(this.prisma, { runId: run.id, diff, fetched: collected.fetched, detail });
    } catch (error) {
      const known = error instanceof IngestSourceError ? error : null;
      // 모르는 오류의 원문은 로그에만 — 실행 기록의 사유는 통합 관리 화면에 그대로 보인다
      // 인증값이 없어 받지 않은 것은 경고가 아니다(키를 넣기 전의 상태) — 날마다 cron 로그에 경고로 쌓이지 않게 한다
      if (known?.status === 'not_configured') this.log.log(`입법 동향 수집 [${source}] 설정 필요: ${known.message}`);
      else if (known) this.log.warn(`입법 동향 수집 실패 [${source}]: ${known.message}`);
      else this.log.error(`입법 동향 수집 실패 [${source}]: ${safeErrorText(error)}`);
      return this.close(run.id, known?.status ?? 'failed', known?.message ?? UNEXPECTED_INGEST_ERROR, known?.detail);
    }
  }

  /** 받지 못한 실행을 닫는다 — 이미 닫힌 실행(중단 처리)은 건드리지 않는다 */
  private async close(runId: string, status: 'failed' | 'not_configured', error: string, detail?: Record<string, unknown>): Promise<RegulatoryIngestionRun> {
    await this.prisma.regulatoryIngestionRun.updateMany({
      where: { id: runId, status: 'running' },
      data: { status, finishedAt: new Date(), error, ...(detail ? { detail: detail as Prisma.InputJsonObject } : {}) },
    });
    return this.prisma.regulatoryIngestionRun.findUniqueOrThrow({ where: { id: runId } });
  }

  /** 끝내지 못한 실행을 닫는다 — 아직 '진행 중'인 것만. 이것마저 실패하면 로그만 남긴다(30분 뒤 다음 실행이 중단으로 닫는다) */
  private async abandon(runIds: string[]): Promise<void> {
    try {
      await this.prisma.regulatoryIngestionRun.updateMany({
        where: { id: { in: runIds }, status: 'running' },
        data: { status: 'failed', finishedAt: new Date(), error: UNEXPECTED_INGEST_ERROR },
      });
    } catch (error) {
      this.log.error(`끊긴 입법 동향 수집의 실행 기록을 닫지 못했습니다: ${safeErrorText(error)}`);
    }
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
    return rows.map(toRunDto);
  }
}

function toRunDto(r: RegulatoryIngestionRun): RegulatoryRunDto {
  return {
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
  };
}
