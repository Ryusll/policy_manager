import type { Prisma } from '@prisma/client';
import { LOCK_WAIT_MS, LockBusyException, isLockWaitAbort } from '../common/row-locks';

export const TRENDS_BUSY_MESSAGE = '입법 동향 검토 항목을 다른 작업이 고치는 중입니다 — 잠시 뒤 다시 시도하세요.';

/**
 * 한 회사의 입법 동향 쓰기(검토 항목·관심 키워드)를 한 줄로 세운다 (T-242) — 트랜잭션이 끝나면 풀린다.
 *
 * 수집 끝 맞추기, 통합 관리자의 '다시 맞추기', 키워드 소급, 직접 담기, 상태·메모 고치기가 같은 항목을 함께 고친다.
 * 줄을 세우지 않으면 ① 맞추기 둘이 겹쳐 같은 새 항목·단계 변경을 두 번 세어 알림이 두 번 가고 ② 까닭(JSON)을 읽어 합쳐 쓰는
 * 사이 다른 쓰기가 덮이고 ③ 키워드 30개 상한을 동시에 넘는다. 모든 쓰기 경로가 잠근 뒤에 다시 읽고 판단한다.
 *
 * 행 잠금이 아니라 회사 단위 열쇠(advisory lock)다 — 아직 없는 항목(새로 만들 것)도 함께 세워야 하고, 규정 쪽 행 잠금 순서
 * (`common/row-locks`)와 엮이지 않는다. 기다림에는 한도를 둔다: 넘으면 409(잠시 뒤 다시)
 */
export async function lockTenantTrends(tx: Prisma.TransactionClient, tenantId: string, waitMs = LOCK_WAIT_MS): Promise<void> {
  await tx.$executeRaw`SELECT set_config('lock_timeout', ${`${waitMs}ms`}, true)`;
  try {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`regulatory:${tenantId}`}))`;
  } catch (e) {
    if (isLockWaitAbort(e)) throw new LockBusyException('regulatory', waitMs, TRENDS_BUSY_MESSAGE);
    throw e;
  }
}
