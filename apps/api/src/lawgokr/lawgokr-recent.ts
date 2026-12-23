import { BadGatewayException } from '@nestjs/common';
import { RETRY_DELAYS_MS, withRetry } from '../common/retry';
import { RECENT_LAW_CACHE_TTL_SECONDS, RECENT_LAW_PAGE_SIZE, recentLawListCacheKey } from './lawgokr-cache-keys';
import { mapSearchItem } from './lawgokr.mapper';
import type { LawGoKrSearchItem, LawGoKrSearchResponse, LawSearchResult, LawSearchResultItem } from './lawgokr.types';

/**
 * 공포일·시행일 범위로 받는 법령 목록 (T-241 입법 동향, SRS LAW-31) — 시행일법령 목록(`target=eflaw`)을 끝까지 받는다.
 *
 * - 같은 판(법령일련번호)이 단계 시행일마다 따로 나온다. 받은 행 그대로 돌려주고, 판으로 합치는 것은 부르는 쪽이 한다.
 * - 법제처 행의 `법령상세링크` 에는 인증값(OC)이 들어 있다. `mapSearchItem` 이 그 칸을 옮기지 않는다 — 돌려주는 값에도
 *   캐시에도 없다.
 * - 다 받은 뒤에만 돌려준다. 쪽마다 전체 건수가 같고 받은 행 수가 그 수와 맞아야 한다.
 */
export interface RecentLawRange {
  /** promulgated — 그 기간에 공포된 판(연혁·현행·시행예정 모두) / upcoming — 그 기간에 시행되는 시행예정 판 */
  kind: 'promulgated' | 'upcoming';
  /** `YYYY-MM-DD` */
  from: string;
  to: string;
}

export interface RecentLawList {
  /** 받은 행 그대로(단계 시행일마다 한 행, 법령일련번호가 빈 행 포함) */
  items: LawSearchResultItem[];
  total: number;
  pages: number;
  /** 캐시에서 읽은 쪽 수 */
  cachedPages: number;
  /** 다시 시도한 횟수 */
  retries: number;
}

/** 목록을 끝까지 받지 못했다. `message` 는 화면에 보여도 되는 고정 문구다 — 주소·인증값·법제처가 준 원문을 싣지 않는다 */
export class RecentLawListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecentLawListError';
  }
}

/**
 * 법제처가 오류 상태로 답했다. 화면에 나가는 응답은 지금처럼 502 고정 문구이고(받은 상태를 싣지 않는다, T-212),
 * 받은 상태는 예외에만 실어 수집이 거절(4xx)과 서버 오류(5xx)를 가른다.
 */
export class LawGoKrStatusError extends BadGatewayException {
  constructor(readonly upstreamStatus: number) {
    super('법제처가 오류로 답했습니다. 잠시 뒤 다시 시도하세요.');
  }
}

/** 법제처가 요청을 거절했는가(4xx) — 같은 값으로 다시 불러도 같다. 거절이면 받은 상태를 돌려준다 */
const refusedStatus = (error: unknown): number | null => (error instanceof LawGoKrStatusError && error.upstreamStatus < 500 ? error.upstreamStatus : null);

/** 쪽 수 상한 — 30일 공포분이 400여 행, 60일 시행 예정이 300행 안팎이다(2026-12-19 실호출). 조건이 먹지 않아 전체 목록이 오면 여기서 멈춘다 */
export const RECENT_LAW_MAX_PAGES = 30;

export interface RecentLawDeps {
  /** 법제처 목록 호출 1회 — `LawGoKrService` 의 호출 함수를 그대로 쓴다(인증값·오류 판정·로그 규칙이 거기 있다) */
  call: (params: Record<string, string | number>) => Promise<LawGoKrSearchResponse>;
  cache: { get<T>(key: string): Promise<T | null>; set(key: string, value: unknown, ttlSeconds: number): Promise<void> };
  log: { warn(message: string): void };
  /** 시험이 줄여 쓴다 */
  retryDelaysMs?: readonly number[];
}

const compact = (date: string) => date.replace(/-/g, '');

/** 범위 → 요청 값. 공포일 범위는 연혁·시행예정·현행을 모두(`nw=1,2,3` — 빼면 현행만 온다), 시행일 범위는 시행예정만(`nw=2`) */
export function recentLawParams(range: RecentLawRange, page: number): Record<string, string | number> {
  const span = `${compact(range.from)}~${compact(range.to)}`;
  const common = { target: 'eflaw', display: RECENT_LAW_PAGE_SIZE, page };
  return range.kind === 'promulgated' ? { ...common, nw: '1,2,3', ancYd: span, sort: 'ddes' } : { ...common, nw: '2', efYd: span, sort: 'efasc' };
}

async function requestPage(deps: RecentLawDeps, range: RecentLawRange, page: number): Promise<LawSearchResult> {
  const raw = await deps.call(recentLawParams(range, page));
  const box = raw?.LawSearch;
  // 상자가 없거나 결과 코드가 성공('00')이 아니면 0건이 아니라 실패다(법령명 검색과 같은 판정)
  if (!box || (box.resultCode !== undefined && String(box.resultCode) !== '00')) {
    deps.log.warn(`법제처 목록 응답이 올바르지 않습니다 [${range.kind} ${page}쪽] (resultCode=${String(box?.resultCode ?? '없음')})`);
    throw new BadGatewayException('법제처 응답을 읽지 못했습니다. 잠시 뒤 다시 시도하세요.');
  }
  const rows: LawGoKrSearchItem[] = box.law == null ? [] : Array.isArray(box.law) ? box.law : [box.law];
  const total = Number(box.totalCnt ?? 0) || 0;
  if (rows.length === 0 && (page - 1) * RECENT_LAW_PAGE_SIZE < total) {
    deps.log.warn(`법제처 목록 쪽이 비어 왔습니다 [${range.kind} ${page}쪽] (totalCnt=${total})`);
    throw new BadGatewayException('법제처 목록을 온전히 받지 못했습니다. 잠시 뒤 다시 시도하세요.');
  }
  return { total, page, display: RECENT_LAW_PAGE_SIZE, items: rows.map(mapSearchItem) };
}

type Stats = { cachedPages: number; retries: number };

/** 한 쪽 — 캐시, 없으면 호출(연결 실패·서버 오류는 간격을 늘려 다시 시도). 캐시를 먼저 봐서 인증값 없이도 심어 둔 응답으로 돈다 */
async function page(deps: RecentLawDeps, range: RecentLawRange, pageNo: number, fresh: boolean, stats: Stats): Promise<LawSearchResult> {
  const cacheKey = recentLawListCacheKey(range.kind, range.from, range.to, pageNo);
  const cached = fresh ? null : await deps.cache.get<LawSearchResult>(cacheKey);
  if (cached && Array.isArray(cached.items) && Number.isInteger(cached.total)) {
    stats.cachedPages += 1;
    return cached;
  }
  const delaysMs = deps.retryDelaysMs ?? RETRY_DELAYS_MS;
  const got = await withRetry(() => requestPage(deps, range, pageNo), {
    delaysMs,
    // 인증 거절·설정 없음(503)과 요청 거절(4xx)은 다시 해도 같다 — 연결 실패, 서버 오류(5xx), 읽지 못한 응답만 다시 시도한다
    retryable: (e) => e instanceof BadGatewayException && refusedStatus(e) === null,
    onRetry: (failed) => {
      stats.retries += 1;
      deps.log.warn(`법제처 목록 호출을 다시 시도합니다 [${range.kind} ${pageNo}쪽, ${failed}번째 실패]`);
    },
  }).catch((e) => {
    if (!(e instanceof BadGatewayException)) throw e;
    const refused = refusedStatus(e);
    throw new RecentLawListError(refused ? `법제처가 요청을 거절했습니다(HTTP ${refused}).` : `법제처 목록을 받지 못했습니다(${delaysMs.length + 1}번 시도).`);
  });
  await deps.cache.set(cacheKey, got, RECENT_LAW_CACHE_TTL_SECONDS);
  return got;
}

/** 목록 한 벌. 쪽마다 전체 건수가 다르거나 받은 행 수가 전체와 다르면 null(받는 사이 목록이 바뀌었다) */
async function collect(deps: RecentLawDeps, range: RecentLawRange, fresh: boolean, stats: Stats) {
  const items: LawSearchResultItem[] = [];
  let total = 0;
  let pages = 1;
  for (let pageNo = 1; pageNo <= pages; pageNo += 1) {
    const got = await page(deps, range, pageNo, fresh, stats);
    if (pageNo === 1) {
      total = got.total;
      pages = Math.max(1, Math.ceil(total / RECENT_LAW_PAGE_SIZE));
      if (pages > RECENT_LAW_MAX_PAGES) {
        throw new RecentLawListError(`법제처 목록이 수집 상한(${RECENT_LAW_MAX_PAGES * RECENT_LAW_PAGE_SIZE}건)을 넘었습니다(전체 ${total}건).`);
      }
    } else if (got.total !== total) {
      return null;
    }
    items.push(...got.items);
  }
  return items.length === total ? { items, total, pages } : null;
}

export async function fetchRecentLaws(deps: RecentLawDeps, range: RecentLawRange): Promise<RecentLawList> {
  const stats: Stats = { cachedPages: 0, retries: 0 };
  // 쪽마다 받은 때가 달라(캐시에서 읽은 쪽이 섞이면 더) 건수가 어긋날 수 있다 — 캐시를 읽지 않고 한 번 더 받는다
  for (const fresh of [false, true]) {
    const got = await collect(deps, range, fresh, stats);
    if (got) return { ...got, ...stats };
    deps.log.warn(`법제처 목록의 건수가 맞지 않습니다 [${range.kind}]${fresh ? '' : ' — 캐시 없이 다시 받습니다'}`);
  }
  throw new RecentLawListError('법제처 목록을 온전히 받지 못했습니다(받은 건수가 전체 건수와 다릅니다).');
}
