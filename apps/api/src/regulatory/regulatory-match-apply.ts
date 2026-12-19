import { randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import { amendmentRecipients } from '../amendments/amendment-notify';
import { isDiscardedBill, mergeReasons, newStageChangeAt, suggestedActionFor } from './regulatory-match-rules';
import { TREND_NOTICE_KIND, trendNotice, type NoticeDocument } from './regulatory-notice';
import type { MatchReason } from './regulatory.types';

/**
 * 한 회사의 검토 항목 쓰기와 알림 (T-242) — 수집 끝 맞추기와 키워드 소급이 함께 쓴다.
 * 부르는 쪽이 회사 열쇠(`lockTenantTrends`)를 잡은 트랜잭션을 넘긴다: 여기서 읽은 항목 상태로 판단하고 같은 트랜잭션에 쓴다.
 */

type Tx = Prisma.TransactionClient;

/** 이 회사에 닿은 문서 한 건 */
export interface TenantHit {
  doc: NoticeDocument & { id: string; revisionType: string | null };
  /** 닿은 까닭 — 비어 있으면 이미 있는 항목의 단계 변경만 본다(지금은 규칙에 닿지 않지만 담아 둔 문서) */
  reasons: MatchReason[];
  /** 이 문서의 단계 변경 기록이 감지된 때 */
  stageEventTimes: Date[];
}

export interface ApplyOutcome {
  /** 새로 만든 항목의 문서 */
  created: TenantHit['doc'][];
  /** 확인 전·검토 중 항목 가운데 단계가 바뀐 문서 — 알림에 센다 */
  stageChanged: TenantHit['doc'][];
}

/** 쿼리 하나에 싣는 항목 수 */
const ROWS_PER_QUERY = 1000;
const CREATE_ROWS_PER_QUERY = 500;

const chunk = <T>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

interface ExistingItem {
  id: string;
  documentId: string;
  state: string;
  matchReasons: Prisma.JsonValue;
  suggestedAction: string;
  stageChangedAt: Date | null;
  stageSeenAt: Date | null;
  createdAt: Date;
}

/** 있는 항목 하나에 쓸 것 — 빈 문자열은 '그대로 둔다' */
interface ItemChange {
  id: string;
  /** 합친 까닭(JSON 글자) */
  reasons: string;
  action: string;
  /** 새로 찍을 단계 변경의 감지 시각(UTC, 시간대 표기 없이) */
  stageAt: string;
}

/**
 * 이 회사가 이미 담아 둔 항목을 문서 id 로 찾는다 — id 묶음을 배열 값 하나로 넘겨 (회사, 문서) 유일 인덱스를 문서마다 짚는다.
 * `document_id IN (값 1,000개)` 로 읽으면 항목이 많은 회사에서는 항목마다 1,000개와 견주게 되어, 바뀐 것이 없는 재실행이
 * 새로 만드는 실행보다 느렸다
 */
async function existingItems(tx: Tx, tenantId: string, documentIds: string[]): Promise<Map<string, ExistingItem>> {
  const found = new Map<string, ExistingItem>();
  for (const ids of chunk(documentIds, ROWS_PER_QUERY)) {
    const rows = await tx.$queryRaw<ExistingItem[]>`
      SELECT i.id, i.document_id AS "documentId", i.state, i.match_reasons AS "matchReasons", i.suggested_action AS "suggestedAction",
             i.stage_changed_at AS "stageChangedAt", i.stage_seen_at AS "stageSeenAt", i.created_at AS "createdAt"
      FROM unnest(${ids}::text[]) AS wanted(document_id)
      JOIN regulatory_review_items i ON i.tenant_id = ${tenantId} AND i.document_id = wanted.document_id`;
    for (const r of rows) found.set(r.documentId, r);
  }
  return found;
}

/** 시간대 없는 timestamp 로 읽힐 글자 — DB 에 저장된 값과 같은 기준(UTC)이라 세션 시간대에 따라 밀리지 않는다 */
const utcText = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '');

/**
 * 있는 항목들을 쿼리 하나로 고친다 — 까닭·제안 검토·단계 표시. 항목마다 UPDATE 를 보내면 단계가 한꺼번에 바뀐 날
 * (국회 임기 끝의 일괄 폐기) 항목이 많은 회사의 쓰기가 트랜잭션 제한을 넘는다.
 * `updated_at` 은 올리지 않는다 — 사람이 고친 때를 가리키는 칸이다. 단계 표시(`stage_changed_at`)와 다룬 때(`stage_seen_at`)는 함께 쓴다
 */
async function writeChanges(tx: Tx, tenantId: string, rows: ItemChange[]): Promise<void> {
  await tx.$executeRaw`
    UPDATE regulatory_review_items i
    SET match_reasons = COALESCE(NULLIF(v.reasons, '')::jsonb, i.match_reasons),
        suggested_action = v.action,
        stage_changed_at = COALESCE(NULLIF(v.stage_at, '')::timestamp(3), i.stage_changed_at),
        stage_seen_at = COALESCE(NULLIF(v.stage_at, '')::timestamp(3), i.stage_seen_at)
    FROM unnest(${rows.map((r) => r.id)}::text[], ${rows.map((r) => r.reasons)}::text[], ${rows.map((r) => r.action)}::text[],
                ${rows.map((r) => r.stageAt)}::text[]) AS v(id, reasons, action, stage_at)
    WHERE i.id = v.id AND i.tenant_id = ${tenantId}`;
}

/**
 * 닿은 문서를 검토 항목에 반영한다.
 * - 항목이 없으면 만든다. 까닭이 없거나 폐기된 법률안이면 만들지 않는다.
 * - '해당 없음'으로 둔 항목은 건드리지 않는다 — 담당자가 내린 판단을 맞추기가 되살리지 않는다.
 * - 있는 항목은 까닭을 합치고, 단계 변경 기록이 항목의 기준 시각보다 뒤면 `stageChangedAt` 과 `stageSeenAt` 을 찍는다(`newStageChangeAt`).
 *   알림에는 확인 전·검토 중 항목의 단계 변경만 센다(검토 완료 항목은 표시만 한다).
 */
export async function applyTenantHits(tx: Tx, tenantId: string, hits: TenantHit[]): Promise<ApplyOutcome> {
  const existing = await existingItems(tx, tenantId, hits.map((h) => h.doc.id));

  const outcome: ApplyOutcome = { created: [], stageChanged: [] };
  const toCreate: Prisma.RegulatoryReviewItemCreateManyInput[] = [];
  const changes: ItemChange[] = [];
  for (const hit of hits) {
    const item = existing.get(hit.doc.id);
    if (!item) {
      if (!hit.reasons.length || isDiscardedBill(hit.doc)) continue;
      toCreate.push({
        tenantId,
        documentId: hit.doc.id,
        matchReasons: hit.reasons as unknown as Prisma.InputJsonValue,
        suggestedAction: suggestedActionFor(hit.reasons, hit.doc.revisionType),
        state: 'open',
      });
      outcome.created.push(hit.doc);
      continue;
    }
    if (item.state === 'dismissed') continue;
    const merged = mergeReasons(item.matchReasons, hit.reasons);
    const action = suggestedActionFor(merged.reasons, hit.doc.revisionType);
    const stageAt = newStageChangeAt(item, hit.stageEventTimes);
    if (!merged.changed && action === item.suggestedAction && !stageAt) continue;
    changes.push({ id: item.id, reasons: merged.changed ? JSON.stringify(merged.reasons) : '', action, stageAt: stageAt ? utcText(stageAt) : '' });
    if (stageAt && (item.state === 'open' || item.state === 'reviewing')) outcome.stageChanged.push(hit.doc);
  }
  for (const rows of chunk(toCreate, CREATE_ROWS_PER_QUERY)) await tx.regulatoryReviewItem.createMany({ data: rows });
  for (const rows of chunk(changes, ROWS_PER_QUERY)) await writeChanges(tx, tenantId, rows);
  return outcome;
}

/**
 * 회사에 알림 한 건(SRS NOTIFY-4) — 새 항목도 단계 변경도 없으면 보내지 않는다. 받는 사람은 개정 후보 알림과 같은 규칙
 * (관리자·편집자 — 열람자는 입법 동향 화면을 열 수 없다). 항목 쓰기와 같은 트랜잭션에 쓴다: 한쪽만 남으면 다음 실행이
 * 같은 변경을 다시 세거나(알림 두 번) 알림 없이 지나간다.
 *
 * `replaces` 는 같은 호출의 앞 차례에 이 회사에 보낸 알림의 id 다 — 지우고, 지금까지를 합친 내용(`outcome`)으로 다시 쓴다.
 * 변경 기록이 많아 여러 차례로 나눠 읽어도 회사는 한 번의 호출에 알림 한 건만 받는다. 남은 알림의 id 를 돌려준다
 */
export async function notifyTenant(tx: Tx, tenantId: string, outcome: ApplyOutcome, replaces: string[] = []): Promise<string[]> {
  const notice = trendNotice(outcome);
  if (!notice) return replaces;
  const users = await amendmentRecipients(tx, tenantId);
  if (!users.length) return replaces;
  if (replaces.length) await tx.userNotification.deleteMany({ where: { id: { in: replaces }, tenantId, kind: TREND_NOTICE_KIND } });
  const rows = users.map((userId) => ({ id: randomUUID(), tenantId, userId, kind: TREND_NOTICE_KIND, ...notice }));
  await tx.userNotification.createMany({ data: rows });
  return rows.map((r) => r.id);
}
