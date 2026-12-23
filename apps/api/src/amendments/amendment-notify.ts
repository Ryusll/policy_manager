import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../common/prisma/prisma.service';
import { bundleNotice, failureNotice, type CandidateOrigin } from './amendment-catchup-rules';
import { bundleCounts, type MadeCandidate } from './amendment-notice-rules';
import { amendmentRecipients, candidateShares, NOTICE_TX } from './amendment-recipients';

/**
 * 관리자·편집자 전원을 읽는 함수는 amendment-recipients.ts 로 옮겼다(T-159). 전에는 이 파일에 있었고 다른 모듈(입법 동향 알림 등)이
 * 이 경로로 가져다 쓰므로 여기서도 그대로 내보낸다 — 뜻과 시그니처는 바뀌지 않았다
 */
export { amendmentRecipients };

/**
 * 여러 변경으로 만든 후보를 회사마다 알림 하나로(T-149) — 연결 확정 한 번이나 일괄 처리 한 번에 만든 것을 묶어 개정 후보 목록으로 보낸다.
 * 후보는 이미 저장됐으므로(변경마다 따로 커밋) 알림이 실패하면 호출부가 한 번 더 쓰고(writeTwice), 그래도 실패하면 실패로 알린다 —
 * 후보는 목록에서 그대로 보인다. 다시 써도 겹치지 않게 읽기와 쓰기가 트랜잭션 하나다.
 *
 * 받는 사람은 후보가 든 규정의 '개정 알림 팀·개인'을 따르고(T-159, candidateShares), 사람마다 자기 몫의 수만 적는다. 받는 사람을
 * 읽는 일과 쓰는 일이 한 트랜잭션이다. 돌려주는 값은 쓴 알림 수
 */
export async function notifyBundle(
  prisma: Pick<PrismaService, '$transaction'>,
  tenantId: string,
  n: { made: MadeCandidate[]; origin: CandidateOrigin },
): Promise<number> {
  if (!n.made.length) return 0;
  return prisma.$transaction(async (tx) => {
    const shares = await candidateShares(tx, tenantId, n.made);
    if (!shares.length) return 0;
    const { count } = await tx.userNotification.createMany({
      data: shares.map(({ userId, items }) => ({ tenantId, userId, kind: 'law_amendment', ...bundleNotice({ ...bundleCounts(items), origin: n.origin }) })),
    });
    return count;
  }, NOTICE_TX);
}

/** 연결 확정 뒤 후보를 못 만들었다고 알린다(T-149) — 어느 규정인지 몰라 관리자·편집자 전원에게. 실패한 변경의 법령이 하나면 그 법령 화면으로, 여럿이면 목록으로 */
export async function notifyFailure(
  db: Pick<Prisma.TransactionClient, 'user' | 'userNotification' | 'law'>,
  tenantId: string,
  n: { failed: number; lawIds: string[] },
): Promise<number> {
  const users = await amendmentRecipients(db, tenantId);
  if (!users.length) return 0;
  const laws = n.lawIds.length ? await db.law.findMany({ where: { id: { in: n.lawIds } }, select: { lawName: true }, orderBy: { lawName: 'asc' } }) : [];
  const notice = failureNotice({ failed: n.failed, lawId: n.lawIds.length === 1 ? n.lawIds[0] : null, lawNames: laws.map((l) => l.lawName) });
  const { count } = await db.userNotification.createMany({ data: users.map((userId) => ({ tenantId, userId, kind: 'law_amendment', ...notice })) });
  return count;
}
