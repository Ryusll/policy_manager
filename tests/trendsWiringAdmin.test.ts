import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { all, draw, http, mutationStates, ok, one, press, queryOf, refused, resetPress, toasts, waiting } from './trendsPress';
import RegulatoryIngestPanel from '../apps/web/src/components/platform/RegulatoryIngestPanel';
import { REGULATORY_MUTATION } from '../apps/web/src/api/regulatory';
import { REGULATORY_ADMIN_RUNS_KEY, REGULATORY_ADMIN_STATUS_KEY, REGULATORY_RUN_TIMEOUT_MS, type RegulatoryRun } from '../apps/web/src/api/regulatoryAdmin';
import { notStarted, source, textOf } from './trendsKit';

/*
 * 통합 관리 수집 패널의 누르기(T-243, SRS LAW-31) — 지금 수집(전체·원천별)과 회사별 맞추기가 무엇을 보내고, 결과·실패를 어떻게
 * 알리고, 진행 중이던 실행이 끝나면 원천 상태를 다시 읽는지. 화면 조각을 그려 그 버튼을 직접 누른다(tests/trendsPress.ts).
 */
beforeEach(resetPress);

const SOURCES = [source('assembly_bill'), notStarted('moleg_law', true)];
const run = (over: Partial<RegulatoryRun> = {}): RegulatoryRun => ({
  id: 'run-1',
  source: 'assembly_bill',
  trigger: 'manual',
  status: 'succeeded',
  startedAt: '2026-12-19T00:00:00.000Z',
  finishedAt: '2026-12-19T00:03:10.000Z',
  fetchedCount: 1520,
  newCount: 12,
  changedCount: 7,
  eventCount: 19,
  error: null,
  ...over,
});
const MATCH = { events: 14, tenants: 3, items: 5, notified: 2, failed: 0 };
const LONG_WAIT = { timeout: REGULATORY_RUN_TIMEOUT_MS };
const BUSY = '입법 동향 검토 항목을 다른 작업이 고치는 중입니다 — 잠시 뒤 다시 시도하세요.';

/** 이력의 실행이 시작한 때(위 `run` 의 startedAt)에서 이만큼 지난 때 */
const sinceStart = (minutes: number) => Date.parse('2026-12-19T00:00:00.000Z') + minutes * 60_000;

/** 패널을 그린다 — `readAt` 은 이력을 읽은 때(기본은 실행이 시작한 지 하루 뒤) */
function panel(runs: RegulatoryRun[] = [run()], readAt = sinceStart(24 * 60)) {
  const seed = (qc: QueryClient) => {
    qc.setQueryData(REGULATORY_ADMIN_STATUS_KEY, SOURCES);
    qc.setQueryData(REGULATORY_ADMIN_RUNS_KEY, runs, { updatedAt: readAt });
  };
  return draw(createElement(RegulatoryIngestPanel), { path: '/admin', seed });
}
const settled = (screen: ReturnType<typeof draw>, status: 'success' | 'error' = 'success') => vi.waitFor(() => expect(mutationStates(screen)).toEqual([status]));
const buttonTexts = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => textOf(m[1]));

describe('수집 패널 — 지금 수집 (T-243)', () => {
  it("'전체 지금 수집'은 원천을 정하지 않고 수집 경로를 부른다 — 10분까지 기다리고, 결과를 알린 뒤 상태·이력·고객 화면 조회를 다시 읽는다", async () => {
    http.post.mockReturnValue(ok({ runs: [run(), run({ id: 'run-2', source: 'moleg_law' })], match: MATCH }));
    const screen = panel();
    expect(press(screen, 'regulatory-ingest-run-all')).toBe(true);
    await settled(screen);
    expect(LONG_WAIT.timeout).toBe(600_000);
    expect(http.post.mock.calls).toEqual([['/platform-admin/regulatory/run', {}, LONG_WAIT]]);
    expect(toasts).toEqual([['수집을 마쳤습니다. 성공 2 · 실패 0 · 설정 필요 0\n회사별 맞추기: 변경 기록 14건, 검토 항목 5건, 알림 2건, 실패 0곳', 'success', 8000]]);
    expect(screen.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
  });

  it("'이 원천만 수집'은 누른 줄의 원천만 보낸다", async () => {
    http.post.mockReturnValue(ok({ runs: [run({ source: 'moleg_law' })], match: MATCH }));
    const law = panel();
    expect(all(law, 'regulatory-ingest-run-one')).toHaveLength(2);
    press(law, 'regulatory-ingest-run-one', 1);
    await settled(law);
    const bill = panel();
    press(bill, 'regulatory-ingest-run-one', 0);
    await settled(bill);
    expect(http.post.mock.calls).toEqual([
      ['/platform-admin/regulatory/run', { source: 'moleg_law' }, LONG_WAIT],
      ['/platform-admin/regulatory/run', { source: 'assembly_bill' }, LONG_WAIT],
    ]);
  });

  it('수집은 됐는데 회사별 맞추기를 끝내지 못했으면(match 가 null) 오류 색으로 다시 돌리라고 알린다', async () => {
    http.post.mockReturnValue(ok({ runs: [run()], match: null }));
    const screen = panel();
    press(screen, 'regulatory-ingest-run-all');
    await settled(screen);
    expect(toasts).toEqual([
      ["수집을 마쳤습니다. 성공 1 · 실패 0 · 설정 필요 0\n회사별 맞추기는 끝내지 못했습니다. 검토 항목과 알림이 빠졌을 수 있으니 '회사별 맞추기 다시 돌리기'를 눌러 주세요.", 'error', 8000],
    ]);
  });

  it('실패 — 겹친 실행(409)은 서버가 적어 준 까닭을 안내로, 응답을 받지 못했으면 계속되고 있을 수 있다고, 그 밖은 오류로 알린다. 어느 쪽이든 다시 읽는다', async () => {
    const tryRun = async (answer: Promise<never>) => {
      http.post.mockReturnValue(answer);
      const screen = panel();
      press(screen, 'regulatory-ingest-run-all');
      await settled(screen, 'error');
      expect(screen.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
    };
    await tryRun(refused(409, { statusCode: 409, message: '입법 동향 수집이 이미 진행 중입니다.' }));
    await tryRun(Promise.reject(Object.assign(new Error('timeout of 600000ms exceeded'), { code: 'ECONNABORTED' })));
    await tryRun(refused(504, '<html><h1>504 Gateway Time-out</h1></html>'));
    await tryRun(refused(500, { statusCode: 500, message: 'Internal server error' }));
    expect(toasts).toEqual([
      ['입법 동향 수집이 이미 진행 중입니다.', 'info', 8000],
      ['응답을 받지 못했습니다. 수집은 서버에서 계속되고 있을 수 있으니 잠시 뒤 실행 이력을 확인하세요.', 'info', 8000],
      ['응답을 받지 못했습니다. 수집은 서버에서 계속되고 있을 수 있으니 잠시 뒤 실행 이력을 확인하세요.', 'info', 8000],
      ['수집을 실행하지 못했습니다. 실행 이력과 서버 로그를 확인하세요.', 'error', 8000],
    ]);
  });
});

describe('수집 패널 — 회사별 맞추기 (T-243)', () => {
  it("'회사별 맞추기 다시 돌리기'는 맞추기 경로만 부른다 — 수집을 다시 돌리지 않는다", async () => {
    http.post.mockReturnValue(ok(MATCH));
    const screen = panel();
    press(screen, 'regulatory-ingest-match');
    await settled(screen);
    expect(http.post.mock.calls).toEqual([['/platform-admin/regulatory/match', {}, LONG_WAIT]]);
    expect(toasts).toEqual([['맞추기를 마쳤습니다. 변경 기록 14건, 회사 3곳, 검토 항목 5건, 알림 2건, 실패 0곳', 'success', 8000]]);
    expect(screen.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
  });

  it('실패한 회사가 있으면 오류 색으로 알리고, 요청이 거절되면 맞추기의 안내를 쓴다', async () => {
    http.post.mockReturnValue(ok({ ...MATCH, failed: 1 }));
    const partial = panel();
    press(partial, 'regulatory-ingest-match');
    await settled(partial);
    http.post.mockReturnValue(refused(409, { statusCode: 409, message: BUSY }));
    const busy = panel();
    press(busy, 'regulatory-ingest-match');
    await settled(busy, 'error');
    http.post.mockReturnValue(refused(500, { statusCode: 500, message: 'Internal server error' }));
    const broken = panel();
    press(broken, 'regulatory-ingest-match');
    await settled(broken, 'error');
    expect(toasts).toEqual([
      ['맞추기를 마쳤습니다. 변경 기록 14건, 회사 3곳, 검토 항목 5건, 알림 2건, 실패 1곳', 'error', 8000],
      [BUSY, 'info', 8000],
      ['맞추기를 실행하지 못했습니다. 서버 로그를 확인하세요.', 'error', 8000],
    ]);
    expect(broken.invalidate).toHaveBeenCalledTimes(1);
  });
});

describe("수집 패널 — 이력에 '진행 중'인 수집이 있는 동안 (T-243)", () => {
  const COLLECTING = "실행 이력에 진행 중인 수집이 있습니다. 그 원천과 '전체 지금 수집'은 수집이 끝나거나 시작한 지 30분이 지나면 다시 누를 수 있습니다.";
  const live = (source: RegulatoryRun['source']) => run({ id: `live-${source}`, source, status: 'running', finishedAt: null });
  const locks = (screen: ReturnType<typeof draw>) => ({
    all: one(screen, 'regulatory-ingest-run-all').props.disabled as boolean,
    match: one(screen, 'regulatory-ingest-match').props.disabled as boolean,
    each: all(screen, 'regulatory-ingest-run-one').map((b) => b.props.disabled as boolean),
  });

  it('응답을 받지 못한 뒤처럼 이력에 그 원천의 수집이 진행 중으로 보이면 그 원천과 전체 수집을 잠그고 까닭을 적는다 — 다른 원천과 맞추기는 열어 둔다', async () => {
    http.post.mockReturnValue(ok({ runs: [run()], match: MATCH }));
    const screen = panel([live('moleg_law'), run()], sinceStart(5));
    // SOURCES 의 차례: 국회 법률안, 법제처 법령
    expect(locks(screen)).toEqual({ all: true, match: false, each: [false, true] });
    expect(textOf(screen.html)).toContain(COLLECTING);
    expect(textOf(screen.html)).not.toContain('수집은 몇 분 걸릴 수 있습니다.');
    expect(press(screen, 'regulatory-ingest-run-all')).toBe(false);
    expect(press(screen, 'regulatory-ingest-run-one', 1)).toBe(false);
    expect(mutationStates(screen)).toEqual([]);
    // 서버는 다른 원천의 수집을 받는다
    expect(press(screen, 'regulatory-ingest-run-one', 0)).toBe(true);
    await settled(screen);
    expect(http.post.mock.calls).toEqual([['/platform-admin/regulatory/run', { source: 'assembly_bill' }, LONG_WAIT]]);
  });

  it('두 원천이 모두 진행 중이면 수집 버튼을 모두 잠근다', () => {
    const screen = panel([live('assembly_bill'), live('moleg_law')], sinceStart(1));
    expect(locks(screen)).toEqual({ all: true, match: false, each: [true, true] });
  });

  it('시작한 지 30분이 지나도록 진행 중으로 남은 실행은 잠그지 않는다 — 서버가 다음 수집 때 그 실행을 닫고 새로 시작한다', () => {
    const justBefore = panel([live('moleg_law')], sinceStart(30) - 1);
    expect(locks(justBefore)).toEqual({ all: true, match: false, each: [false, true] });
    const stuck = panel([live('moleg_law')], sinceStart(30));
    expect(locks(stuck)).toEqual({ all: false, match: false, each: [false, false] });
    expect(textOf(stuck.html)).not.toContain('실행 이력에 진행 중인 수집이 있습니다.');
  });

  it('진행 중인 수집이 없으면 잠그지 않고, 이력을 받지 못했으면 남은 옛 이력으로 잠그지 않는다', () => {
    const idle = panel([run()], sinceStart(5));
    expect(locks(idle)).toEqual({ all: false, match: false, each: [false, false] });
    expect(textOf(idle.html)).not.toContain('실행 이력에 진행 중인 수집이 있습니다.');

    const unknown = draw(createElement(RegulatoryIngestPanel), {
      path: '/admin',
      seed: (qc) => {
        qc.setQueryData(REGULATORY_ADMIN_STATUS_KEY, SOURCES);
        qc.getQueryCache()
          .build(qc, { queryKey: REGULATORY_ADMIN_RUNS_KEY })
          .setState({ status: 'error', data: [live('moleg_law')], dataUpdatedAt: sinceStart(5), error: new Error('fail'), fetchStatus: 'idle' });
      },
    });
    expect(locks(unknown)).toEqual({ all: false, match: false, each: [false, false] });
    expect(textOf(unknown.html)).not.toContain('실행 이력에 진행 중인 수집이 있습니다.');
  });

  it('내가 돌린 수집을 기다리는 동안에는 기다리는 안내만 보인다', () => {
    waiting(REGULATORY_MUTATION.run, undefined);
    const screen = panel([live('moleg_law')], sinceStart(5));
    expect(locks(screen)).toEqual({ all: true, match: true, each: [true, true] });
    expect(textOf(screen.html)).toContain('수집은 몇 분 걸릴 수 있습니다. 끝날 때까지 다시 누를 수 없습니다.');
    expect(textOf(screen.html)).not.toContain('실행 이력에 진행 중인 수집이 있습니다.');
  });
});

describe('수집 패널 — 기다리는 동안과 이력 다시 읽기 (T-243)', () => {
  it('수집을 기다리는 동안 버튼을 모두 잠그고, 누른 것만 "수집 중…"으로 그린다', () => {
    waiting(REGULATORY_MUTATION.run, 'moleg_law');
    const screen = panel();
    for (const id of ['regulatory-ingest-run-all', 'regulatory-ingest-match']) expect(press(screen, id), id).toBe(false);
    expect(all(screen, 'regulatory-ingest-run-one').map((b) => b.props.disabled)).toEqual([true, true]);
    expect(buttonTexts(screen.html)).toEqual(['수집 중…', '회사별 맞추기 다시 돌리기', '이 원천만 수집', '수집 중…']);
    expect(textOf(screen.html)).toContain('수집은 몇 분 걸릴 수 있습니다. 끝날 때까지 다시 누를 수 없습니다.');
    expect(mutationStates(screen)).toEqual([]);
  });

  it('맞추기를 기다리는 동안에도 모두 잠근다', () => {
    waiting(REGULATORY_MUTATION.match);
    const screen = panel();
    expect(one(screen, 'regulatory-ingest-run-all').props.disabled).toBe(true);
    expect(one(screen, 'regulatory-ingest-match').props.disabled).toBe(true);
    expect(all(screen, 'regulatory-ingest-run-one').map((b) => b.props.disabled)).toEqual([true, true]);
    expect(buttonTexts(screen.html)).toEqual(['전체 지금 수집', '맞추는 중…', '이 원천만 수집', '이 원천만 수집']);
  });

  it('이력 조회는 20건을, 원천 상태 조회는 상태 경로를 부른다', async () => {
    http.get.mockImplementation((url: string) => (url.endsWith('/runs') ? ok({ runs: [run()] }) : ok({ sources: SOURCES })));
    const screen = panel();
    await screen.qc.refetchQueries({ queryKey: REGULATORY_ADMIN_RUNS_KEY });
    await screen.qc.refetchQueries({ queryKey: REGULATORY_ADMIN_STATUS_KEY });
    expect(http.get.mock.calls).toEqual([['/platform-admin/regulatory/runs', { params: { limit: 20 } }], ['/platform-admin/regulatory/status']]);
    expect(screen.qc.getQueryData(REGULATORY_ADMIN_RUNS_KEY)).toEqual([run()]);
    expect(screen.qc.getQueryData(REGULATORY_ADMIN_STATUS_KEY)).toEqual(SOURCES);
  });

  it('진행 중이던 실행이 끝난 것을 이력에서 알게 되면 원천 상태도 다시 읽는다', async () => {
    http.get.mockReturnValue(ok({ runs: [run()] }));
    const finished = panel([run({ status: 'running', finishedAt: null })]);
    await finished.qc.refetchQueries({ queryKey: REGULATORY_ADMIN_RUNS_KEY });
    expect(finished.invalidate.mock.calls).toEqual([[{ queryKey: REGULATORY_ADMIN_STATUS_KEY }]]);
  });

  it('아직 진행 중이거나 진행 중이던 것이 없었으면 원천 상태를 다시 읽지 않는다', async () => {
    http.get.mockReturnValue(ok({ runs: [run({ status: 'running', finishedAt: null })] }));
    const still = panel([run({ status: 'running', finishedAt: null })]);
    await still.qc.refetchQueries({ queryKey: REGULATORY_ADMIN_RUNS_KEY });
    expect(still.invalidate).not.toHaveBeenCalled();

    http.get.mockReturnValue(ok({ runs: [run(), run({ id: 'run-2' })] }));
    const idle = panel([run()]);
    await idle.qc.refetchQueries({ queryKey: REGULATORY_ADMIN_RUNS_KEY });
    expect(idle.invalidate).not.toHaveBeenCalled();
  });

  it("이력에 '진행 중'이 있는 동안과 내가 돌린 수집을 기다리는 동안 15초마다 이력을 다시 읽는다 — 그 밖에는 읽지 않는다", () => {
    const every = (screen: ReturnType<typeof draw>, runs: RegulatoryRun[] | undefined) =>
      (queryOf(screen, REGULATORY_ADMIN_RUNS_KEY).refetchInterval as (q: { state: { data?: RegulatoryRun[] } }) => number | false)({ state: { data: runs } });
    const idle = panel();
    expect(every(idle, [run()])).toBe(false);
    expect(every(idle, undefined)).toBe(false);
    expect(every(idle, [run(), run({ id: 'run-2', status: 'running', finishedAt: null })])).toBe(15_000);
    waiting(REGULATORY_MUTATION.run, undefined);
    expect(every(panel(), [run()])).toBe(15_000);
    // 맞추기는 이력에 행을 남기지 않는다 — 기다리는 동안 이력을 다시 읽을 까닭이 없다
    resetPress();
    waiting(REGULATORY_MUTATION.match);
    expect(every(panel(), [run()])).toBe(false);
  });
});
