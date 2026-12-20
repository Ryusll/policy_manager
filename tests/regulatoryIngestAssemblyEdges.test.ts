import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { AssemblyBillClient } from '../apps/api/src/regulatory/assembly-bill.client';
import { parseAssemblyResponse } from '../apps/api/src/regulatory/assembly-response';
import { IngestSourceError, causeCode, safeErrorText } from '../apps/api/src/regulatory/regulatory-ingest.errors';
import { memoryCache } from './regulatoryIngestHarness';

/**
 * 열린국회정보 수집의 경계 (T-241, SRS LAW-31) — 검토에서 나온 것들. 기본 흐름은 `regulatoryIngestAssembly.test.ts`.
 *
 * 막고 싶은 사고:
 * 1. 운영 서버에서 열린국회정보에 닿지 않는데 로그에 'fetch failed' 뿐이라 원인(이름 풀이·연결 거절·인증서)을 가를 수 없다
 * 2. 인증값이 `?KEY=` 가 아닌 꼴(`;KEY=`, `&amp;KEY=`, JSON)로 오류 글에 실려 로그에 남는다
 * 3. 한 건짜리 쪽이 객체 하나로 와서 0행으로 읽힌다
 * 4. 같은 의안ID 가 겹쳐 실패했는데 어느 법률안인지 몰라, 원천 자료가 원래 그런지 확인할 수 없다
 */
const KEY = 'unit-test-assembly-key';
const OC = 'unit-test-oc';
const ok = (total: number, row: unknown) => ({ ALLBILLV2: [{ head: [{ list_total_count: total }, { RESULT: { CODE: 'INFO-000', MESSAGE: '정상 처리되었습니다.' } }] }, { row }] });
const bill = (n: number) => ({ BILL_ID: `PRC_EDGE${String(n).padStart(6, '0')}`, BILL_NO: String(2200000 + n), BILL_KND: '법률안', BILL_NM: '시험법 일부개정법률안', PPSL_DT: '2026-12-01' });

describe('로그에 남길 오류 글 safeErrorText · causeCode (T-241)', () => {
  const saved = { key: process.env.ASSEMBLY_OPEN_API_KEY, oc: process.env.LAW_GO_KR_OC };
  beforeEach(() => {
    delete process.env.ASSEMBLY_OPEN_API_KEY;
    delete process.env.LAW_GO_KR_OC;
  });
  afterEach(() => {
    for (const [name, value] of [['ASSEMBLY_OPEN_API_KEY', saved.key], ['LAW_GO_KR_OC', saved.oc]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('인증값은 앞 구분자가 무엇이든 가린다 — ?·&·;·&amp;, 이름만 온 꼴, 주소에 다시 실린 꼴', () => {
    const cases: [string, string][] = [
      ['GET /ALLBILLV2?KEY=abc123&Type=json', 'GET /ALLBILLV2?KEY=***&Type=json'],
      ['GET /lawSearch.do?target=eflaw&OC=abc123&type=JSON', 'GET /lawSearch.do?target=eflaw&OC=***&type=JSON'],
      ['/ALLBILLV2;KEY=abc123;Type=json', '/ALLBILLV2;KEY=***;Type=json'],
      ['/ALLBILLV2?Type=json&amp;KEY=abc123&amp;pIndex=1', '/ALLBILLV2?Type=json&amp;KEY=***&amp;pIndex=1'],
      ['KEY=abc123', 'KEY=***'],
      ['oc=abc123 denied', 'oc=*** denied'],
      ['redirect=https%3A%2F%2Fx%2FALLBILLV2%3FKEY%3Dabc123', 'redirect=https%3A%2F%2Fx%2FALLBILLV2%3FKEY%3D***'],
    ];
    for (const [text, masked] of cases) expect(safeErrorText(text), text).toBe(masked);
  });

  it('JSON·설정 줄 꼴과 KEY 로 끝나는 다른 이름도 가린다', () => {
    expect(safeErrorText('body {"KEY":"abc123","Type":"json"}')).toBe('body {"KEY":"***","Type":"json"}');
    expect(safeErrorText("params { KEY: 'abc123', OC: 'def456' }")).toBe("params { KEY: '***', OC: '***' }");
    expect(safeErrorText('ASSEMBLY_OPEN_API_KEY=abc123 LAW_GO_KR_OC=def456')).toBe('ASSEMBLY_OPEN_API_KEY=*** LAW_GO_KR_OC=***');
    expect(safeErrorText('?serviceKey=abc123&apikey=def456')).toBe('?serviceKey=***&apikey=***');
  });

  it('서버에 넣어 둔 인증값은 이름 없이 글에 실려도 가린다 — 주소에 실린 꼴도', () => {
    process.env.ASSEMBLY_OPEN_API_KEY = 'a/b+c=1234';
    process.env.LAW_GO_KR_OC = OC;
    expect(safeErrorText('invalid token a/b+c=1234 rejected')).toBe('invalid token *** rejected');
    expect(safeErrorText(`path /${encodeURIComponent('a/b+c=1234')}/x`)).toBe('path /***/x');
    expect(safeErrorText(new Error(`user ${OC} is not registered`))).toBe('Error: user *** is not registered');
  });

  it('인증값이 아닌 글은 그대로 둔다 — 오류 이름과 문구, 500자까지', () => {
    expect(safeErrorText(new TypeError('fetch failed'))).toBe('TypeError: fetch failed');
    expect(safeErrorText('connect ECONNREFUSED 198.18.0.1:443')).toBe('connect ECONNREFUSED 198.18.0.1:443');
    expect(safeErrorText('doc=12 location: here')).toBe('doc=12 location: here');
    expect(safeErrorText(`x${'가'.repeat(900)}`)).toHaveLength(500);
    // 긴 본문은 앞 2,000자만 본다(정규식이 오래 돌지 않게) — 그 뒤의 글은 가린 뒤에도 딸려 오지 않는다
    expect(safeErrorText(`KEY=${'a'.repeat(3000)} tail`)).toBe('KEY=***');
    // 서버에 넣어 둔 값이 세 글자뿐이면 가리지 않는다 — 그 글자가 든 낱말이 모두 지워진다. 네 글자부터 가린다
    process.env.ASSEMBLY_OPEN_API_KEY = 'ECO';
    process.env.LAW_GO_KR_OC = 'abcd';
    expect(safeErrorText('connect ECONNREFUSED for abcd')).toBe('connect ECONNREFUSED for ***');
  });

  it('연결 실패의 원인 코드 — fetch 가 cause 에 실은 코드만 꺼낸다(문구·주소는 꺼내지 않는다)', () => {
    const failed = (cause: unknown) => Object.assign(new TypeError('fetch failed'), { cause });
    expect(causeCode(failed(Object.assign(new Error('getaddrinfo ENOTFOUND open.assembly.go.kr'), { code: 'ENOTFOUND', hostname: 'open.assembly.go.kr' })))).toBe('ENOTFOUND');
    expect(causeCode(failed(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })))).toBe('ECONNREFUSED');
    expect(causeCode(failed(Object.assign(new Error('certificate has expired'), { code: 'CERT_HAS_EXPIRED' })))).toBe('CERT_HAS_EXPIRED');
    expect(causeCode(failed(Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' })))).toBe('UND_ERR_CONNECT_TIMEOUT');
    expect(causeCode(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))).toBe('ECONNRESET');
    // 코드가 없거나 코드 꼴이 아니면(주소·문장이 실려 올 수 있다) 비운다
    expect(causeCode(new TypeError('fetch failed'))).toBeNull();
    expect(causeCode(failed({ code: 'https://open.assembly.go.kr/x?KEY=abc' }))).toBeNull();
    expect(causeCode(failed({ code: 42 }))).toBeNull();
    expect(causeCode(null)).toBeNull();
  });
});

describe('AssemblyBillClient 의 경계 (T-241)', () => {
  const saved = { key: process.env.ASSEMBLY_OPEN_API_KEY, age: process.env.ASSEMBLY_AGE };
  beforeEach(() => {
    process.env.ASSEMBLY_OPEN_API_KEY = KEY;
    delete process.env.ASSEMBLY_AGE;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const [name, value] of [['ASSEMBLY_OPEN_API_KEY', saved.key], ['ASSEMBLY_AGE', saved.age]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  function client() {
    const c = new AssemblyBillClient(memoryCache().cache as any);
    c.retryDelaysMs = [0, 0];
    return c;
  }
  const stub = (answer: (page: number) => unknown) =>
    vi.stubGlobal('fetch', (url: string | URL) => {
      const got = answer(Number(new URL(String(url)).searchParams.get('pIndex')));
      return got instanceof Error ? Promise.reject(got) : Promise.resolve(new Response(JSON.stringify(got), { status: 200 }));
    });
  const failure = (c: AssemblyBillClient): Promise<IngestSourceError> =>
    c.listBills().then(
      () => {
        throw new Error('실패해야 한다');
      },
      (e) => e,
    );

  it('연결 실패 로그에 원인 코드를 적는다 — 실행 기록의 사유는 그대로이고 주소·인증키는 어디에도 없다', async () => {
    const logged: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => void logged.push(String(message)));
    const cause = Object.assign(new Error('getaddrinfo ENOTFOUND open.assembly.go.kr'), { code: 'ENOTFOUND', hostname: 'open.assembly.go.kr' });
    stub(() => Object.assign(new TypeError('fetch failed'), { cause }));
    const error = await failure(client());
    expect(error).toMatchObject({ status: 'failed', message: '열린국회정보에 연결하지 못했습니다(3번 시도).' });
    expect(logged).toHaveLength(3); // 다시 시도 2번 + 마지막 실패
    for (const line of logged) expect(line).toContain('TypeError: fetch failed [ENOTFOUND]');
    expect(logged.join('\n')).not.toContain(KEY);
    expect(logged.join('\n')).not.toContain('open.assembly.go.kr');
  });

  it('한 건짜리 쪽의 row 가 배열이 아니라 객체 하나로 와도 한 건으로 읽는다', async () => {
    expect(parseAssemblyResponse(ok(1, bill(1)), 'ALLBILLV2')).toEqual({ kind: 'ok', total: 1, rows: [bill(1)] });
    // 행이 아닌 값은 받지 않는다
    expect(parseAssemblyResponse(ok(1, 'x'), 'ALLBILLV2')).toEqual({ kind: 'ok', total: 1, rows: [] });
    expect(parseAssemblyResponse(ok(0, null), 'ALLBILLV2')).toEqual({ kind: 'ok', total: 0, rows: [] });

    // 2,001건 — 마지막 쪽이 한 건이고 객체로 온다
    stub((page) => ok(2001, page === 3 ? bill(2001) : Array.from({ length: 1000 }, (_, i) => bill((page - 1) * 1000 + i + 1))));
    const list = await client().listBills();
    expect(list).toMatchObject({ total: 2001, pages: 3, restarts: 0 });
    expect(list.rows).toHaveLength(2001);
    expect(list.rows[2000].BILL_ID).toBe('PRC_EDGE002001');
  });

  it('같은 의안ID 가 겹쳐 실패할 때 겹친 의안ID 를 실행 기록에 남긴다(다섯 건까지) — 원천 자료가 원래 그런지 확인할 수 있게', async () => {
    // 1·2·3번이 두 번씩, 4번은 세 번 온다 — 다시 받아도 같다(받는 사이 밀린 것이 아니라 목록이 원래 그렇다)
    const rows = [1, 2, 3, 4, 5, 6, 7].map(bill).concat([1, 2, 3, 4, 4, 5, 6].map(bill));
    stub(() => ok(rows.length, rows));
    const error = await failure(client());
    expect(error).toMatchObject({ status: 'failed', message: expect.stringContaining('같은 법률안이 겹쳐 왔습니다(7건)') });
    expect(error.detail).toMatchObject({ restarts: 2, age: '22', repeated: [1, 2, 3, 4, 5].map((n) => bill(n).BILL_ID) });
  });
});
