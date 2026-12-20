import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { AssemblyBillClient } from '../apps/api/src/regulatory/assembly-bill.client';
import { ASSEMBLY_CACHE_TTL_SECONDS, assemblyBillPageCacheKey } from '../apps/api/src/regulatory/assembly-cache-keys';
import { assemblyCodeFailure, isSampleResponse, parseAssemblyResponse } from '../apps/api/src/regulatory/assembly-response';
import { IngestSourceError } from '../apps/api/src/regulatory/regulatory-ingest.errors';

/**
 * 열린국회정보 수집 (T-241, SRS LAW-31, ADR-0030) — 응답 판정과 목록 받기.
 *
 * 막고 싶은 사고:
 * 1. 인증키 없이 불러 견본 5건을 받고 그것을 수집으로 저장한다('소식 없음'과 '못 받음'이 섞인다)
 * 2. 오류가 HTTP 200 으로 오는데 상태 코드만 보고 성공으로 읽는다
 * 3. 받다 만 목록으로 비교해, 못 받은 쪽의 법률안이 바뀌지 않은 것으로 남는다
 * 4. 인증키가 실행 기록의 사유나 캐시에 실린다
 */
const KEY = 'unit-test-assembly-key';
const ok = (total: number | string, rows: unknown[]) => ({
  ALLBILLV2: [{ head: [{ list_total_count: total }, { RESULT: { CODE: 'INFO-000', MESSAGE: '정상 처리되었습니다.' } }] }, { row: rows }],
});
const coded = (code: string, message = '') => ({ RESULT: { CODE: code, MESSAGE: message } });
const bill = (n: number) => ({ BILL_ID: `PRC_UNIT${String(n).padStart(6, '0')}`, BILL_NO: String(2200000 + n), BILL_KND: '법률안', BILL_NM: `시험법 일부개정법률안`, PPSL_DT: '2026-12-01', LINK_URL: 'https://example.invalid/x' });
const bills = (from: number, count: number) => Array.from({ length: count }, (_, i) => bill(from + i));

describe('열린국회정보 응답 판정 (T-241)', () => {
  it('정상 응답 — 전체 건수와 행. 전체 건수가 숫자 문자열이어도 읽는다', () => {
    expect(parseAssemblyResponse(ok(23550, bills(1, 3)), 'ALLBILLV2')).toMatchObject({ kind: 'ok', total: 23550 });
    expect(parseAssemblyResponse(ok('7', bills(1, 3)), 'ALLBILLV2')).toMatchObject({ kind: 'ok', total: 7 });
    const page = parseAssemblyResponse(ok(3, bills(1, 3)), 'ALLBILLV2');
    expect(page.kind === 'ok' && page.rows).toHaveLength(3);
  });

  it('자료 없음(INFO-200)과 오류 코드는 HTTP 200 본문의 결과 코드로 가른다', () => {
    expect(parseAssemblyResponse(coded('INFO-200', '해당하는 데이터가 없습니다.'), 'ALLBILLV2')).toEqual({ kind: 'empty' });
    expect(parseAssemblyResponse(coded('ERROR-290', '인증키가 유효하지 않습니다.'), 'ALLBILLV2')).toEqual({ kind: 'error', code: 'ERROR-290' });
    expect(parseAssemblyResponse(coded('ERROR-337'), 'ALLBILLV2')).toEqual({ kind: 'error', code: 'ERROR-337' });
    // 서비스 상자 안의 머리에 오류 코드가 실려 와도 같다
    expect(parseAssemblyResponse({ ALLBILLV2: [{ head: [{ RESULT: { CODE: 'ERROR-500' } }] }] }, 'ALLBILLV2')).toEqual({ kind: 'error', code: 'ERROR-500' });
  });

  it('아는 모양이 아니면 0건이 아니라 읽지 못한 것이다', () => {
    for (const body of [null, 'x', {}, [], { ALLBILLV2: 'x' }, { ALLBILLV2: [{ row: bills(1, 2) }] }, ok('많음', bills(1, 2)), coded('정상'), coded('INFO-000')]) {
      expect(parseAssemblyResponse(body, 'ALLBILLV2')).toEqual({ kind: 'unreadable' });
    }
  });

  it('견본 응답 — 5건보다 많이 청했는데 5건만 오고 전체는 그보다 많다', () => {
    expect(isSampleResponse(23550, 5, 1000)).toBe(true);
    expect(isSampleResponse(5, 5, 1000)).toBe(false); // 전체가 정말 5건
    expect(isSampleResponse(3, 3, 1000)).toBe(false);
    expect(isSampleResponse(23550, 1000, 1000)).toBe(false);
    expect(isSampleResponse(23550, 5, 5)).toBe(false); // 5건을 청했다
  });

  it('결과 코드 → 사유. 인증키 거절은 설정 필요가 아니라 실패이고, 상대가 준 문구는 싣지 않는다', () => {
    const rejected = assemblyCodeFailure('ERROR-290');
    expect(rejected).toBeInstanceOf(IngestSourceError);
    expect(rejected).toMatchObject({ status: 'failed', message: '열린국회정보가 인증키를 받아들이지 않았습니다(ERROR-290).' });
    expect(assemblyCodeFailure('INFO-300')).toMatchObject({ status: 'failed', message: expect.stringContaining('인증키를 받아들이지') });
    expect(assemblyCodeFailure('ERROR-337')).toMatchObject({ status: 'failed', message: '열린국회정보의 하루 호출 한도를 넘었습니다(ERROR-337).' });
    for (const code of ['ERROR-300', 'ERROR-336', 'ERROR-500', 'ERROR-600']) {
      expect(assemblyCodeFailure(code)).toMatchObject({ status: 'failed', message: `열린국회정보가 오류로 답했습니다(${code}).` });
    }
  });
});

describe('AssemblyBillClient.listBills (T-241)', () => {
  const saved = { key: process.env.ASSEMBLY_OPEN_API_KEY, age: process.env.ASSEMBLY_AGE };
  beforeEach(() => {
    process.env.ASSEMBLY_OPEN_API_KEY = KEY;
    delete process.env.ASSEMBLY_AGE;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [name, value] of [['ASSEMBLY_OPEN_API_KEY', saved.key], ['ASSEMBLY_AGE', saved.age]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  function client() {
    const store = new Map<string, unknown>();
    const ttls = new Map<string, number>();
    const cache: any = {
      get: (k: string) => Promise.resolve(store.get(k) ?? null),
      set: (k: string, v: unknown, ttl: number) => (store.set(k, v), ttls.set(k, ttl), Promise.resolve()),
    };
    const c = new AssemblyBillClient(cache);
    c.retryDelaysMs = [0, 0];
    return { c, store, ttls };
  }

  /** 가짜 열린국회정보 — 호출마다 `answer(쪽 번호, 몇 번째 호출)` 이 준 본문을 돌려준다. Response 를 주면 그대로, Error 를 주면 연결 실패 */
  function stub(answer: (page: number, call: number) => unknown) {
    const calls: { url: URL; headers: Record<string, string> }[] = [];
    vi.stubGlobal('fetch', (url: string | URL, init?: { headers?: Record<string, string> }) => {
      const u = new URL(String(url));
      calls.push({ url: u, headers: init?.headers ?? {} });
      const got = answer(Number(u.searchParams.get('pIndex')), calls.length);
      if (got instanceof Error) return Promise.reject(got);
      return Promise.resolve(got instanceof Response ? got : new Response(JSON.stringify(got), { status: 200 }));
    });
    return calls;
  }

  const failure = async (c: AssemblyBillClient): Promise<IngestSourceError> => {
    const error = await c.listBills().then(
      () => null,
      (e) => e,
    );
    expect(error).toBeInstanceOf(IngestSourceError);
    return error;
  };

  it('인증키가 없으면 부르지 않고 설정 필요로 끝낸다', async () => {
    delete process.env.ASSEMBLY_OPEN_API_KEY;
    const calls = stub(() => ok(23550, bills(1, 5)));
    const { c } = client();
    expect(await failure(c)).toMatchObject({ status: 'not_configured', message: '인증키가 없어 수집하지 않았습니다.' });
    expect(calls).toHaveLength(0);
  });

  it('현재 대수의 법률안을 1,000건씩 끝까지 받는다 — 요청 값, 브라우저 User-Agent, 쪽마다 캐시(5분 안쪽)', async () => {
    const calls = stub((page) => ok(2300, bills((page - 1) * 1000 + 1, page === 3 ? 300 : 1000)));
    const { c, store, ttls } = client();
    const list = await c.listBills();
    expect(list).toMatchObject({ total: 2300, age: '22', pages: 3, cachedPages: 0, retries: 0, restarts: 0 });
    expect(list.rows).toHaveLength(2300);
    expect(list.rows[2299].BILL_ID).toBe('PRC_UNIT002300');

    expect(calls.map((x) => x.url.searchParams.get('pIndex'))).toEqual(['1', '2', '3']);
    const q = calls[0].url.searchParams;
    expect(calls[0].url.pathname).toMatch(/\/portal\/openapi\/ALLBILLV2$/);
    expect({ KEY: q.get('KEY'), Type: q.get('Type'), pSize: q.get('pSize'), ERACO: q.get('ERACO'), BILL_KND: q.get('BILL_KND') }).toEqual({
      KEY,
      Type: 'json',
      pSize: '1000',
      ERACO: '제22대', // 숫자만 보내면 '자료 없음'으로 답한다(2026-12-19 실호출)
      BILL_KND: '법률안',
    });
    expect(calls[0].headers['User-Agent']).toMatch(/^Mozilla\/5\.0/);

    expect([...store.keys()]).toEqual([1, 2, 3].map((p) => assemblyBillPageCacheKey('22', p)));
    expect(ASSEMBLY_CACHE_TTL_SECONDS).toBeLessThan(300);
    expect([...ttls.values()]).toEqual([ASSEMBLY_CACHE_TTL_SECONDS, ASSEMBLY_CACHE_TTL_SECONDS, ASSEMBLY_CACHE_TTL_SECONDS]);
    // 캐시에는 우리가 읽는 칸만 — 인증키도 원천의 링크도 없다
    const cached = JSON.stringify([...store.values()]);
    expect(cached).not.toContain(KEY);
    expect(cached).not.toContain('LINK_URL');
  });

  it('받을 대수는 환경 값으로 바꾼다. 숫자가 아니면 부르지 않고 실패', async () => {
    process.env.ASSEMBLY_AGE = '21';
    const calls = stub(() => ok(2, bills(1, 2)));
    const { c } = client();
    expect((await c.listBills()).age).toBe('21');
    expect(calls[0].url.searchParams.get('ERACO')).toBe('제21대');

    process.env.ASSEMBLY_AGE = '제22대';
    expect(await failure(c)).toMatchObject({ status: 'failed', message: '국회 대수 설정이 숫자가 아닙니다.' });
    expect(calls).toHaveLength(1);
  });

  it('캐시를 인증키 검사보다 먼저 본다 — 캐시에 있는 쪽은 키 없이도 읽는다', async () => {
    delete process.env.ASSEMBLY_OPEN_API_KEY;
    const calls = stub(() => ok(0, []));
    const { c, store } = client();
    store.set(assemblyBillPageCacheKey('22', 1), { total: 2, rows: bills(1, 2) });
    const list = await c.listBills();
    expect(list).toMatchObject({ total: 2, cachedPages: 1 });
    expect(list.rows.map((r) => r.BILL_ID)).toEqual(['PRC_UNIT000001', 'PRC_UNIT000002']);
    expect(calls).toHaveLength(0);
  });

  it('견본 응답(5건)은 수집으로 받지 않는다 — 인증키가 있는데 왔으면 실패, 키 없이 캐시에서 읽은 것만 설정 필요', async () => {
    const calls = stub(() => ok(23550, bills(1, 5)));
    const { c, store } = client();
    const sample = (status: string) => ({ status, message: '견본 응답(5건)만 와서 수집하지 않았습니다. 인증키를 확인하세요.' });
    expect(await failure(c)).toMatchObject(sample('failed')); // 키가 먹지 않은 것이다 — cron 이 종료 코드로 알려야 한다
    expect([calls.length, store.size]).toEqual([1, 0]); // 다시 부르지 않고, 견본은 캐시에도 넣지 않는다
    store.set(assemblyBillPageCacheKey('22', 1), { total: 23550, rows: bills(1, 5) });
    expect(await failure(c)).toMatchObject(sample('failed'));
    delete process.env.ASSEMBLY_OPEN_API_KEY;
    expect(await failure(c)).toMatchObject(sample('not_configured'));
  });

  it('전체가 정말 5건이면 견본이 아니다', async () => {
    stub(() => ok(5, bills(1, 5)));
    const { c } = client();
    expect((await c.listBills()).rows).toHaveLength(5);
  });

  it('연결 실패·HTTP 5xx 는 3번까지 부른다 — 두 번 실패하고 세 번째에 받으면 성공', async () => {
    const calls = stub((_page, call) => (call === 1 ? new TypeError('fetch failed') : call === 2 ? new Response('down', { status: 503 }) : ok(2, bills(1, 2))));
    const { c } = client();
    const list = await c.listBills();
    expect(list).toMatchObject({ total: 2, retries: 2 });
    expect(calls).toHaveLength(3);
  });

  it('세 번 모두 실패하면 실패로 끝낸다 — 사유에는 고정 문구와 상태 코드만', async () => {
    const calls = stub(() => new Response('upstream down', { status: 502 }));
    const { c } = client();
    expect(await failure(c)).toMatchObject({ status: 'failed', message: '열린국회정보가 오류로 답했습니다(HTTP 502, 3번 시도).' });
    expect(calls).toHaveLength(3);

    // 연결 오류의 원문에 주소가 실려 와도 인증키는 사유에도 로그에도 남지 않는다
    const logged: string[] = [];
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => void logged.push(String(message)));
    const calls2 = stub(() => new TypeError(`fetch failed: https://open.assembly.go.kr/portal/openapi/ALLBILLV2?KEY=${KEY}&Type=json`));
    const error = await failure(c);
    warn.mockRestore();
    expect(error).toMatchObject({ status: 'failed', message: '열린국회정보에 연결하지 못했습니다(3번 시도).' });
    expect(JSON.stringify({ m: error.message, d: error.detail ?? null })).not.toContain(KEY);
    expect(calls2).toHaveLength(3);
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join('\n')).not.toContain(KEY);
    expect(logged.join('\n')).toContain('KEY=***');
  });

  it('오류 코드와 HTTP 4xx 는 다시 부르지 않는다', async () => {
    const calls = stub(() => coded('ERROR-290', '인증키가 유효하지 않습니다. 인증키를 확인하십시오!'));
    const { c, store } = client();
    expect(await failure(c)).toMatchObject({ status: 'failed', message: '열린국회정보가 인증키를 받아들이지 않았습니다(ERROR-290).' });
    expect(calls).toHaveLength(1);
    expect(store.size).toBe(0);

    const calls2 = stub(() => new Response('Bad Request', { status: 400 }));
    expect(await failure(c)).toMatchObject({ status: 'failed', message: '열린국회정보가 요청을 거절했습니다(HTTP 400).' });
    expect(calls2).toHaveLength(1);

    const calls3 = stub(() => new Response('<html>점검 중</html>', { status: 200 }));
    expect(await failure(c)).toMatchObject({ status: 'failed', message: expect.stringContaining('응답을 읽지 못했습니다') });
    expect(calls3).toHaveLength(1);
  });

  it('첫 쪽이 자료 없음이면 0건 성공이 아니라 실패다 — 대수 설정을 확인하게 한다', async () => {
    stub(() => coded('INFO-200', '해당하는 데이터가 없습니다.'));
    const { c } = client();
    expect(await failure(c)).toMatchObject({ status: 'failed', message: expect.stringContaining('국회 대수 설정을 확인하세요') });
    stub(() => ok(0, []));
    expect(await failure(c)).toMatchObject({ status: 'failed', message: expect.stringContaining('국회 대수 설정을 확인하세요') });
  });

  it('받는 사이 목록이 바뀌면(전체 건수가 달라진다) 캐시를 읽지 않고 처음부터 다시 받는다', async () => {
    // 첫 벌: 1쪽은 전체 1500, 2쪽은 그 사이 한 건이 늘어 1501. 다시 받은 벌은 두 쪽 모두 1501
    const calls = stub((page, call) => ok(call === 1 ? 1500 : 1501, bills((page - 1) * 1000 + 1, page === 1 ? 1000 : 501)));
    const { c, store } = client();
    const list = await c.listBills();
    expect(list).toMatchObject({ total: 1501, pages: 2, restarts: 1, cachedPages: 0 });
    expect(list.rows).toHaveLength(1501);
    expect(calls.map((x) => x.url.searchParams.get('pIndex'))).toEqual(['1', '2', '1', '2']);
    expect((store.get(assemblyBillPageCacheKey('22', 1)) as { total: number }).total).toBe(1501); // 다시 받은 쪽으로 덮었다
  });

  it('다시 받아도 어긋나면 실패 — 받다 만 목록을 돌려주지 않는다', async () => {
    const drifting = stub((page) => ok(page === 1 ? 1500 : 1501, bills((page - 1) * 1000 + 1, page === 1 ? 1000 : 501)));
    const first = await failure(client().c);
    expect(first).toMatchObject({ status: 'failed', message: expect.stringContaining('전체 건수가 바뀌었습니다'), detail: { restarts: 2 } });
    expect(drifting).toHaveLength(6); // 세 벌

    const short = stub((page) => ok(1500, bills((page - 1) * 1000 + 1, page === 1 ? 1000 : 300)));
    expect(await failure(client().c)).toMatchObject({ status: 'failed', message: '열린국회정보 목록을 끝까지 받지 못했습니다(받은 1300건 / 전체 1500건).' });
    expect(short).toHaveLength(6);

    stub((page) => (page === 1 ? ok(1500, bills(1, 1000)) : coded('INFO-200')));
    expect(await failure(client().c)).toMatchObject({ status: 'failed', message: expect.stringContaining('2쪽에 자료 없음') });
  });

  it('건수는 맞는데 같은 의안ID 가 겹쳐 오면(그만큼 다른 행이 빠진 목록) 다시 받고, 그래도 겹치면 실패 — 돌려주지 않는다', async () => {
    // 2쪽 첫 행이 1쪽 마지막 행과 같다 — 받는 사이 순서가 바뀌어 1001번이 빠졌다
    const twice = (page: number) => ok(1500, page === 1 ? bills(1, 1000) : [bill(1000), ...bills(1002, 499)]);
    const calls = stub((page, call) => (call <= 2 ? twice(page) : ok(1500, bills((page - 1) * 1000 + 1, page === 1 ? 1000 : 500))));
    expect(await client().c.listBills()).toMatchObject({ total: 1500, restarts: 1 });
    expect(calls).toHaveLength(4);
    stub(twice);
    expect(await failure(client().c)).toMatchObject({ status: 'failed', message: expect.stringContaining('같은 법률안이 겹쳐 왔습니다(1건)'), detail: { restarts: 2 } });
  });

  it('캐시에서 읽은 목록이 어긋났는데 인증키가 없으면 다시 받지 않고 실패로 끝낸다', async () => {
    delete process.env.ASSEMBLY_OPEN_API_KEY;
    const calls = stub(() => ok(3, bills(1, 3)));
    const { c, store } = client();
    store.set(assemblyBillPageCacheKey('22', 1), { total: 9, rows: bills(1, 7) });
    expect(await failure(c)).toMatchObject({ status: 'failed', message: '열린국회정보 목록을 끝까지 받지 못했습니다(받은 7건 / 전체 9건).', detail: { restarts: 0 } });
    expect(calls).toHaveLength(0);
  });

  it('쪽 수 상한과 시간 상한을 넘으면 받다 말지 않고 실패로 알린다', async () => {
    stub(() => ok(60_001, bills(1, 1000)));
    const { c } = client();
    expect(await failure(c)).toMatchObject({ status: 'failed', message: expect.stringContaining('수집 상한(60000건)') });

    stub((page) => ok(2300, bills((page - 1) * 1000 + 1, 1000)));
    const slow = client().c;
    slow.budgetMs = -1;
    expect(await failure(slow)).toMatchObject({ status: 'failed', message: expect.stringContaining('시간 상한') });
  });
});
