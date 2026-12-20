import type { Prisma, Role } from '@prisma/client';
import type { PolicyRevisionNotifyConfig } from './revision-notify.types';

/**
 * 규정의 '개정 알림 팀·개인'(metadata.revisionNotify)이 가리키는 사람 — 받는 사람 계산은 이 함수 하나다 (T-159).
 *
 * 승인 알림(일반 조문 승인·철회, 개정 후보 승인)과 개정 후보 생성 알림이 함께 쓴다. 전에는 같은 계산이 두 곳에 복제돼 있었고
 * 후보 생성 알림은 이 설정을 아예 보지 않았다. 트랜잭션 클라이언트를 받으므로 알림을 쓰는 트랜잭션 안에서 부른다.
 *
 * - 꺼져 있으면 빈 목록이다. 누구에게 대신 보낼지는 부르는 쪽이 정한다(후보 생성 알림은 관리자·편집자 전원).
 * - 회사 경계: 팀은 그 회사의 팀만(`group: { tenantId }`), 사람은 그 회사의 사용자만(`where: { tenantId }`) 남긴다.
 *   규정 설정에 다른 회사 사용자·팀 id 가 들어 있어도 받는 사람이 되지 않는다 — 설정을 저장할 때는 id 를 검사하지 않는다.
 * - `roles` 를 주면 그 역할만 남긴다. 승인 알림은 주지 않는다(직원도 받는다). 후보 생성 알림만 관리자·편집자로 거른다 —
 *   직원은 개정 후보 화면을 열 수 없다.
 */
export async function revisionNotifyRecipients(
  db: Pick<Prisma.TransactionClient, 'user' | 'notificationGroupMember'>,
  tenantId: string,
  cfg: PolicyRevisionNotifyConfig,
  opts: { roles?: Role[] } = {},
): Promise<string[]> {
  if (!cfg.enabled) return [];
  const ids = new Set<string>(cfg.userIds ?? []);
  if (cfg.groupIds?.length) {
    const members = await db.notificationGroupMember.findMany({
      where: { groupId: { in: cfg.groupIds }, group: { tenantId } },
      select: { userId: true },
    });
    for (const m of members) ids.add(m.userId);
  }
  if (!ids.size) return [];
  const users = await db.user.findMany({
    where: { tenantId, id: { in: [...ids] }, ...(opts.roles ? { role: { in: opts.roles } } : {}) },
    select: { id: true },
  });
  return users.map((u) => u.id);
}
