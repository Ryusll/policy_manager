import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RegulatoryRun } from '../apps/web/src/api/regulatoryAdmin';
import { RUN_ABANDONED_MS, collectingSources, runsJustFinished } from '../apps/web/src/lib/regulatoryIngest';

/*
 * 수집 패널이 실행 이력에서 읽어 내는 것(T-243, SRS LAW-31) — 진행 중이던 실행이 끝났는가(원천 상태를 다시 읽을 때),
 * 지금 수집 중인 원천은 어디인가(그 원천의 수집 버튼을 잠글 때). lib/regulatoryIngest 의 순수 함수만 본다 —
 * 패널이 이 판정을 어디에 쓰는지는 tests/trendsWiringAdmin.test.ts 가 본다.
 */
const run = (over: Partial<RegulatoryRun> = {}): RegulatoryRun => ({
  id: 'run-1',
  source: 'assembly_bill',
  trigger: 'schedule',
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

describe('실행 이력에서 읽어 내는 것 (T-243)', () => {
  it('진행 중이던 실행이 끝났는지 — 앞서 읽은 이력에는 진행 중이 있었고 새로 읽은 이력에는 없을 때만', () => {
    const running = run({ id: 'r2', status: 'running', finishedAt: null });
    expect(runsJustFinished([run(), running], [run(), run({ id: 'r2' })])).toBe(true);
    expect(runsJustFinished([running], [run({ id: 'r2', status: 'failed' })])).toBe(true);
    // 아직 진행 중이거나(다른 실행이 이어 돌아도), 진행 중이던 것이 없었거나, 처음 읽은 이력이면 아니다
    expect(runsJustFinished([running], [running])).toBe(false);
    expect(runsJustFinished([running], [run({ id: 'r2' }), run({ id: 'r3', status: 'running' })])).toBe(false);
    expect(runsJustFinished([run()], [run(), run({ id: 'r2' })])).toBe(false);
    expect(runsJustFinished(undefined, [run()])).toBe(false);
    expect(runsJustFinished([running], [])).toBe(true);
  });

  it("지금 수집 중인 원천 — 이력을 읽은 때에 '진행 중'이고 시작한 지 30분이 안 된 실행이 있는 원천만(서버가 그 원천의 수집을 받지 않는 동안)", () => {
    const START = '2026-12-19T00:00:00.000Z';
    const after = (ms: number) => Date.parse(START) + ms;
    const running = (source: RegulatoryRun['source'], startedAt = START) => run({ id: `live-${source}`, source, status: 'running', startedAt, finishedAt: null });
    expect(RUN_ABANDONED_MS).toBe(30 * 60 * 1000);
    expect([...collectingSources([running('moleg_law'), run()], after(5 * 60_000))]).toEqual(['moleg_law']);
    expect([...collectingSources([running('assembly_bill'), running('moleg_law')], after(0))].sort()).toEqual(['assembly_bill', 'moleg_law']);
    // 30분이 지나도록 끝나지 않은 실행은 서버가 다음 수집 때 닫는다 — 그 원천의 수집을 막지 않는다
    expect([...collectingSources([running('moleg_law')], after(RUN_ABANDONED_MS - 1))]).toEqual(['moleg_law']);
    expect([...collectingSources([running('moleg_law')], after(RUN_ABANDONED_MS))]).toEqual([]);
    // 내 시계가 서버보다 늦어 시작한 때가 앞날로 보여도 진행 중이다
    expect([...collectingSources([running('moleg_law')], after(-90_000))]).toEqual(['moleg_law']);
    // 끝난 실행, 빈 이력, 받지 못한 이력, 읽을 수 없는 시각은 잠그지 않는다
    expect([...collectingSources([run(), run({ id: 'r2', status: 'failed' }), run({ id: 'r3', status: 'not_configured' })], after(0))]).toEqual([]);
    expect([...collectingSources([], after(0))]).toEqual([]);
    expect([...collectingSources(undefined, after(0))]).toEqual([]);
    expect([...collectingSources([running('moleg_law', '모름')], after(0))]).toEqual([]);
  });
});

/*
 * 웹은 서버 소스를 가져다 쓸 수 없어 '끝나지 못한 실행으로 보는 시간'을 옮겨 적는다. 수집 구현이 이 작업 트리에 들어온 뒤에야
 * 견줄 수 있다 — 화면 작업만 있는 트리의 수집 서비스는 뼈대뿐이다. 그동안에는 건너뛴다(합친 트리에서 실제로 도는지, 곧 건너뛴
 * 것이 0건인지 확인할 것)
 */
const API = join(__dirname, '..', 'apps/api/src/regulatory');

describe.skipIf(!existsSync(join(API, 'regulatory-collect.ts')))('웹이 옮겨 적은 시간이 서버와 같다 (T-243)', () => {
  it("끝나지 못한 실행으로 보는 시간 — 서버가 '진행 중'으로 남은 실행을 닫는 시간과 같다", () => {
    const found = readFileSync(join(API, 'regulatory-ingest.service.ts'), 'utf8').match(/const STALE_RUN_MS = ([\d_ *]+);/);
    expect(found, '수집 서비스에서 STALE_RUN_MS 를 찾지 못했다').not.toBeNull();
    const ms = (found?.[1] ?? '').split('*').reduce((product, part) => product * Number(part.trim().replace(/_/g, '')), 1);
    expect(RUN_ABANDONED_MS).toBe(ms);
  });
});
