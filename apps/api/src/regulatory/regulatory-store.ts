import { randomUUID } from 'crypto';
import { Prisma, type RegulatoryIngestionRun } from '@prisma/client';
import { parseDateOnly } from '../common/date-only';
import type { PrismaService } from '../common/prisma/prisma.service';
import { DRAFT_COLUMNS, changedColumns, type DocumentDiff, type DocumentDraft, type DraftColumn, type StoredDocument } from './regulatory-diff';
import { IngestSourceError } from './regulatory-ingest.errors';
import type { RegulatorySourceCode } from './regulatory.types';

/**
 * 입법 동향 문서 읽기·쓰기 (T-241) — 비교는 `regulatory-diff.ts` 가 메모리에서 하고, 여기서는 그 결과만 쓴다.
 * 법률안이 2만 건을 넘는다. 건마다 upsert 하지 않는다 — 새 문서는 묶어 넣고, 바뀐 문서만 고친다.
 */

/** 한 번에 넣는 행 수 — 문서 한 행이 20여 칸이라 바인딩 수 상한(65,535)에 한참 못 미치게 */
const INSERT_CHUNK = 500;
/** `id IN (...)` 한 번의 id 수 */
const ID_CHUNK = 5000;
/** 처음 수집은 2만여 건을 한 트랜잭션에 넣는다 */
const SAVE_TX = { maxWait: 10_000, timeout: 5 * 60_000 };

function* chunks<T>(list: readonly T[], size: number): Generator<T[]> {
  for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size);
}

/** 그 원천의 저장된 문서(externalId → 비교에 쓰는 칸) */
export async function loadStored(prisma: PrismaService, source: RegulatorySourceCode): Promise<Map<string, StoredDocument>> {
  const rows = await prisma.regulatoryDocument.findMany({ where: { source }, select: { id: true, externalId: true, fingerprint: true, stage: true } });
  return new Map(rows.map((row) => [row.externalId, row]));
}

/** 받은 문서 → 문서 행의 칸. 날짜 문자열은 `@db.Date` 값으로 */
function documentColumns(draft: DocumentDraft, fingerprint: string) {
  return {
    docType: draft.docType,
    title: draft.title,
    lawName: draft.lawName,
    lawNameKey: draft.lawNameKey,
    externalLawId: draft.externalLawId,
    revisionType: draft.revisionType,
    stage: draft.stage,
    stageDate: parseDateOnly(draft.stageDate),
    result: draft.result,
    billNo: draft.billNo,
    proposerKind: draft.proposerKind,
    proposer: draft.proposer,
    committee: draft.committee,
    ministry: draft.ministry,
    lawType: draft.lawType,
    promulgationNo: draft.promulgationNo,
    proposedDate: parseDateOnly(draft.proposedDate),
    plenaryDate: parseDateOnly(draft.plenaryDate),
    promulgatedDate: parseDateOnly(draft.promulgatedDate),
    effectiveDate: parseDateOnly(draft.effectiveDate),
    fingerprint,
    payload: draft.payload ? (draft.payload as Prisma.InputJsonObject) : Prisma.DbNull,
  };
}

const BEFORE_SELECT = Object.fromEntries([['id', true], ...DRAFT_COLUMNS.map((column) => [column, true])]) as { id: true } & Record<DraftColumn, true>;

export interface SaveInput {
  runId: string;
  diff: DocumentDiff;
  /** 원천에서 받은 행 수 */
  fetched: number;
  detail: Record<string, unknown>;
}

/**
 * 비교 결과를 쓰고 실행 기록을 '성공'으로 닫는다 — 한 트랜잭션이다. 중간에 실패하면 문서·변경 기록·실행 기록이 모두 그대로다
 * (다음 실행이 같은 차이를 다시 본다).
 *
 * - 새 문서는 id 를 여기서 만들어 묶어 넣는다 — 변경 기록(new)이 그 id 를 가리킨다.
 * - 변경 기록(stage)의 앞뒤 값은 단계가 바뀐 문서의 저장된 행만 읽어 만든다.
 * - 값이 같은 문서는 마지막으로 본 때만 묶어 찍는다.
 */
export async function saveDiff(prisma: PrismaService, input: SaveInput): Promise<RegulatoryIngestionRun> {
  const { runId, diff } = input;
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const events: Prisma.RegulatoryChangeEventCreateManyInput[] = [];

    const creates = diff.creates.map((create) => ({ ...create, id: randomUUID() }));
    for (const chunk of chunks(creates, INSERT_CHUNK)) {
      await tx.regulatoryDocument.createMany({
        data: chunk.map(({ id, draft, fingerprint }) => ({ id, source: draft.source, externalId: draft.externalId, ...documentColumns(draft, fingerprint) })),
      });
    }
    for (const { id, draft, event } of creates) {
      if (event) events.push({ documentId: id, kind: 'new', toStage: draft.stage, runId });
    }

    const staged = diff.updates.filter((update) => update.fromStage !== null).map((update) => update.id);
    const before = new Map<string, Partial<Record<DraftColumn, unknown>>>();
    for (const ids of chunks(staged, ID_CHUNK)) {
      const rows = await tx.regulatoryDocument.findMany({ where: { id: { in: ids } }, select: BEFORE_SELECT });
      for (const row of rows) before.set(row.id, row);
    }
    for (const { id, draft, fingerprint, fromStage } of diff.updates) {
      if (fromStage !== null) {
        events.push({ documentId: id, kind: 'stage', fromStage, toStage: draft.stage, changes: changedColumns(before.get(id) ?? {}, draft), runId });
      }
      await tx.regulatoryDocument.update({ where: { id }, data: { ...documentColumns(draft, fingerprint), lastSeenAt: now, lastChangedAt: now } });
    }
    for (const chunk of chunks(events, INSERT_CHUNK)) await tx.regulatoryChangeEvent.createMany({ data: chunk });

    const updated = new Set(diff.updates.map((update) => update.id));
    for (const ids of chunks(diff.seenIds.filter((id) => !updated.has(id)), ID_CHUNK)) {
      await tx.regulatoryDocument.updateMany({ where: { id: { in: ids } }, data: { lastSeenAt: now } });
    }

    // 실행 기록도 같은 트랜잭션에서 닫는다 — '진행 중'이 아니면(오래 걸려 다른 실행이 중단으로 닫았다) 쓴 것까지 되돌린다
    const closed = await tx.regulatoryIngestionRun.updateMany({
      where: { id: runId, status: 'running' },
      data: {
        status: 'succeeded',
        finishedAt: new Date(),
        fetchedCount: input.fetched,
        newCount: creates.length,
        changedCount: diff.updates.length,
        eventCount: events.length,
        error: null,
        detail: input.detail as Prisma.InputJsonObject,
      },
    });
    if (closed.count !== 1) throw new IngestSourceError('failed', '실행이 중단으로 처리되어 저장하지 않았습니다.');
    return tx.regulatoryIngestionRun.findUniqueOrThrow({ where: { id: runId } });
  }, SAVE_TX);
}
