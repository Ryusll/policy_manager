import { describe, it, expect, afterEach, vi } from 'vitest';
import { BadGatewayException, ServiceUnavailableException } from '@nestjs/common';
import { RECENT_LAW_CACHE_TTL_SECONDS, recentLawListCacheKey } from '../apps/api/src/lawgokr/lawgokr-cache-keys';
import { LawGoKrStatusError, RecentLawListError, fetchRecentLaws, recentLawParams, type RecentLawDeps, type RecentLawRange } from '../apps/api/src/lawgokr/lawgokr-recent';
import { mapSearchItem } from '../apps/api/src/lawgokr/lawgokr.mapper';
import { LawGoKrService } from '../apps/api/src/lawgokr/lawgokr.service';
import type { LawGoKrSearchItem, LawGoKrSearchResponse } from '../apps/api/src/lawgokr/lawgokr.types';

/**
 * 법제처 공포 법령 수집 (T-241, SRS LAW-31) — 범위 목록 받기. 판으로 합치기는 `regulatoryIngestLawRules.test.ts`.
 *
 * 막고 싶은 사고:
 * 1. 법제처 행의 상세 링크(인증값 OC 가 들어 있다)가 돌려주는 값이나 캐시에 실린다
 * 2. 현행만 받아(nw 를 빼면 그렇다) 공포됐지만 아직 시행 전인 법령을 놓친다
 * 3. 받다 만 목록을 돌려준다
 * 4. 법제처가 거절한 요청(4xx)을 같은 값으로 여러 번 다시 부른다
 */
const OC = 'unit-secret-oc';
const raw = (mst: string, over: Partial<LawGoKrSearchItem> = {}): LawGoKrSearchItem => ({
  id: '1',
  법령일련번호: mst,
  법령ID: '001872',
  법령명한글: '근로기준법',
  법령약칭명: '',
  법령구분명: '법률',
  현행연혁코드: '현행',
  공포일자: '20261201',
  공포번호: '21001',
  제개정구분명: '일부개정',
  소관부처명: '고용노동부',
  시행일자: '20261210',
  법령상세링크: `/DRF/lawService.do?OC=${OC}&target=eflaw&MST=${mst}&type=HTML&efYd=20261210`,
  ...over,
});
const box = (total: number, rows: LawGoKrSearchItem[], page = 1): LawGoKrSearchResponse => ({
  LawSearch: { totalCnt: String(total), page: String(page), resultCode: '00', resultMsg: 'success', law: rows },
});
const promulgated: RecentLawRange = { kind: 'promulgated', from: '2026-11-19', to: '2026-12-19' };
const upcoming: RecentLawRange = { kind: 'upcoming', from: '2026-12-19', to: '2027-02-17' };

function memoryCache() {
  const store = new Map<string, unknown>();
  const ttls = new Map<string, number>();
  const cache = {
    get: <T>(k: string) => Promise.resolve((store.get(k) as T) ?? null),
    set: (k: string, v: unknown, ttl: number) => (store.set(k, v), ttls.set(k, ttl), Promise.resolve()),
  };
  return { cache, store, ttls };
}

describe('법제처 범위 목록 — 요청과 상세 링크 (T-241)', () => {
  const oc = process.env.LAW_GO_KR_OC;
  afterEach(() => {
    vi.unstubAllGlobals();
    if (oc === undefined) delete process.env.LAW_GO_KR_OC;
    else process.env.LAW_GO_KR_OC = oc;
  });

  function service() {
    const { cache, store, ttls } = memoryCache();
    return { svc: new LawGoKrService(cache as any), store, ttls };
  }
  function stub(body: (page: number) => unknown, status = 200) {
    const urls: URL[] = [];
    vi.stubGlobal('fetch', (url: string | URL) => {
      const u = new URL(String(url));
      urls.push(u);
      return Promise.resolve(new Response(JSON.stringify(body(Number(u.searchParams.get('page')))), { status }));
    });
    return urls;
  }
  const sent = (u: URL) => Object.fromEntries(['target', 'nw', 'ancYd', 'efYd', 'sort', 'display', 'page', 'query', 'LID'].map((k) => [k, u.searchParams.get(k)]));

  it('최근 공포분은 시행일법령 목록을 공포일 범위로, 연혁·시행예정·현행을 모두 청한다', async () => {
    process.env.LAW_GO_KR_OC = OC;
    const urls = stub(() => box(2, [raw('270001'), raw('270001', { 시행일자: '20270101', 현행연혁코드: '시행예정' })]));
    const { svc } = service();
    const list = await svc.listRecentLaws(promulgated);
    expect(urls).toHaveLength(1);
    expect(urls[0].pathname).toMatch(/lawSearch\.do$/);
    expect(sent(urls[0])).toEqual({ target: 'eflaw', nw: '1,2,3', ancYd: '20261119~20261219', efYd: null, sort: 'ddes', display: '100', page: '1', query: null, LID: null });
    expect(list).toMatchObject({ total: 2, pages: 1, cachedPages: 0, retries: 0 });
    // 같은 판이 단계 시행일마다 따로 온다 — 받은 행 그대로 돌려준다
    expect(list.items.map((i) => [i.mst, i.effectiveDate, i.status])).toEqual([
      ['270001', '2026-12-10', '현행'],
      ['270001', '2027-01-01', '시행예정'],
    ]);
  });

  it('시행 예정분은 시행일 범위로, 시행예정만 청한다', async () => {
    process.env.LAW_GO_KR_OC = OC;
    const urls = stub(() => box(1, [raw('270002', { 시행일자: '20270101', 현행연혁코드: '시행예정' })]));
    const { svc } = service();
    await svc.listRecentLaws(upcoming);
    expect(sent(urls[0])).toEqual({ target: 'eflaw', nw: '2', ancYd: null, efYd: '20261219~20270217', sort: 'efasc', display: '100', page: '1', query: null, LID: null });
    expect(recentLawParams(upcoming, 3)).toMatchObject({ page: 3, efYd: '20261219~20270217' });
  });

  it('상세 링크와 인증값은 돌려주는 값에도 캐시에도 없다', async () => {
    process.env.LAW_GO_KR_OC = OC;
    stub(() => box(1, [raw('270001')]));
    const { svc, store, ttls } = service();
    const list = await svc.listRecentLaws(promulgated);
    const key = recentLawListCacheKey('promulgated', '2026-11-19', '2026-12-19', 1);
    expect([...store.keys()]).toEqual([key]);
    expect(ttls.get(key)).toBe(RECENT_LAW_CACHE_TTL_SECONDS);
    expect(RECENT_LAW_CACHE_TTL_SECONDS).toBeLessThan(300);
    for (const text of [JSON.stringify(list), JSON.stringify([...store.entries()])]) {
      expect(text).not.toContain(OC);
      expect(text).not.toContain('OC=');
      expect(text).not.toContain('법령상세링크');
      expect(text).not.toContain('lawService.do');
    }
  });

  it('캐시를 인증값 검사보다 먼저 본다 — 캐시에 있으면 인증값 없이 읽고, 없으면 설정 없음(503)', async () => {
    delete process.env.LAW_GO_KR_OC;
    const urls = stub(() => box(0, []));
    const { svc, store } = service();
    store.set(recentLawListCacheKey('promulgated', '2026-11-19', '2026-12-19', 1), { total: 1, page: 1, display: 100, items: [mapSearchItem(raw('270001'))] });
    expect(await svc.listRecentLaws(promulgated)).toMatchObject({ total: 1, cachedPages: 1 });
    await expect(svc.listRecentLaws(upcoming)).rejects.toMatchObject({ response: { code: 'LAWGOKR_NOT_CONFIGURED' } });
    expect(urls).toHaveLength(0);
  });

  it('법제처가 요청을 거절하면(4xx) 한 번만 부르고 사유에 상태를 적는다 — 화면에 나가는 502 본문은 그대로다', async () => {
    process.env.LAW_GO_KR_OC = OC;
    const urls = stub(() => ({ message: 'Not Found' }), 404);
    const { svc, store } = service();
    const error = await svc.listRecentLaws(promulgated).catch((e) => e);
    expect(error).toBeInstanceOf(RecentLawListError);
    expect(error.message).toBe('법제처가 요청을 거절했습니다(HTTP 404).');
    expect(urls).toHaveLength(1);
    expect(store.size).toBe(0);
    // 법령 검색·동기화가 같은 호출 함수를 쓴다 — 받은 상태는 예외에만 싣고 응답 본문에는 싣지 않는다(T-212)
    const answered = new LawGoKrStatusError(404);
    expect(answered).toBeInstanceOf(BadGatewayException);
    expect(answered.getResponse()).toEqual({ message: '법제처가 오류로 답했습니다. 잠시 뒤 다시 시도하세요.', error: 'Bad Gateway', statusCode: 502 });
  });
});

describe('법제처 범위 목록 — 끝까지 받기 fetchRecentLaws (T-241)', () => {
  function deps(answer: (page: number, call: number) => LawGoKrSearchResponse | Error) {
    const { cache, store } = memoryCache();
    const pages: number[] = [];
    const d: RecentLawDeps = {
      cache,
      log: { warn: () => undefined },
      retryDelaysMs: [0, 0],
      call: (params) => {
        pages.push(Number(params.page));
        const got = answer(Number(params.page), pages.length);
        return got instanceof Error ? Promise.reject(got) : Promise.resolve(got);
      },
    };
    return { d, pages, store };
  }
  const rows = (from: number, count: number) => Array.from({ length: count }, (_, i) => raw(String(280000 + from + i)));
  const paged = (total: number) => (page: number) => box(total, rows((page - 1) * 100, Math.min(100, total - (page - 1) * 100)), page);

  it('전체 건수만큼 쪽을 넘겨 받는다. 다음에는 캐시에서 읽는다', async () => {
    const { d, pages } = deps(paged(230));
    const list = await fetchRecentLaws(d, promulgated);
    expect(list).toMatchObject({ total: 230, pages: 3, cachedPages: 0 });
    expect(list.items).toHaveLength(230);
    expect(pages).toEqual([1, 2, 3]);

    const again = await fetchRecentLaws(d, promulgated);
    expect(again).toMatchObject({ total: 230, cachedPages: 3 });
    expect(pages).toHaveLength(3);
  });

  it('0건도 정상 응답이면 받아들인다(판단은 부르는 쪽이 한다)', async () => {
    const { d } = deps(() => box(0, []));
    expect(await fetchRecentLaws(d, upcoming)).toMatchObject({ total: 0, pages: 1, items: [] });
  });

  it('연결 실패·오류 응답(502)은 3번까지 부른다', async () => {
    const flaky = deps((page, call) => (call <= 2 ? new BadGatewayException('법제처에 연결하지 못했습니다.') : paged(3)(page)));
    expect(await fetchRecentLaws(flaky.d, promulgated)).toMatchObject({ total: 3, retries: 2 });
    expect(flaky.pages).toEqual([1, 1, 1]);

    const down = deps(() => new BadGatewayException('법제처가 오류로 답했습니다.'));
    const error = await fetchRecentLaws(down.d, promulgated).catch((e) => e);
    expect(error).toBeInstanceOf(RecentLawListError);
    expect(error.message).toBe('법제처 목록을 받지 못했습니다(3번 시도).');
    expect(down.pages).toHaveLength(3);
    expect(down.store.size).toBe(0);
  });

  it('요청 거절(4xx)은 한 번만 부르고, 서버 오류(5xx)는 3번까지 부른다', async () => {
    for (const status of [400, 403, 404, 429, 499]) {
      const refused = deps(() => new LawGoKrStatusError(status));
      const error = await fetchRecentLaws(refused.d, promulgated).catch((e) => e);
      expect(error).toBeInstanceOf(RecentLawListError);
      expect(error.message).toBe(`법제처가 요청을 거절했습니다(HTTP ${status}).`);
      expect(refused.pages).toHaveLength(1);
      expect(refused.store.size).toBe(0);
    }
    for (const status of [500, 502, 503]) {
      const down = deps(() => new LawGoKrStatusError(status));
      const error = await fetchRecentLaws(down.d, promulgated).catch((e) => e);
      expect(error.message).toBe('법제처 목록을 받지 못했습니다(3번 시도).');
      expect(down.pages).toHaveLength(3);
    }
    // 거절 뒤에 풀린 것이 아니라, 서버 오류 뒤에 온 거절이면 거기서 멈춘다
    const mixed = deps((_page, call) => new LawGoKrStatusError(call === 1 ? 503 : 403));
    await expect(fetchRecentLaws(mixed.d, promulgated)).rejects.toThrow('법제처가 요청을 거절했습니다(HTTP 403).');
    expect(mixed.pages).toHaveLength(2);
  });

  it('인증 거절(503)은 다시 부르지 않고 그대로 던진다', async () => {
    const denied = new ServiceUnavailableException({ statusCode: 503, code: 'LAWGOKR_AUTH', message: '법제처가 이 서버의 연결을 거절했습니다.' });
    const { d, pages } = deps(() => denied);
    await expect(fetchRecentLaws(d, promulgated)).rejects.toBe(denied);
    expect(pages).toHaveLength(1);
  });

  it('결과 코드가 성공이 아니거나 전체 건수 안의 쪽이 비어 오면 0건으로 읽지 않는다', async () => {
    const bad = deps(() => ({ LawSearch: { totalCnt: '0', resultCode: '99', resultMsg: 'error' } }));
    await expect(fetchRecentLaws(bad.d, promulgated)).rejects.toBeInstanceOf(RecentLawListError);
    expect(bad.pages).toHaveLength(3);

    const noBox = deps((): LawGoKrSearchResponse => ({}));
    await expect(fetchRecentLaws(noBox.d, promulgated)).rejects.toBeInstanceOf(RecentLawListError);

    const hole = deps((page) => (page === 2 ? box(150, [], 2) : paged(150)(page)));
    await expect(fetchRecentLaws(hole.d, promulgated)).rejects.toBeInstanceOf(RecentLawListError);
  });

  it('쪽마다 전체 건수가 어긋나면 캐시 없이 한 번 더 받고, 그래도 어긋나면 실패', async () => {
    // 첫 벌의 2쪽만 전체 건수가 다르다 — 다시 받은 벌은 맞는다
    const settle = deps((page, call) => (call === 2 ? box(151, rows(100, 51), 2) : paged(150)(page)));
    expect(await fetchRecentLaws(settle.d, promulgated)).toMatchObject({ total: 150, pages: 2 });
    expect(settle.pages).toEqual([1, 2, 1, 2]);

    const drift = deps((page, call) => box(150 + call, rows((page - 1) * 100, page === 1 ? 100 : 50), page));
    const error = await fetchRecentLaws(drift.d, promulgated).catch((e) => e);
    expect(error).toBeInstanceOf(RecentLawListError);
    expect(error.message).toContain('온전히 받지 못했습니다');
    expect(drift.pages).toEqual([1, 2, 1, 2]);

    // 받은 행 수가 전체보다 적어도 같다
    const short = deps((page) => box(150, rows((page - 1) * 100, page === 1 ? 100 : 20), page));
    await expect(fetchRecentLaws(short.d, promulgated)).rejects.toBeInstanceOf(RecentLawListError);
  });

  it('받은 행 수는 맞는데 쪽마다 전체 건수가 다르면 그것만으로도 다시 받는다', async () => {
    // 1쪽은 전체 150 에 100행, 2쪽은 전체 151 에 50행 — 합이 150 이라 건수 검사로는 걸리지 않는다(그 사이 한 건이 늘어 쪽 경계가 밀렸다)
    const settle = deps((page, call) => (call === 2 ? box(151, rows(100, 50), 2) : call === 1 ? paged(150)(page) : paged(151)(page)));
    const list = await fetchRecentLaws(settle.d, promulgated);
    expect(list).toMatchObject({ total: 151, pages: 2 });
    expect(list.items).toHaveLength(151);
    expect(settle.pages).toEqual([1, 2, 1, 2]);
  });

  it('조건이 먹지 않아 전체 목록이 오면 쪽 수 상한에서 멈춘다', async () => {
    const { d, pages } = deps(() => box(180_000, rows(0, 100)));
    const error = await fetchRecentLaws(d, promulgated).catch((e) => e);
    expect(error).toBeInstanceOf(RecentLawListError);
    expect(error.message).toBe('법제처 목록이 수집 상한(3000건)을 넘었습니다(전체 180000건).');
    expect(pages).toEqual([1]);
  });
});
