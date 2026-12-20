import type { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../common/prisma/prisma.service';
import { toDateOnlyString } from '../common/date-only';
import { labelFromNodeKey } from '../laws/law-rows';
import { versionPromulgation } from './amendment-reason';
import { candidateNotice, NOTICE_FAILED, versionGroups, withWholeVersions, writeTwice } from './amendment-notice-rules';
import { candidateShares, NOTICE_TX } from './amendment-recipients';
import { VERSION_ORDER, type PendingEvent } from './law-change-headsup';

/**
 * 동기화 끝 자동 생성의 후보 알림을 법령 판마다 한 번 (T-159, SRS LAW-6a ②) — 읽기와 쓰기. 규칙·문구는 amendment-notice-rules.ts.
 *
 * `AmendmentsService.processPendingEvents` 가 처리할 변경을 판으로 묶어 받고(`pendingEventGroups`), 판 하나를 도는 동안 회사마다
 * 새로 만든 후보를 모았다가(`addCreated`) 판을 다 돈 뒤 한 번에 알린다(`notifyVersionCandidates`). 그다음에 처리 표시를 찍는다.
 *
 * - 후보와 알림이 한 트랜잭션이 아니다. 후보는 변경마다 자기 트랜잭션으로 저장되고(generateForEvent), 알림은 그 뒤의 쓰기다.
 *   알림을 쓰지 못해도 후보는 남아 개정 후보 목록·대시보드 배너·배지에 보인다.
 * - 한 실행 안에서는 알림을 처리 표시보다 먼저 쓴다 — 그 실행이 표시를 찍은 변경은 알림을 이미 시도한 것이다. 실행 둘이 겹치면
 *   이 말이 성립하지 않는다(동기화는 실행 기록을 닫은 뒤에 이 처리를 하므로 수동 실행과 cron 이 겹칠 수 있다): 뒤 실행이 앞 실행이
 *   돌고 있는 판의 표시를 먼저 찍을 수 있고, 두 실행이 후보를 나눠 만들면 각자 자기 몫만 알려 한 판의 알림이 둘로 나뉜다.
 *   후보가 겹치거나 빠지지는 않는다. 닫으려면 실행 기록의 '끝남'을 이 처리 뒤로 옮기거나 발송 기록을 둬야 한다(후속).
 * - 판을 도는 중에 멈추지 않는다. 회사 찾기 읽기가 던지면 그 변경만 실패로 세고 나머지와 알림 쓰기를 잇고(processPendingEvents),
 *   후보 생성이 던질 때는 그 변경의 후보가 저장되지 않는다(amendment-reach.ts 의 existingCandidates) — 그래서 '후보는 있는데
 *   알림은 영영 없는' 일은 서버가 판을 도는 중에 죽을 때만 남는다(발송 기록이 있어야 닫힌다).
 * - 다시 처리해도 또 가지 않는다. 다음 실행은 이미 후보가 있는 조문을 건너뛰어(onlyNew) 새로 만든 것이 없다. 판의 일부가 실패해
 *   다음 실행에서 마저 만들면 그때 새로 만든 후보만 담은 알림이 한 번 더 간다 — 영영 안 가는 것보다 낫다(발송 기록이 없다).
 * - 확인 알림(T-240)과 따로 간다. 같은 판에 확정 연결과 추천 연결이 함께 있는 회사는 둘 다 받는다(제목 머리가 다르다).
 */

const PENDING_SELECT = { id: true, lawArticleId: true, lawVersionId: true } satisfies Prisma.LawChangeEventSelect;
export type PendingRow = PendingEvent & { lawArticleId: string | null };

/** 감지된 순서로, 같은 판 안에서는 법령 화면 순서로 — 확인 알림을 보내는 자리인 판의 첫 변경이 그 판에서 먼저 처리된다(T-240) */
const PENDING_ORDER = [{ detectedAt: 'asc' }, VERSION_ORDER] satisfies Prisma.LawChangeEventOrderByWithRelationInput[];

/**
 * 아직 처리하지 않은 변경을 상한만큼 읽어 판으로 묶는다. 상한을 채웠으면 마지막 판이 중간에서 잘렸을 수 있어, 묶음에 든 판의
 * 남은 변경을 마저 읽어 채운다(withWholeVersions) — 상한보다 큰 판도 처리 전 변경이 1,000개 이하면 끝까지. 그래서 돌려주는
 * 변경이 상한보다 많을 수 있다.
 */
export async function pendingEventGroups(prisma: PrismaService, limit: number): Promise<PendingRow[][]> {
  const where = { amendmentsProcessedAt: null };
  const batch = await prisma.lawChangeEvent.findMany({ where, orderBy: PENDING_ORDER, take: limit, select: PENDING_SELECT });
  const versionIds = [...new Set(batch.flatMap((e) => e.lawVersionId ?? []))];
  if (batch.length < limit || !versionIds.length) return versionGroups(batch);
  const pending = await prisma.lawChangeEvent.findMany({ where: { ...where, lawVersionId: { in: versionIds } }, orderBy: PENDING_ORDER, select: PENDING_SELECT });
  return versionGroups(withWholeVersions(batch, pending));
}

/** generateForEvent 가 돌려주는 새 후보에서 알림이 쓰는 칸 */
type Created = { articleId: string; reviewFlags: string[] };
/** 판 하나를 도는 동안 회사마다 모은 것 — 변경마다 그 변경으로 새로 만든 후보. 처리한 순서(법령 화면 순서)대로 쌓인다 */
export type CreatedByTenant = Map<string, Array<{ eventId: string; created: Created[] }>>;

export function addCreated(made: CreatedByTenant, tenantId: string, eventId: string, created: Created[]): void {
  const batches = made.get(tenantId);
  if (batches) batches.push({ eventId, created });
  else made.set(tenantId, [{ eventId, created }]);
}

const NOTICE_EVENT_SELECT = {
  id: true,
  lawId: true,
  nodeKey: true,
  lawEffectiveDate: true,
  law: { select: { lawName: true } },
  lawArticle: { select: { label: true } },
  lawVersion: { select: { lawType: true, promulgationNo: true, promulgatedDate: true, effectiveDate: true } },
} satisfies Prisma.LawChangeEventSelect;

/**
 * 한 회사의 알림을 쓴다 — 받는 사람을 읽는 일과 쓰는 일이 한 트랜잭션이다. 받는 사람마다 한 행, 자기 몫의 후보만 센다.
 * 받을 사람이 없으면(조문이 그 회사 것이 아니거나 검토 권한자가 없다) 아무것도 읽지 않고 끝낸다
 */
async function writeNotices(prisma: PrismaService, tenantId: string, batches: Array<{ eventId: string; created: Created[] }>): Promise<number> {
  const made = batches.flatMap((b) => b.created.map((c) => ({ eventId: b.eventId, articleId: c.articleId, reviewFlags: c.reviewFlags })));
  return prisma.$transaction(async (tx) => {
    const shares = await candidateShares(tx, tenantId, made);
    if (!shares.length) return 0;
    const eventIds = [...new Set(batches.map((b) => b.eventId))];
    const rows = await tx.lawChangeEvent.findMany({ where: { id: { in: eventIds } }, select: NOTICE_EVENT_SELECT });
    // 처리한 순서대로 — 한 묶음은 한 판(또는 판 없는 변경 하나)이라 법령과 판 표기는 어느 변경에서 읽어도 같다
    const rowOf = new Map(rows.map((e) => [e.id, e]));
    const events = eventIds.flatMap((id) => rowOf.get(id) ?? []);
    const head = events[0];
    if (!head) return 0;
    const version = head.lawVersion ? versionPromulgation(head.lawVersion) : '';
    const changes = events.map((e) => ({ eventId: e.id, label: e.lawArticle?.label ?? labelFromNodeKey(e.nodeKey) }));
    const data = shares.flatMap(({ userId, items }) => {
      const notice = candidateNotice({ lawId: head.lawId, lawName: head.law.lawName, version, lawEffectiveDate: head.lawEffectiveDate ? toDateOnlyString(head.lawEffectiveDate) : null, changes, items });
      return notice ? [{ tenantId, userId, kind: 'law_amendment', ...notice }] : [];
    });
    if (!data.length) return 0;
    const { count } = await tx.userNotification.createMany({ data });
    return count;
  }, NOTICE_TX);
}

const reasonOf = (err: unknown) => (err as Error)?.message ?? String(err);
/** 로그에 적을 변경 id — 변경이 많은 판은 앞의 몇 개와 나머지 수만(한 줄이 수십 KB 가 되지 않게) */
const LOGGED_EVENTS = 5;
const eventsText = (ids: string[]) => (ids.length > LOGGED_EVENTS ? `${ids.slice(0, LOGGED_EVENTS).join(',')} 외 ${ids.length - LOGGED_EVENTS}건` : ids.join(','));

/**
 * 판 하나를 다 돈 뒤 — 새 후보가 생긴 회사마다 알림을 쓴다. 한 회사가 실패해도 다른 회사는 쓴다. 돌려주는 값은 쓰지 못한 회사 수.
 *
 * 쓰기가 실패하면 그 자리에서 한 번 더 해 본다(writeTwice — 묶음 알림과 같은 방법). 확인 알림(T-240)은 실패하면 처리 표시를
 * 되돌려 다음 실행이 다시 보내지만, 후보 알림은 다음 실행이 되살릴 수 없다. 첫 실패는 경고로, 두 번 다 실패하면 오류로 남기고
 * 부른 쪽이 요약에 따로 센다(noticeFailed — 다시 처리되는 실패와 섞지 않는다). 후보는 이미 저장돼 있어 개정 후보 목록·배너·
 * 배지에는 보인다.
 */
export async function notifyVersionCandidates(prisma: PrismaService, made: CreatedByTenant, log: Pick<Logger, 'warn' | 'error'>): Promise<number> {
  let failed = 0;
  for (const [tenantId, batches] of made) {
    const where = `tenant ${tenantId}, events ${eventsText(batches.map((b) => b.eventId))}`;
    try {
      await writeTwice(
        () => writeNotices(prisma, tenantId, batches),
        (first) => log.warn(`개정 후보 알림 쓰기 실패 — 한 번 더 써 본다 · ${where}: ${reasonOf(first)}`),
      );
    } catch (err) {
      failed++;
      log.error(`${NOTICE_FAILED} — 후보는 만들었다 · ${where}: ${reasonOf(err)}`);
    }
  }
  return failed;
}
