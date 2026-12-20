import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'child_process';
import { randomUUID } from 'crypto';
import { api, createTenant, waitForApi } from './helpers';
import { requireRedis } from './lawgokr-seed';
import { expect409, sleepTrigger, waitForBlockedBy, waitForSleep } from './race';
import { FakeTrends, day, rows, sql } from './regulatory-seed';

/**
 * 입법 동향 수집의 실행 (T-241, SRS LAW-31) — 겹친 실행 막기와 서버 cron 이 부르는 CLI.
 *
 * 막고 싶은 사고:
 * 1. 예약 실행과 화면의 '지금 수집'이 겹쳐 같은 목록을 두 번 받고 같은 문서를 두 번 넣으려 한다
 * 2. 프로세스가 죽어 '진행 중'으로 남은 실행이 다음 수집을 영원히 막는다
 * 3. cron 로그에서 "새 소식 없음"과 "받지 못함"을 가를 수 없다(종료 코드)
 */
describe('T-241 입법 동향 수집 — 겹친 실행과 CLI', () => {
  let platform: Awaited<ReturnType<typeof createTenant>>;
  const fake = new FakeTrends();
  const runIds: string[] = [];

  const run = async (json: Record<string, unknown> = {}) => {
    const res = await api('/platform-admin/regulatory/run', { method: 'POST', token: platform.token, json });
    for (const r of res.body?.runs ?? []) runIds.push(r.id);
    return res;
  };
  const seedLaws = () => fake.seedLaws([fake.law(1, { promulgated: day(-4), effective: day(15) })]);
  const runRow = (id: string) => rows(`SELECT status, error, finished_at FROM regulatory_ingestion_runs WHERE id = '${id}'`)[0];

  /** 컨테이너 안 CLI — 서버 cron 이 부르는 것과 같은 경로. 만든 실행 기록의 id 는 출력에서 읽어 끝에 지운다 */
  function cli(args: string): { code: number; out: string } {
    let result: { code: number; out: string };
    try {
      result = { code: 0, out: execSync(`docker compose exec -T api node dist/regulatory/regulatory.cli.js ${args}`, { encoding: 'utf8', stdio: 'pipe' }) };
    } catch (e: any) {
      result = { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
    }
    for (const m of result.out.matchAll(/\(run ([0-9a-f-]{36})\)/g)) runIds.push(m[1]);
    return result;
  }

  beforeAll(async () => {
    await waitForApi();
    requireRedis();
    platform = await createTenant('regrun-pf');
    sql(`UPDATE users SET platform_role='global_admin' WHERE id='${platform.user.id}';`);
  }, 90_000);

  afterAll(() => fake.cleanup(runIds));

  describe('실행이 겹치지 않는다', () => {
    it('진행 중인 실행이 있으면 409 — 그 원천을 뺀 수집은 돈다. 30분 넘게 끝나지 않은 실행은 중단으로 닫고 새로 돈다', async () => {
      const stuck = randomUUID();
      runIds.push(stuck);
      sql(`INSERT INTO regulatory_ingestion_runs (id, source, trigger, status, started_at) VALUES ('${stuck}', 'moleg_law', 'schedule', 'running', now());`);
      fake.seedBills([fake.bill(1)]);
      seedLaws();
      const before = Number(sql('SELECT count(*) FROM regulatory_ingestion_runs;'));

      expect409(await run(), '이미 진행 중');
      expect409(await run({ source: 'moleg_law' }), '이미 진행 중');
      // 본문 없이 눌러도 모든 원천을 청한 것이다 — 본문이 없다고 500 이 되지 않는다
      expect409(await api('/platform-admin/regulatory/run', { method: 'POST', token: platform.token }), '이미 진행 중');
      expect(Number(sql('SELECT count(*) FROM regulatory_ingestion_runs;'))).toBe(before); // 아무 실행도 만들지 않았다

      const other = await run({ source: 'assembly_bill' });
      expect(other.status).toBe(200);
      expect(other.body.runs.map((r: any) => [r.source, r.status])).toEqual([['assembly_bill', 'succeeded']]);

      sql(`UPDATE regulatory_ingestion_runs SET started_at = now() - interval '31 minutes' WHERE id = '${stuck}';`);
      const next = await run({ source: 'moleg_law' });
      expect(next.status).toBe(200);
      expect(next.body.runs[0]).toMatchObject({ source: 'moleg_law', status: 'succeeded' });
      const closed = runRow(stuck);
      expect(closed).toMatchObject({ status: 'failed', error: expect.stringContaining('중단됨') });
      expect(closed.finished_at).not.toBeNull();
    });

    it('동시에 누른 두 수집 가운데 하나만 돈다 — 뒤 요청은 앞 요청의 시작을 기다렸다가 409', async () => {
      seedLaws();
      const since = sql('SELECT now();');
      const mine = `NEW.triggered_by = '${platform.user.id}' AND NEW.source = 'moleg_law'`;
      // 앞 요청을 실행 기록을 만드는 자리(잠금을 쥔 채)에서 멈추고, 시작한 뒤에도 잠깐 '진행 중'으로 붙든다
      const dropInsert = sleepTrigger('reg_start', 'regulatory_ingestion_runs', 'BEFORE', 'INSERT', mine, 3);
      const dropUpdate = sleepTrigger('reg_begin', 'regulatory_ingestion_runs', 'BEFORE', 'UPDATE', `${mine} AND OLD.status = 'running' AND NEW.status = 'running'`, 3);
      try {
        const first = run({ source: 'moleg_law' });
        await waitForSleep('reg_start');
        const second = run({ source: 'moleg_law' });
        await waitForBlockedBy('reg_start'); // 뒤 요청이 앞 요청의 잠금에 실제로 막혔다
        const [a, b] = await Promise.all([first, second]);
        expect(a.status, JSON.stringify(a.body)).toBe(200);
        expect(a.body.runs[0]).toMatchObject({ source: 'moleg_law', status: 'succeeded' });
        expect409(b, '이미 진행 중');
      } finally {
        dropInsert();
        dropUpdate();
      }
      const started = rows(`SELECT id FROM regulatory_ingestion_runs WHERE triggered_by = '${platform.user.id}' AND source = 'moleg_law' AND started_at >= '${since}'`);
      expect(started).toHaveLength(1); // 실행 기록도 하나뿐
    }, 40_000);

    it('중단으로 닫힌 실행이 뒤늦게 끝나면 쓴 것을 되돌린다 — 문서도 변경 기록도 남기지 않고, 닫힌 사유를 덮지 않는다', async () => {
      const late = fake.bill(41);
      fake.seedBills([late]);
      // 문서를 넣는 자리(저장 트랜잭션 안)에서 붙든다
      const drop = sleepTrigger('reg_save', 'regulatory_documents', 'BEFORE', 'INSERT', `NEW.external_id = '${late.BILL_ID}'`, 3);
      try {
        const pending = run({ source: 'assembly_bill' });
        await waitForSleep('reg_save');
        // 그 사이 다른 실행이 이 실행을 중단으로 닫았다(30분 넘게 진행 중이면 일어나는 일)
        const closed = sql(`WITH c AS (UPDATE regulatory_ingestion_runs SET status = 'failed', finished_at = now(), error = '중단됨 — 시험'
          WHERE source = 'assembly_bill' AND status = 'running' AND triggered_by = '${platform.user.id}' RETURNING id) SELECT id FROM c;`);
        const res = await pending;
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expect(res.body.runs).toHaveLength(1);
        expect(res.body.runs[0]).toMatchObject({ id: closed, status: 'failed', error: '중단됨 — 시험', newCount: 0, eventCount: 0 });
      } finally {
        drop();
      }
      expect(rows(`SELECT id FROM regulatory_documents WHERE external_id = '${late.BILL_ID}'`)).toEqual([]);
    }, 40_000);
  });

  describe('CLI — 서버 cron 진입점', () => {
    it('받은 원천은 성공 한 줄과 종료 코드 0 — 예약 실행으로 기록한다', () => {
      // 31일 넘게 전에 제안된 법률안은 넣되 변경 기록은 만들지 않는다
      fake.seedBills([fake.bill(31, { PPSL_DT: day(-40) }), fake.bill(32, { PPSL_DT: day(-2) })]);
      const { code, out } = cli('--source assembly_bill');
      expect(out).toMatch(/\[regulatory-sync\] 열린국회정보\(assembly_bill\): 성공 — 받은 행 2 · 새 문서 2 · 바뀐 문서 0 · 변경 기록 1 \(run [0-9a-f-]{36}\)/);
      expect(out).toContain('[regulatory-sync] 회사별 맞추기');
      expect(code, out).toBe(0);
      const id = /\(run ([0-9a-f-]{36})\)/.exec(out)![1];
      expect(rows(`SELECT trigger, triggered_by, status FROM regulatory_ingestion_runs WHERE id = '${id}'`)).toEqual([{ trigger: 'schedule', triggered_by: null, status: 'succeeded' }]);
    }, 60_000);

    it('받지 못한 원천이 있으면 종료 코드 1 — 사유를 찍는다', () => {
      const reason = fake.seedBrokenBills([fake.bill(1)]);
      const { code, out } = cli('--source assembly_bill');
      expect(out).toContain(`열린국회정보(assembly_bill): 실패 — ${reason}`);
      expect(code, out).toBe(1);
    }, 60_000);

    // 키가 있으면 실제 열린국회정보를 부르게 된다 — 통과가 아니라 건너뜀으로 센다
    it.skipIf(fake.hasAssemblyKey)('인증키가 없는 원천은 설정 필요로 찍고 실패로 세지 않는다(종료 코드 0)', () => {
      fake.dropBills();
      const { code, out } = cli('--source assembly_bill');
      expect(out).toContain('열린국회정보(assembly_bill): 설정 필요 — 인증키가 없어 수집하지 않았습니다.');
      expect(code, out).toBe(0);
    }, 60_000);

    it('모르는 원천을 주면 수집하지 않고 종료 코드 1', () => {
      const before = Number(sql('SELECT count(*) FROM regulatory_ingestion_runs;'));
      const { code, out } = cli('--source naver');
      expect(code, out).toBe(1);
      expect(out).toContain('--source');
      expect(Number(sql('SELECT count(*) FROM regulatory_ingestion_runs;'))).toBe(before);
    }, 60_000);
  });
});
