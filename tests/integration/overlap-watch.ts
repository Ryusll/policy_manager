import { spawn } from 'child_process';

/**
 * 겹침을 지켜보는 세션 — psql 하나가 DB 안에서 50ms 마다 본다 (T-166 재검토 반영).
 *
 * `race.ts` 의 waitForSleep·waitForBlockedBy 는 확인할 때마다 psql 을 새로 띄운다. docker 를 거쳐 한 번에 0.3~0.9초가 걸리고 그동안
 * 시험 줄기가 선다. 앞 요청을 세워 두는 시간은 잠금 기다림 한도(3초)보다 짧아야 하니, 장비가 바쁘면 확인 두세 번에 그 시간이 다 가서
 * 뒤 요청이 잠금에 닿기 전에 앞 요청이 끝난다('겹침이 일어나지 않았다'). 여기서는 세션을 먼저 띄워 지켜보기 시작한 뒤에 앞 요청을
 * 보내고, 멈춤·막힘을 알림(NOTICE)으로 바로 받는다 — 세워 둔 시간을 거의 다 뒤 요청이 잠금에 닿는 데 쓴다.
 *
 * pg_stat_activity 는 트랜잭션 안에서 처음 읽은 모습이 그대로 남는다. 그래서 볼 때마다 pg_stat_clear_snapshot() 으로 지운다
 * (지우지 않으면 지켜보기 시작한 뒤에 멈춘 세션이 끝까지 보이지 않는다). pg_locks·pg_blocking_pids 는 부를 때의 모습이다.
 */

/** 뒤 요청이 잠금에 닿기 전에 앞 요청이 끝났다 — 시험이 본 것은 겹침이 아니다. 같은 장면을 새 자료로 다시 해야 한다 */
export class NoOverlapError extends Error {}

export interface OverlapWatch {
  /** 방아쇠(`sleepTrigger` 의 t131_이름)가 멈췄을 때 — 앞 요청이 행을 잡은 채 머문다 */
  sleeping(): Promise<void>;
  /** 뒤에 보낸 요청이 그 트랜잭션에 실제로 막혔을 때 — 겹침의 증거. 막히기 전에 앞 요청이 끝났으면 `NoOverlapError` */
  blocked(): Promise<void>;
  /** 멈춤을 본 때부터 막힘을 본 때까지(ms) — 세워 둔 시간에서 얼마를 썼는지 남기려고 */
  blockedAfterMs(): number;
  /** 지켜보기를 끝낸다 — 시험이 중간에 떨어져도 세션이 남지 않게(DB 안의 되풀이는 저마다 15초에서 스스로 끝난다) */
  stop(): void;
}

const POLL_SECONDS = 0.05;
/** 한 단계를 기다리는 한도 — 15초(시험 제한 30초 안) */
const MAX_POLLS = 300;

const watchSql = (app: string) => `
  SET application_name = 't166_watch';
  DO $watch$
  DECLARE
    holder int;
    polls int := 0;
  BEGIN
    RAISE NOTICE 'overlap:watching';
    LOOP
      PERFORM pg_stat_clear_snapshot();
      SELECT pid INTO holder FROM pg_stat_activity WHERE application_name = '${app}' AND wait_event = 'PgSleep' LIMIT 1;
      EXIT WHEN holder IS NOT NULL;
      polls := polls + 1;
      IF polls > ${MAX_POLLS} THEN RAISE NOTICE 'overlap:never'; RETURN; END IF;
      PERFORM pg_sleep(${POLL_SECONDS});
    END LOOP;
    RAISE NOTICE 'overlap:sleeping';
    polls := 0;
    LOOP
      IF EXISTS (SELECT 1 FROM pg_locks l WHERE NOT l.granted AND holder = ANY (pg_blocking_pids(l.pid))) THEN
        RAISE NOTICE 'overlap:blocked';
        RETURN;
      END IF;
      PERFORM pg_stat_clear_snapshot();
      polls := polls + 1;
      -- 멈췄던 트랜잭션이 끝나면 이름표(트랜잭션 안에서만 붙는다)가 사라진다
      IF polls > ${MAX_POLLS} OR NOT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid = holder AND application_name = '${app}') THEN
        RAISE NOTICE 'overlap:gone';
        RETURN;
      END IF;
      PERFORM pg_sleep(${POLL_SECONDS});
    END LOOP;
  END $watch$;
`;

/**
 * `sleepTrigger(name, …)` 로 건 방아쇠를 지켜본다. 돌려줄 때는 이미 지켜보는 중이다 — 그 뒤에 앞 요청을 보낸다.
 * 순서: `const watch = await watchOverlap(name)` → 앞 요청 → `await watch.sleeping()` → 뒤 요청 → `await watch.blocked()`
 */
export async function watchOverlap(name: string): Promise<OverlapWatch> {
  const app = `t131_${name}`;
  const child = spawn('docker', ['compose', 'exec', '-T', 'postgres', 'sh', '-c', 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -q -v ON_ERROR_STOP=1 -f -'], {
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let log = '';
  let exited = false;
  const seenAt = new Map<string, number>();
  const checks = new Set<() => void>();
  const wake = () => [...checks].forEach((check) => check());
  child.stderr.on('data', (chunk: Buffer) => {
    log += String(chunk);
    for (const [, mark] of log.matchAll(/overlap:(\w+)/g)) if (!seenAt.has(mark)) seenAt.set(mark, Date.now());
    wake();
  });
  const ended = (why = '') => {
    exited = true;
    log += why;
    wake();
  };
  child.on('exit', () => ended());
  // docker 를 띄우지 못한 때 — 받는 곳 없는 error 로 시험 줄기가 죽지 않고, 기다리던 곳이 까닭을 받는다
  child.on('error', (err) => ended(`\n${err.message}`));
  child.stdin.end(watchSql(app));

  /** `mark` 알림이 오면 끝난다. `failures` 의 알림이 먼저 오거나 세션이 그냥 끝나면 던진다 */
  const until = (mark: string, failures: Record<string, () => Error> = {}) =>
    new Promise<void>((resolve, reject) => {
      const settle = (finish: () => void) => {
        checks.delete(check);
        finish();
      };
      const check = () => {
        if (seenAt.has(mark)) return settle(resolve);
        const failed = Object.keys(failures).find((bad) => seenAt.has(bad));
        if (failed) return settle(() => reject(failures[failed]()));
        if (exited) settle(() => reject(new Error(`${app} 를 지켜보던 psql 이 '${mark}' 전에 끝났다 — ${log.trim().slice(-300)}`)));
      };
      checks.add(check);
      check();
    });

  const never = () => new Error(`트리거 ${app} 가 멈추지 않았다 — 앞 요청이 그 자리에 오지 않았다`);
  await until('watching');
  return {
    sleeping: () => until('sleeping', { never }),
    blocked: () => until('blocked', { never, gone: () => new NoOverlapError(`${app} 가 다른 요청을 막지 않았다 — 겹침이 일어나지 않았다`) }),
    blockedAfterMs: () => (seenAt.get('blocked') ?? Number.NaN) - (seenAt.get('sleeping') ?? Number.NaN),
    stop: () => {
      if (!exited) child.kill();
    },
  };
}

/**
 * 앞 요청을 방아쇠에서 세워 두고 그 사이에 뒤 요청을 보낸다. 뒤 요청이 실제로 막힌 것을 본 뒤에 두 답을 돌려준다 — 막히기 전에 앞
 * 요청이 끝났으면 `NoOverlapError`. 어느 쪽이든 보낸 요청이 다 끝난 뒤에 돌아온다(부른 쪽이 그다음에 방아쇠를 지운다)
 */
export async function overlapped<A, B>(name: string, first: () => Promise<A>, second: () => Promise<B>): Promise<{ answers: [A, B]; blockedAfterMs: number }> {
  const watch = await watchOverlap(name);
  const sent: Promise<unknown>[] = [];
  /** 기다리는 동안 요청이 실패해도 받는 곳 없는 거부가 되지 않게 — 실패는 아래 Promise.all 이 그대로 던진다 */
  const send = <T>(request: Promise<T>) => {
    sent.push(request.catch(() => undefined));
    return request;
  };
  try {
    const a = send(first());
    await watch.sleeping();
    const b = send(second());
    await watch.blocked();
    return { answers: await Promise.all([a, b]), blockedAfterMs: watch.blockedAfterMs() };
  } finally {
    watch.stop();
    await Promise.all(sent);
  }
}

/**
 * 겹침이 일어나지 않은 장면(`NoOverlapError`)은 처음부터 한 번 더 한다 — 장면이 자료를 스스로 새로 만든다. 장비가 아주 바빠 뒤 요청이
 * 세워 둔 시간 안에 잠금에 닿지 못한 때를 위한 것이다. 잠금이 빠져 뒤 요청이 아예 막히지 않는 결함은 두 번 다 겹치지 않아 떨어진다
 */
export const retryWithoutOverlap = (scene: () => Promise<void>) => async () => {
  try {
    await scene();
  } catch (err) {
    if (!(err instanceof NoOverlapError)) throw err;
    console.warn(`[겹침 시험] ${err.message} — 새 자료로 한 번 더 한다`);
    await scene();
  }
};
