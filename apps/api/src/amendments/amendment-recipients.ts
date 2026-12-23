import type { Prisma, Role } from '@prisma/client';
import { parseRevisionNotifyFromMetadata } from '../notifications/revision-notify.types';
import { revisionNotifyRecipients } from '../notifications/revision-recipients';
import { sharesByRecipient, type MadeCandidate, type RecipientShare } from './amendment-notice-rules';

/**
 * 개정 후보 알림을 받는 사람 (T-159, SRS LAW-6a ②) — DB 읽기. 나누는 규칙과 문구는 amendment-notice-rules.ts.
 */

/** 개정 후보 화면을 열 수 있는 역할 — 직원(열람자)은 열 수 없어 후보 알림을 받지 않는다 */
const REVIEWER_ROLES: Role[] = ['admin', 'editor'];

/**
 * 받는 사람을 읽고 알림을 쓰는 트랜잭션의 여유 — 읽기가 규정마다 두 번까지 들고 쓰기는 한 번이다. 규정이 많은 회사에서도 기본값
 * (기다림 2초·실행 5초)에 걸리지 않게 확인 알림(law-change-headsup.ts 의 MARK_TX)과 같게 둔다. 판 단위 알림과 묶음 알림이 함께 쓴다
 */
export const NOTICE_TX = { maxWait: 10_000, timeout: 30_000 };

/**
 * 회사의 검토 권한자(관리자·편집자) 전원. 규정을 모르는 알림이 쓴다 — 확정 전 연결의 확인 알림(T-240), 후보를 만들지 못했다는
 * 실패 알림(T-149). 후보 생성 알림에서는 규정에 지정한 사람이 없을 때의 대신 받는 사람이다(candidateShares)
 */
export async function amendmentRecipients(db: Pick<Prisma.TransactionClient, 'user'>, tenantId: string): Promise<string[]> {
  const users = await db.user.findMany({ where: { tenantId, role: { in: REVIEWER_ROLES } }, select: { id: true } });
  return users.map((u) => u.id);
}

/**
 * 새로 만든 후보를 받는 사람별로 나눈다 — 후보 생성 알림(동기화 끝 자동 생성, 연결 확정 뒤, 배포 때 일괄)이 모두 이 함수를 쓴다.
 *
 * 받는 사람은 후보가 든 규정마다 정한다:
 * - 규정의 '개정 알림 팀·개인'이 켜져 있으면 그 개인과 팀 구성원 가운데 우리 회사의 관리자·편집자. 승인 알림과 같은 함수
 *   (revisionNotifyRecipients)로 읽고, 역할 거르기만 여기서 더한다.
 * - 그 결과가 0명이면(꺼져 있음, 아무도 지정하지 않음, 지정한 사람이 모두 직원이거나 다른 회사 사람) 그 규정은 관리자·편집자 전원.
 *   규정 단위로 대신한다 — 알림 전체로 대신하면 설정한 규정 하나 때문에 설정하지 않은 규정의 후보를 아무도 받지 못한다.
 *
 * 회사 경계: 조문은 실제 소속(chapter.policy.tenantId)이 그 회사인 것만 읽는다. 조문에는 회사 칸이 없어, 넘겨받은 id 를 그대로
 * 믿으면 다른 회사 규정의 이름과 설정이 알림에 실린다(T-41 의 모양). 소속이 맞지 않는 후보는 누구의 몫에도 들지 않는다.
 * 알림을 쓰는 트랜잭션 안에서 부른다 — 받는 사람을 읽고 쓰는 사이가 벌어지지 않게.
 */
export async function candidateShares<T extends MadeCandidate>(
  db: Pick<Prisma.TransactionClient, 'article' | 'user' | 'notificationGroupMember'>,
  tenantId: string,
  made: T[],
): Promise<RecipientShare<T>[]> {
  const articleIds = [...new Set(made.map((m) => m.articleId))];
  if (!articleIds.length) return [];
  const articles = await db.article.findMany({
    where: { id: { in: articleIds }, chapter: { policy: { tenantId } } },
    select: { id: true, chapter: { select: { policy: { select: { id: true, title: true, metadata: true } } } } },
  });
  const policyOf = new Map(articles.map((a) => [a.id, a.chapter.policy]));
  const recipientsOf = new Map<string, string[]>();
  let everyone: string[] | undefined;
  for (const policy of new Map(articles.map((a) => [a.chapter.policy.id, a.chapter.policy])).values()) {
    const named = await revisionNotifyRecipients(db, tenantId, parseRevisionNotifyFromMetadata(policy.metadata), { roles: REVIEWER_ROLES });
    recipientsOf.set(policy.id, named.length ? named : (everyone ??= await amendmentRecipients(db, tenantId)));
  }
  const placed = made.flatMap((m) => {
    const policy = policyOf.get(m.articleId);
    return policy ? [{ ...m, policyId: policy.id, policyTitle: policy.title }] : [];
  });
  return sharesByRecipient(placed, recipientsOf);
}
