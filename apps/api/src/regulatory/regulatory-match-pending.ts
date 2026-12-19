import type { Prisma } from '@prisma/client';
import type { TenantHit } from './regulatory-match-apply';
import { reasonsFor, toMatchDocument, type TenantRules } from './regulatory-match-rules';

/**
 * 맞추기가 읽는 변경 기록과 그 문서 (T-242) — 아직 맞추지 않은 기록(`matchedAt` 이 빈 것)을 차례로 나눠 읽고,
 * 문서마다 닿는 회사를 메모리에서 찾는다. 쓰기는 하지 않는다(`regulatory-match.service.ts` 가 회사마다 한다).
 */

/** 변경 기록을 한 번에 읽는 수 */
export const EVENT_BATCH = 1000;
/** 한 차례에 읽는 묶음 수 — 메모리에 올리는 변경 기록과 문서를 2만 건으로 묶는다 */
export const ROUND_BATCHES = 20;
/** 담아 둔 회사를 찾는 쿼리 하나에 싣는 문서 수 */
const HOLDER_LOOKUP_DOCS = 10_000;

const PENDING_DOC_SELECT = {
  id: true,
  docType: true,
  title: true,
  lawNameKey: true,
  externalLawId: true,
  revisionType: true,
  stage: true,
  effectiveDate: true,
} satisfies Prisma.RegulatoryDocumentSelect;

export type PendingDocument = Prisma.RegulatoryDocumentGetPayload<{ select: typeof PENDING_DOC_SELECT }>;

export interface PendingEvent {
  id: string;
  kind: string;
  detectedAt: Date;
  documentId: string;
}

export interface PendingRound {
  /** 오래된 것부터(감지 시각, id 순) */
  events: PendingEvent[];
  docs: Map<string, PendingDocument>;
  /** 이 차례가 가득 찼다 — 뒤에 변경 기록이 더 있을 수 있다 */
  full: boolean;
}

type Db = Pick<Prisma.TransactionClient, 'regulatoryChangeEvent' | 'regulatoryDocument' | '$queryRaw'>;

const chunk = <T>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

/**
 * 맞추지 않은 변경 기록 한 차례분 — `after` 다음부터 오래된 순서로 묶음마다 읽고, 묶음마다 그 문서들을 한 번에 읽는다.
 *
 * `after` 는 같은 호출의 앞 차례가 마지막으로 읽은 기록이다. 실패한 회사 때문에 표시하지 못하고 남긴 기록을 다시 읽지 않고
 * 그 뒤로 이어 간다 — 차례마다 가장 오래된 것부터 읽으면, 남은 기록이 한 차례분을 채우는 순간 그 뒤의 기록은 어느 회사 것이든
 * 영영 읽히지 않는다. 감지 시각이 같은 기록은 id 순으로 잇는다
 */
export async function loadPendingRound(db: Db, after: PendingEvent | null): Promise<PendingRound> {
  const events: PendingEvent[] = [];
  const docs = new Map<string, PendingDocument>();
  let last = after;
  for (let batch = 0; batch < ROUND_BATCHES; batch += 1) {
    const rows: PendingEvent[] = await db.regulatoryChangeEvent.findMany({
      where: {
        matchedAt: null,
        ...(last ? { OR: [{ detectedAt: { gt: last.detectedAt } }, { detectedAt: last.detectedAt, id: { gt: last.id } }] } : {}),
      },
      orderBy: [{ detectedAt: 'asc' }, { id: 'asc' }],
      take: EVENT_BATCH,
      select: { id: true, kind: true, detectedAt: true, documentId: true },
    });
    for (const r of rows) events.push(r);
    const need = [...new Set(rows.map((r) => r.documentId))].filter((id) => !docs.has(id));
    if (need.length) {
      const found = await db.regulatoryDocument.findMany({ where: { id: { in: need } }, select: PENDING_DOC_SELECT });
      for (const d of found) docs.set(d.id, d);
    }
    if (rows.length < EVENT_BATCH) return { events, docs, full: false };
    last = rows[rows.length - 1];
  }
  return { events, docs, full: true };
}

/**
 * 문서마다 닿는 회사를 메모리에서 찾는다 — 규칙(연결·언급한 법령, 키워드)에 닿는 회사와,
 * 단계가 바뀐 문서를 이미 담아 둔 회사(직접 담았거나 키워드를 지운 뒤에도 항목은 남는다).
 *
 * 담아 둔 회사는 문서 id 묶음을 배열 값 하나로 넘겨 한 번에 찾는다. 회사 경계를 넘는 조회지만 사용자에게 돌려주지 않는
 * 시스템 처리이고, 찾은 회사 id 는 그 회사의 트랜잭션에서 그 회사 조건으로 다시 읽는 데에만 쓴다
 */
export async function collectHits(db: Db, round: PendingRound, rules: Map<string, TenantRules>): Promise<Map<string, TenantHit[]>> {
  const stageTimes = new Map<string, Date[]>();
  for (const e of round.events) {
    if (e.kind !== 'stage') continue;
    const list = stageTimes.get(e.documentId);
    if (list) list.push(e.detectedAt);
    else stageTimes.set(e.documentId, [e.detectedAt]);
  }
  const holders = new Map<string, string[]>();
  for (const ids of chunk([...stageTimes.keys()], HOLDER_LOOKUP_DOCS)) {
    const items = await db.$queryRaw<{ tenantId: string; documentId: string }[]>`
      SELECT i.tenant_id AS "tenantId", i.document_id AS "documentId"
      FROM unnest(${ids}::text[]) AS wanted(document_id)
      JOIN regulatory_review_items i ON i.document_id = wanted.document_id`;
    for (const i of items) {
      const list = holders.get(i.documentId);
      if (list) list.push(i.tenantId);
      else holders.set(i.documentId, [i.tenantId]);
    }
  }

  const hitsByTenant = new Map<string, TenantHit[]>();
  const add = (tenantId: string, hit: TenantHit) => {
    const list = hitsByTenant.get(tenantId);
    if (list) list.push(hit);
    else hitsByTenant.set(tenantId, [hit]);
  };
  for (const doc of round.docs.values()) {
    const forMatch = toMatchDocument(doc);
    const stageEventTimes = stageTimes.get(doc.id) ?? [];
    const reached = new Set<string>();
    for (const [tenantId, r] of rules) {
      const reasons = reasonsFor(forMatch, r);
      if (!reasons.length) continue;
      reached.add(tenantId);
      add(tenantId, { doc, reasons, stageEventTimes });
    }
    for (const tenantId of holders.get(doc.id) ?? []) {
      if (!reached.has(tenantId)) add(tenantId, { doc, reasons: [], stageEventTimes });
    }
  }
  return hitsByTenant;
}
