import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../common/prisma/prisma.service';
import { ARTICLE_ORDER, formatArticleRowHeading } from '../common/article-label';
import { toDateOnlyString } from '../common/date-only';
import { groupImpactArticles, reachOfEvents, tenantsLinkedTo } from '../law-changes/law-link-reach';
import { amendmentRecipients } from './amendment-notify';
import { promulgation } from './amendment-reason';
import { HEADSUP_NAMED, headsUpNotice, headsUpTarget } from './law-change-headsup-rules';

/**
 * 확정 전 연결이 걸린 법령 개정 알림 (T-240, SRS LAW-30) — 읽기와 쓰기. 세는 규칙·문구는 law-change-headsup-rules.ts.
 *
 * 동기화 끝의 이벤트 처리(`AmendmentsService.processPendingEvents`)가 이벤트 하나를 성공으로 끝낼 때 `markProcessed` 를 부른다.
 * 처리 표시를 찍는 일과 알림을 만드는 일이 여기 한곳에 있다:
 *
 * - 회사·법령 판마다 1건. 조항 30개가 바뀐 판에 30건이 가지 않게, 그 판의 첫 변경을 처리할 때만 보내고 수는 그 판의
 *   모든 변경으로 센다. 언급(law_mentions)은 조 번호가 없어 법령이 바뀔 때마다 대상이라 판 단위가 아니면 소음이 된다.
 * - 한 번만. 처리 표시는 '비어 있을 때만' 찍고(조건부 갱신), 알림은 그 갱신과 한 트랜잭션에 쓴다. 표시만으로는 막히지
 *   않는다 — 동기화 둘이 같은 이벤트를 함께 집을 수 있고(실행 기록을 닫은 뒤에 이 처리를 한다), 표시와 알림이 따로 가면
 *   그 사이에서 죽었을 때 두 번 가거나 영영 안 간다. 갱신된 행이 0이면 다른 실행이 이미 처리한 것이라 보내지 않는다.
 * - 처음 처리될 때만. 이미 표시된 이벤트는 처리 목록에 오르지 않으므로, 기능 도입 전에 처리된 변경과 연결 확정 뒤의
 *   따라잡기(AmendmentCatchupService)로는 가지 않는다. 후보 생성이 실패해 표시하지 못한 이벤트는 다음 실행이 다시
 *   처리하고, 그때 성공하면 간다 — 판의 첫 변경이 계속 실패하는 동안에는 그 판의 알림이 미뤄진다.
 *
 * 테넌트 경계: 법령 쪽에서 출발해 회사를 찾는 시스템 조회다. 회사 id 만 뽑고, 수와 이름은 회사마다 그 회사 조건
 * (`ourLinks`·`ourMentions` — 연결·언급의 회사와 조문의 실제 소속이 같은 것)으로 다시 읽는다(T-41, ADR-0020).
 */

export type PendingEvent = { id: string; lawVersionId: string | null };

/**
 * 판 안의 순서 — 법령 화면의 변경 목록과 같다. (판, nodeKey)가 유일이라 이것 하나로 순서가 정해지고, 판의 이벤트는
 * 한 트랜잭션에서 함께 생기므로 '첫 변경'은 판이 반영된 뒤 바뀌지 않는다
 */
const VERSION_ORDER = { nodeKey: 'asc' } satisfies Prisma.LawChangeEventOrderByWithRelationInput;

/** 처리 표시와 알림 쓰기 두 문장뿐이지만, 같은 이벤트를 쥔 다른 실행을 기다릴 수 있어 기본 5초보다 넉넉히 둔다 */
const MARK_TX = { maxWait: 10_000, timeout: 30_000 };

/** 우리 회사 언급만 — 언급의 회사와 그 조문의 실제 소속이 둘 다 그 회사인 것. 연결의 `ourLinks` 와 같은 모양이다 */
export function ourMentions(tenantId: string, lawId: string): Prisma.LawMentionWhereInput {
  return { lawId, tenantId, article: { chapter: { policy: { tenantId } } } };
}

export type HeadsUpPlan = {
  /** 알림을 받는 회사 수(받을 사람이 없는 회사는 세지 않는다) */
  tenants: number;
  rows: Prisma.UserNotificationCreateManyInput[];
};

const nothing = (): HeadsUpPlan => ({ tenants: 0, rows: [] });

/**
 * 이 이벤트를 처리하며 보낼 알림 — 읽기만 한다. 판이 없는 이벤트(같은 판을 다시 등록해 생긴 것, 판 기록 전의 옛 이벤트)와
 * 판의 첫 변경이 아닌 이벤트는 빈 계획이다
 */
export async function planHeadsUp(prisma: PrismaService, event: PendingEvent): Promise<HeadsUpPlan> {
  if (!event.lawVersionId) return nothing();
  const where = { lawVersionId: event.lawVersionId };
  const first = await prisma.lawChangeEvent.findFirst({ where, orderBy: VERSION_ORDER, select: { id: true } });
  if (first?.id !== event.id) return nothing();

  const version = await prisma.lawVersion.findUnique({
    where: { id: event.lawVersionId },
    select: { lawId: true, lawType: true, promulgationNo: true, promulgatedDate: true, effectiveDate: true, law: { select: { lawName: true } } },
  });
  if (!version) return nothing();
  const { lawId } = version;
  const events = await prisma.lawChangeEvent.findMany({
    where,
    orderBy: VERSION_ORDER,
    select: { id: true, lawId: true, lawArticleId: true, nodeKey: true },
  });
  const eventIds = events.map((e) => e.id);
  // 닿는 규칙은 확정 연결(영향 조회·자동 생성)과 같은 함수다 — 바뀐 조항과 그 위 조·항. 조항 행이 없는 이벤트는 연결을
  // 따라갈 수 없어 추천 쪽에서는 빠지지만, 언급은 법령 단위라 그대로 센다
  const reach = await reachOfEvents(prisma, events);
  const reachIds = [...new Set([...reach.values()].flat())];

  const mentioning = await prisma.lawMention.findMany({ where: { lawId }, select: { tenantId: true }, distinct: ['tenantId'] });
  const tenantIds = [...new Set([...(await tenantsLinkedTo(prisma, reachIds, 'suggested')), ...mentioning.map((m) => m.tenantId)])].sort();

  const day = (d: Date | null) => (d ? toDateOnlyString(d) : null);
  const versionText = promulgation({
    lawType: version.lawType,
    promulgationNo: version.promulgationNo,
    promulgatedDate: day(version.promulgatedDate),
    lawEffectiveDate: day(version.effectiveDate),
  });

  const plan = nothing();
  for (const tenantId of tenantIds) {
    // 이 판의 변경에 닿는 우리 연결(확정·추천)이 걸린 조문 — 법령 화면의 '우리 조문 N·확인 필요 N'과 같은 함수다. 언급에서
    // 빼는 조문도 이것으로 정한다(그 법령의 다른 조항에 걸린 연결은 보지 않는다 — 까닭은 headsUpTarget)
    const reachedOf = await groupImpactArticles(prisma, tenantId, reach);
    const mentioned = await prisma.lawMention.findMany({ where: ourMentions(tenantId, lawId), select: { articleId: true } });
    const target = headsUpTarget({ eventIds, reachedOf, mentionArticleIds: mentioned.map((m) => m.articleId) });
    if (!target) continue;
    // 받는 사람 규칙은 개정 후보 알림과 같은 함수 하나다(관리자·편집자 — 열람자는 받지 않는다)
    const users = await amendmentRecipients(prisma, tenantId);
    if (!users.length) continue;
    const notice = headsUpNotice({
      lawId,
      lawName: version.law.lawName,
      eventId: target.eventId,
      version: versionText,
      suggested: { count: target.suggested.length, names: await articleNames(prisma, tenantId, target.suggested) },
      mentions: { count: target.mentions.length, names: await articleNames(prisma, tenantId, target.mentions) },
    });
    plan.tenants++;
    plan.rows.push(...users.map((userId) => ({ tenantId, userId, kind: 'law_amendment', ...notice })));
  }
  return plan;
}

/** 본문에 적을 조문 이름 몇 곳 — "규정명 제12조(휴가)". 규정 이름순, 그 안에서 조문 순서 */
async function articleNames(prisma: PrismaService, tenantId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await prisma.article.findMany({
    // 넘겨받은 id 는 이미 그 회사 조건으로 읽은 것이지만, 이름을 싣는 조회라 소속을 한 번 더 건다
    where: { id: { in: ids }, chapter: { policy: { tenantId } } },
    orderBy: [{ chapter: { policy: { title: 'asc' } } }, ...ARTICLE_ORDER, { id: 'asc' }],
    take: HEADSUP_NAMED,
    select: {
      number: true,
      branchNumber: true,
      clauseNumber: true,
      itemNumber: true,
      title: true,
      chapter: { select: { policy: { select: { title: true } } } },
    },
  });
  return rows.map((a) => `${a.chapter.policy.title} ${formatArticleRowHeading(a)}`);
}

/**
 * 이벤트를 처리됨으로 표시하고, 보낼 알림이 있으면 같은 트랜잭션에 쓴다. 돌려주는 값은 알림을 받은 회사 수.
 *
 * 읽기(누가 무엇을 받는가)는 트랜잭션 밖에서 끝낸다 — 회사가 많아도 트랜잭션은 문장 둘이라 시간 상한에 걸리지 않는다.
 * 그 사이 받는 사람이 지워지면 쓰기가 외래 키로 실패해 표시까지 되돌려지고, 다음 동기화가 이 이벤트를 다시 처리한다
 * (후보는 onlyNew 라 겹쳐 만들지 않고, 알림은 아직 간 적이 없다).
 */
export async function markProcessed(prisma: PrismaService, event: PendingEvent): Promise<number> {
  const plan = await planHeadsUp(prisma, event);
  const mark = { where: { id: event.id, amendmentsProcessedAt: null }, data: { amendmentsProcessedAt: new Date() } };
  if (!plan.rows.length) {
    await prisma.lawChangeEvent.updateMany(mark);
    return 0;
  }
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.lawChangeEvent.updateMany(mark);
    // 0행이면 다른 실행이 먼저 표시했다 — 알림도 그 실행이 보냈다
    if (count !== 1) return 0;
    await tx.userNotification.createMany({ data: plan.rows });
    return plan.tenants;
  }, MARK_TX);
}
