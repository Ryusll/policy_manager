import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { mapSearchItem } from '../apps/api/src/lawgokr/lawgokr.mapper';
import { AssemblyBillClient } from '../apps/api/src/regulatory/assembly-bill.client';
import { assemblyBillPageCacheKey } from '../apps/api/src/regulatory/assembly-cache-keys';
import { daysAgo, memoryCache, setup, type Row } from './regulatoryIngestHarness';

/**
 * 형식이 바뀐 목록은 쓰지 않는다 (T-241, SRS LAW-31·32) — 수집 한 번을 실제 국회 쪽 클라이언트(메모리 캐시에 심은 원천 행)로 돌린다.
 *
 * 막고 싶은 사고:
 * 1. 원천이 날짜 형식을 바꾼 날, 날짜를 읽지 못한 법률안이 모두 접수 단계로 읽혀 문서마다 거짓 단계 변경 기록이 생긴다
 *    (2만 건이 한꺼번에 뒤로 가고 회사마다 틀린 알림이 나간다). 응답의 겉모양은 그대로라 실행은 '성공'으로 끝난다
 * 2. 날짜 칸이 비어 오거나(칸 이름이 바뀌었다) 결과 칸의 말이 바뀐 날도 같다
 * 3. 그렇다고 원천의 정정 한두 건이나 임기 만료 폐기 같은 정상 변화에 수집이 멈춘다
 */
const compact = (date: string) => date.replace(/-/g, '');
/** 열린국회정보 원문 모양의 행 — 50일 전에 제안돼 소관위에 회부된 법률안(새 문서 변경 기록은 생기지 않는다) */
const raw = (n: number, over: Row = {}): Row => ({
  BILL_ID: `PRC_M1UNIT_${n}`,
  BILL_NO: String(2299000 + n),
  BILL_KND: '법률안',
  BILL_NM: '근로기준법 일부개정법률안',
  PPSR_KND: '의원',
  PPSL_DT: daysAgo(50),
  JRCMIT_NM: '정무위원회',
  JRCMIT_CMMT_DT: daysAgo(40),
  ...over,
});
const list = (count: number, over: (n: number) => Row = () => ({})) => Array.from({ length: count }, (_, i) => raw(i + 1, over(i + 1)));

describe('형식이 바뀐 목록 (T-241)', () => {
  const saved = { key: process.env.ASSEMBLY_OPEN_API_KEY, age: process.env.ASSEMBLY_AGE };
  beforeEach(() => {
    delete process.env.ASSEMBLY_OPEN_API_KEY;
    delete process.env.ASSEMBLY_AGE;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [name, value] of [['ASSEMBLY_OPEN_API_KEY', saved.key], ['ASSEMBLY_AGE', saved.age]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  /** 가짜 DB + 실제 국회 쪽 클라이언트. `seed` 는 현재 대수 법률안 목록(원천 행 그대로)을 캐시에 심는다 — 통합 시험의 가짜 원천과 같은 길 */
  function world(o: { laws?: Row[] } = {}) {
    const { cache, store } = memoryCache();
    const client = new AssemblyBillClient(cache as any);
    const s = setup({ assembly: client, laws: o.laws });
    const seed = (rows: Row[]) => void store.set(assemblyBillPageCacheKey('22', 1), { total: rows.length, rows });
    const ingest = async (source: 'assembly_bill' | 'moleg_law' = 'assembly_bill') => (await s.service.run({ trigger: 'schedule', sources: [source] })).runs[0];
    return { ...s, client, store, seed, ingest };
  }
  const stages = (docs: Row[]) => docs.map((d) => d.stage);

  it('날짜 형식이 바뀐 목록은 쓰지 않는다 — 실패로 닫고, 저장된 단계·날짜와 변경 기록은 그대로', async () => {
    const w = world();
    w.seed(list(5));
    expect(await w.ingest()).toMatchObject({ status: 'succeeded', newCount: 5, eventCount: 0 });
    expect(stages(w.db.docs)).toEqual(Array(5).fill('committee'));
    const before = JSON.stringify(w.db.docs);

    // 같은 목록인데 날짜만 20261201 꼴로 왔다 — 그대로 읽으면 5건 모두 날짜 없는 접수 단계가 된다
    w.seed(list(5, () => ({ PPSL_DT: compact(daysAgo(50)), JRCMIT_CMMT_DT: compact(daysAgo(40)) })));
    const run = await w.ingest();
    expect(run).toMatchObject({ status: 'failed', newCount: 0, changedCount: 0, eventCount: 0 });
    expect(run.error).toBe('열린국회정보 응답의 날짜를 읽지 못했습니다(읽지 못한 날짜 칸 10개 / 받은 5행). 응답 형식이 바뀌었는지 확인하세요.');
    expect(JSON.stringify(w.db.docs)).toBe(before);
    expect(w.db.events).toEqual([]);
    expect(w.db.runs[1].detail).toMatchObject({ total: 5, unreadableDates: 10 });
    expect(w.db.runs[1].finishedAt).toBeInstanceOf(Date);
  });

  it('날짜 칸이 비어 온 목록(칸 이름이 바뀌었다)도 쓰지 않는다 — 저장된 단계보다 뒤로 가는 문서가 너무 많다', async () => {
    const w = world();
    w.seed(list(40));
    expect(await w.ingest()).toMatchObject({ status: 'succeeded', newCount: 40 });
    const before = JSON.stringify(w.db.docs);

    // 소관위 회부일 칸이 다른 이름으로 왔다 — 읽지 못한 값은 없는데 40건이 모두 접수로 읽힌다
    w.seed(list(40).map(({ JRCMIT_CMMT_DT, ...rest }) => ({ ...rest, JRCMIT_REFER_DT: JRCMIT_CMMT_DT })));
    const run = await w.ingest();
    expect(run).toMatchObject({ status: 'failed', newCount: 0, changedCount: 0, eventCount: 0 });
    expect(run.error).toBe('열린국회정보 응답대로면 저장된 문서 40건의 단계가 되돌아갑니다(다시 본 40건 가운데). 저장하지 않았습니다 — 응답 형식이 바뀌었는지 확인하세요.');
    expect(JSON.stringify(w.db.docs)).toBe(before);
    expect(w.db.events).toEqual([]);
    expect(w.db.runs[1].detail).toMatchObject({ unreadableDates: 0, undated: 0, regressed: 40 });
  });

  it('결과 칸의 말이 바뀌어 폐기된 법률안이 한꺼번에 되살아나는 목록도 쓰지 않는다', async () => {
    const w = world();
    const dropped = (result: string) => list(20, () => ({ JRCMIT_PROC_DT: daysAgo(30), JRCMIT_PROC_RSLT: result }));
    w.seed(dropped('대안반영폐기'));
    expect(await w.ingest()).toMatchObject({ status: 'succeeded', newCount: 20 });
    expect(stages(w.db.docs)).toEqual(Array(20).fill('discarded'));

    w.seed(dropped('D04')); // 같은 뜻이 코드 값으로 왔다 — 폐기로 읽지 못하면 소관위 심사 중으로 되살아난다
    const run = await w.ingest();
    expect(run).toMatchObject({ status: 'failed', eventCount: 0, error: expect.stringContaining('20건의 단계가 되돌아갑니다') });
    expect(stages(w.db.docs)).toEqual(Array(20).fill('discarded'));
  });

  it('제안일이 빈 법률안이 너무 많으면 처음 수집이어도 쓰지 않는다 — 새 법률안 알림이 조용히 빠진다', async () => {
    const w = world();
    // 40건 가운데 5건의 제안일 칸이 비어 왔다
    w.seed(list(40, (n) => (n <= 5 ? { PPSL_DT: null } : {})));
    const run = await w.ingest();
    expect(run).toMatchObject({ status: 'failed', newCount: 0 });
    expect(run.error).toBe('열린국회정보 응답에 제안일이 없는 문서가 너무 많습니다(5건 / 40건). 응답 형식이 바뀌었는지 확인하세요.');
    expect(w.db.docs).toEqual([]);
    expect(w.db.runs[0].detail).toMatchObject({ undated: 5 });
  });

  it('원천의 정정 한두 건은 그대로 반영한다 — 한 건이 뒤로 갔다고 수집을 멈추지 않는다', async () => {
    const w = world();
    w.seed(list(40));
    await w.ingest();
    // 1번은 회부일이 지워졌고(정정), 2번은 소관위를 통과했다. 3번은 날짜 하나가 깨져 왔다
    w.seed(list(40, (n) => (n === 1 ? { JRCMIT_CMMT_DT: null } : n === 2 ? { JRCMIT_PROC_DT: daysAgo(1), JRCMIT_PROC_RSLT: '원안가결' } : n === 3 ? { JRCMIT_PRSNT_DT: '2026-13-45' } : {})));
    const run = await w.ingest();
    expect(run).toMatchObject({ status: 'succeeded', changedCount: 2, eventCount: 2, error: null });
    expect(w.db.events.map((e) => [e.fromStage, e.toStage])).toEqual([
      ['committee', 'proposed'],
      ['committee', 'committee_passed'],
    ]);
    // 문턱 아래의 수치도 실행 기록에 남긴다 — 조금씩 늘어나는 것을 볼 수 있게
    expect(w.db.runs[1].detail).toMatchObject({ unreadableDates: 1, undated: 0, regressed: 1 });
  });

  it('임기가 끝나 계류 법률안이 한꺼번에 폐기되는 것은 앞으로 가는 변화다 — 막지 않는다', async () => {
    const w = world();
    w.seed(list(40));
    await w.ingest();
    w.seed(list(40, () => ({ RGS_CONF_RSLT: '임기만료폐기' })));
    const run = await w.ingest();
    expect(run).toMatchObject({ status: 'succeeded', changedCount: 40, eventCount: 40 });
    expect(stages(w.db.docs)).toEqual(Array(40).fill('discarded'));
    expect(w.db.runs[1].detail).toMatchObject({ regressed: 0 });
  });

  it('공포일을 읽지 못한 법령이 너무 많으면 법제처 쪽도 쓰지 않는다', async () => {
    // 공포일자가 다른 꼴(2026.12.01)로 왔다 — 그대로 저장하면 공포일 없는 문서가 되고 새 법령 알림이 빠진다
    const laws = [1, 2, 3, 4, 5, 6].map((n) => mapSearchItem({ 법령일련번호: String(270000 + n), 법령ID: '001872', 법령명한글: `시험법${n}`, 법령구분명: '법률', 공포일자: daysAgo(5).replace(/-/g, '.'), 시행일자: compact(daysAgo(-10)) }));
    const w = world({ laws });
    const run = await w.ingest('moleg_law');
    expect(run).toMatchObject({ status: 'failed', newCount: 0 });
    expect(run.error).toBe('법제처 응답에 공포일이 없는 문서가 너무 많습니다(6건 / 6건). 응답 형식이 바뀌었는지 확인하세요.');
    expect(w.db.docs).toEqual([]);
    // 법제처 쪽 실행 기록에도 수치를 남긴다 — 문턱 아래에서 조금씩 느는 것을 볼 수 있게
    expect(w.db.runs[0].detail).toMatchObject({ undated: 6, skipped: 0 });
  });

  it('날짜로 읽지 못한 칸 수를 목록과 함께 돌려준다 — 받은 쪽을 캐시에서 다시 읽어도 같은 수다', async () => {
    process.env.ASSEMBLY_OPEN_API_KEY = 'unit-test-assembly-key';
    const rows = [raw(1, { PPSL_DT: '20261201' }), raw(2, { JRCMIT_CMMT_DT: '2026.12.01', PROM_DT: 20261201 }), raw(3)];
    let calls = 0;
    vi.stubGlobal('fetch', () => {
      calls += 1;
      const body = { ALLBILLV2: [{ head: [{ list_total_count: rows.length }, { RESULT: { CODE: 'INFO-000' } }] }, { row: rows }] };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    });
    const { client } = world();
    const first = await client.listBills();
    expect(first).toMatchObject({ total: 3, cachedPages: 0, unreadableDates: 3 });
    expect([first.rows[0].PPSL_DT, first.rows[1].JRCMIT_CMMT_DT, first.rows[1].PROM_DT, first.rows[2].PPSL_DT]).toEqual([null, null, null, daysAgo(50)]);
    // 캐시에는 이미 비운 행이 들어 있다 — 다시 읽을 때 세면 0 이 된다. 받을 때 센 수를 함께 둔다
    const again = await client.listBills();
    expect(again).toMatchObject({ cachedPages: 1, unreadableDates: 3 });
    expect(calls).toBe(1);
  });
});
