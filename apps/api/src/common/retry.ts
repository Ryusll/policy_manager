/**
 * 잠깐 뒤에 풀릴 수 있는 실패(연결 실패·시간 초과·상대 서버 오류)만 간격을 늘려 다시 시도한다 (T-241, SRS LAW-31).
 *
 * 다시 해도 같은 실패(인증 거절·잘못된 요청)는 `retryable` 이 걸러 바로 던진다 — 하루 한도가 있는 외부 API 를
 * 같은 실패로 여러 번 두드리지 않게.
 */
export interface RetryOptions {
  /** 다시 시도하기 전에 기다리는 시간(ms) — 모두 `길이 + 1` 번까지 부른다 */
  delaysMs: readonly number[];
  /** 다시 시도할 실패인가 */
  retryable: (error: unknown) => boolean;
  /** 다시 시도하기 직전 — 몇 번째 실패였는지(1부터)와 그 오류 */
  onRetry?: (failedAttempt: number, error: unknown) => void;
  /** 시험이 기다리지 않고 돌게 바꿔 끼운다 */
  sleep?: (ms: number) => Promise<void>;
}

/** 기본 간격 — 처음 실패 뒤 1초, 다음 3초(모두 3번 부른다) */
export const RETRY_DELAYS_MS: readonly number[] = [1000, 3000];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function withRetry<T>(work: () => Promise<T>, options: RetryOptions): Promise<T> {
  for (let failed = 0; ; failed += 1) {
    try {
      return await work();
    } catch (error) {
      if (failed >= options.delaysMs.length || !options.retryable(error)) throw error;
      options.onRetry?.(failed + 1, error);
      await (options.sleep ?? wait)(options.delaysMs[failed]);
    }
  }
}
