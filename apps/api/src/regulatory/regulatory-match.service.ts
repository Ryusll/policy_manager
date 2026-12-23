import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { todayDateOnly } from '../common/date-only';
import { PrismaService } from '../common/prisma/prisma.service';
import { lockTenantTrends } from './regulatory-lock';
import { applyTenantHits, notifyTenant, type TenantHit } from './regulatory-match-apply';
import { EVENT_BATCH, ROUND_BATCHES, collectHits, loadPendingRound, type PendingEvent } from './regulatory-match-pending';
import { keywordReasons, reasonsFor, tenantKeyword, toMatchDocument, type TenantRules } from './regulatory-match-rules';
import { recentDocuments } from './regulatory-summary';
import { loadTenantRules } from './regulatory-tenant-rules';
import { KEYWORD_BACKFILL_DAYS, type RegulatoryMatchResult } from './regulatory.types';

/**
 * 한 번의 호출이 도는 차례 수 — 차례마다 변경 기록을 2만 건(`ROUND_BATCHES` 묶음)까지 읽으니 호출 하나가 20만 건까지 본다.
 * 넘는 것은 다음 실행이 본다(끝없이 돌지 않게, 그리고 회사별 결과를 메모리에 들고 가는 양을 묶어 두게)
 */
const MAX_ROUNDS = 10;
/** 맞추기가 회사 열쇠를 기다리는 한도 — 넘으면 그 회사는 실패로 두고 다음 실행이 다시 본다 */
const MATCH_LOCK_WAIT_MS = 10_000;
/** 회사 하나의 쓰기 트랜잭션 제한 — 처음 수집 뒤에는 한 회사에 닿는 문서가 수천 건일 수 있다 */
const TENANT_TX_TIMEOUT_MS = 60_000;

/** 이번 호출에서 회사 하나에 일어난 일 — 변경 기록을 여러 차례로 나눠 읽어도 알림은 이것을 합쳐 한 건으로 쓴다 */
interface TenantTally {
  /** 새로 만든 항목의 문서 */
  created: TenantHit['doc'][];
  /** 단계가 바뀐 문서(문서 id → 문서) — 같은 문서의 변경이 두 차례에 나뉘어 읽혀도 한 번만 센다 */
  stageChanged: Map<string, TenantHit['doc']>;
  /** 이번 호출이 이 회사에 남긴 알림의 id */
  noticeIds: string[];
}

/**
 * 실패 까닭 한 줄 — Prisma 오류 문구는 빈 줄로 시작해 코드 조각이 여러 줄 이어지고 DB 가 준 까닭은 마지막 줄에 있다.
 * 그 줄만 길이를 잘라 남긴다(쿼리·코드 조각이 로그에 길게 남지 않게)
 */
const failureLine = (err: unknown): string => {
  const lines = String((err as Error)?.message ?? err)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return (lines.pop() ?? '알 수 없는 오류').slice(0, 200);
};

const chunk = <T>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

/**
 * 입법 동향 회사별 맞추기 (T-242, SRS LAW-33·NOTIFY-4) — 아직 맞추지 않은 변경 기록(`matchedAt` 이 빈 것)을
 * 회사마다 연결·언급한 법령과 관심 키워드에 맞춰 검토 항목을 만들고, 회사마다 알림 한 건으로 묶어 보낸다.
 *
 * 검토 항목은 알림과 목록일 뿐이다 — 규정을 바꾸거나 개정 후보를 만들지 않는다(ADR-0030).
 */
@Injectable()
export class RegulatoryMatchService {
  private readonly log = new Logger(RegulatoryMatchService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 수집 끝에 부른다 — 한 회사가 실패해도 다른 회사는 진행하고, 실패한 회사에 닿는 변경 기록은 다음 실행이 다시 본다.
   *
   * 다시 돌려도 결과가 같다: 회사마다 열쇠를 잡은 트랜잭션 안에서 항목을 다시 읽어 '새 항목인가', '이 단계 변경을 이미 다뤘는가'를
   * 판단하고, 그 쓰기와 알림을 함께 커밋한다. 그래서 겹친 실행(수집 끝 + 통합 관리자의 다시 맞추기)이나 실패 뒤 재실행이 같은 변경을
   * 두 번 세지 않는다. 변경 기록과 규칙은 한 번에 읽어 메모리에서 맞춘다 — 쿼리 수가 회사 수 × 변경 기록 수로 불지 않는다.
   *
   * 변경 기록이 한 차례분(2만 건)을 넘으면 같은 호출이 그 뒤를 이어 읽는다(`loadPendingRound`). 실패한 회사에 닿아 남긴 기록이
   * 앞을 채우고 있어도 그 뒤에 감지된 기록까지 간다. 한 번 실패한 회사는 이 호출의 남은 차례에서 건너뛴다
   */
  async processPendingEvents(): Promise<RegulatoryMatchResult> {
    const result: RegulatoryMatchResult = { events: 0, tenants: 0, items: 0, notified: 0, failed: 0 };
    const tallies = new Map<string, TenantTally>();
    const failedTenants = new Set<string>();
    let rules: Map<string, TenantRules> | null = null;
    let after: PendingEvent | null = null;

    for (let round = 1; ; round += 1) {
      const pending = await loadPendingRound(this.prisma, after);
      if (!pending.events.length) break;
      result.events += pending.events.length;
      // 회사 경계를 넘는 조회지만 사용자에게 돌려주지 않는 시스템 처리다 — 쓰기는 아래에서 회사마다 그 회사 조건으로 한다
      rules ??= await loadTenantRules(this.prisma);
      const hitsByTenant = await collectHits(this.prisma, pending, rules);

      const failedDocs = new Set<string>();
      for (const [tenantId, hits] of hitsByTenant) {
        if (!failedTenants.has(tenantId)) {
          try {
            result.items += await this.applyRound(tenantId, hits, tallies);
            continue;
          } catch (err) {
            failedTenants.add(tenantId);
            this.log.warn(`입법 동향 맞추기 실패 — tenant ${tenantId}: ${failureLine(err)}`);
          }
        }
        // 실패한 회사에 닿는 문서의 변경 기록은 표시하지 않는다 — 다음 실행이 다시 본다(이미 반영한 회사는 위 판단으로 다시 세지 않는다)
        for (const h of hits) failedDocs.add(h.doc.id);
      }
      await this.markMatched(pending.events.filter((e) => !failedDocs.has(e.documentId)).map((e) => e.id));

      if (!pending.full) break;
      if (round >= MAX_ROUNDS) {
        this.log.warn(`입법 동향 맞추기 — 변경 기록 ${result.events}건(${MAX_ROUNDS * ROUND_BATCHES * EVENT_BATCH}건 상한)을 읽고 멈췄다. 남은 기록은 다음 실행이 본다`);
        break;
      }
      after = pending.events[pending.events.length - 1];
    }

    for (const tally of tallies.values()) {
      if (tally.created.length || tally.stageChanged.size) result.tenants += 1;
      result.notified += tally.noticeIds.length;
    }
    result.failed = failedTenants.size;
    return result;
  }

  /**
   * 한 회사의 한 차례분 — 항목 쓰기와 알림을 한 트랜잭션에 넣는다. 새로 만든 항목 수를 돌려준다.
   *
   * 앞 차례에 이 회사에 이미 알림을 보냈으면 지우고 지금까지를 합친 한 건으로 다시 쓴다(NOTIFY-4 — 한 번의 호출에 회사마다 한 건).
   * 합친 결과는 커밋된 뒤에만 `tallies` 에 적는다 — 이 차례가 실패하면 앞 차례까지의 항목과 알림이 그대로 남는다
   */
  private async applyRound(tenantId: string, hits: TenantHit[], tallies: Map<string, TenantTally>): Promise<number> {
    const before: TenantTally = tallies.get(tenantId) ?? { created: [], stageChanged: new Map(), noticeIds: [] };
    const { tally, createdNow } = await this.prisma.$transaction(
      async (tx) => {
        await lockTenantTrends(tx, tenantId, MATCH_LOCK_WAIT_MS);
        const applied = await applyTenantHits(tx, tenantId, hits);
        const stageChanged = new Map(before.stageChanged);
        for (const doc of applied.stageChanged) stageChanged.set(doc.id, doc);
        const created = applied.created.length ? [...before.created, ...applied.created] : before.created;
        // 이 차례에 새로 센 것이 없으면(같은 문서의 단계 변경을 앞 차례가 이미 셌으면) 알림을 다시 쓰지 않는다
        const grew = applied.created.length > 0 || stageChanged.size > before.stageChanged.size;
        const noticeIds = grew
          ? await notifyTenant(tx, tenantId, { created, stageChanged: [...stageChanged.values()] }, before.noticeIds)
          : before.noticeIds;
        return { tally: { created, stageChanged, noticeIds }, createdNow: applied.created.length };
      },
      { timeout: TENANT_TX_TIMEOUT_MS, maxWait: MATCH_LOCK_WAIT_MS },
    );
    tallies.set(tenantId, tally);
    return createdNow;
  }

  private async markMatched(eventIds: string[]): Promise<void> {
    const matchedAt = new Date();
    for (const ids of chunk(eventIds, EVENT_BATCH)) {
      await this.prisma.regulatoryChangeEvent.updateMany({ where: { id: { in: ids }, matchedAt: null }, data: { matchedAt } });
    }
  }

  /**
   * 키워드를 더한 직후 — 최근 90일 문서에 그 키워드를 맞춰 검토 항목을 만든다(알림 없음). 새로 만든 항목 수를 돌려준다.
   * 키워드로 닿은 문서가 이 회사가 연결·언급한 법령의 것이면 그 까닭도 함께 적는다(제안 검토가 '개정 검토'로 맞게 나온다).
   * 폐기된 법률안과 '해당 없음'으로 둔 항목은 건드리지 않는다. `tx` 를 주면 그 트랜잭션에서 돈다(키워드 등록과 함께 커밋)
   */
  async backfillKeyword(tenantId: string, keywordId: string, tx?: Prisma.TransactionClient): Promise<{ matched: number }> {
    const run = async (db: Prisma.TransactionClient) => {
      await lockTenantTrends(db, tenantId);
      const row = await db.regulatoryWatchKeyword.findFirst({ where: { id: keywordId, tenantId }, select: { keyword: true } });
      if (!row) throw new NotFoundException('관심 키워드를 찾을 수 없습니다.');
      const keyword = tenantKeyword(row.keyword);
      const reached = (await recentDocuments(db, todayDateOnly(), KEYWORD_BACKFILL_DAYS))
        .map((doc) => ({ doc, forMatch: toMatchDocument(doc) }))
        .filter((d) => keywordReasons(d.forMatch, [keyword]).length > 0);
      if (!reached.length) return { matched: 0 };
      const laws = (await loadTenantRules(db, tenantId)).get(tenantId)?.laws ?? [];
      const hits = reached.map((d) => ({ doc: d.doc, reasons: reasonsFor(d.forMatch, { laws, keywords: [keyword] }), stageEventTimes: [] }));
      const outcome = await applyTenantHits(db, tenantId, hits);
      return { matched: outcome.created.length };
    };
    return tx ? run(tx) : this.prisma.$transaction(run, { timeout: TENANT_TX_TIMEOUT_MS });
  }
}
