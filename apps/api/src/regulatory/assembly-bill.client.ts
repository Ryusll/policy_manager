import { Injectable, Logger } from '@nestjs/common';
import { RETRY_DELAYS_MS, withRetry } from '../common/retry';
import { LawGoKrCache } from '../lawgokr/lawgokr.cache';
import { ASSEMBLY_CACHE_TTL_SECONDS, ASSEMBLY_PAGE_SIZE, assemblyBillPageCacheKey } from './assembly-cache-keys';
import { assemblyCodeFailure, isSampleResponse, parseAssemblyResponse } from './assembly-response';
import { pickBillRow, unreadableDateCells, type AssemblyBillRow } from './regulatory-bill-rules';
import { IngestSourceError, causeCode, safeErrorText } from './regulatory-ingest.errors';

/** 의안정보 통합 API — 접수부터 공포까지가 한 행에 있다 */
const SERVICE = 'ALLBILLV2';
/** 쪽 수 상한 — 한 대수의 법률안은 2만 5천 건 안팎이다(21대 25,858건). 넘으면 받다 말지 않고 실패로 알린다 */
export const ASSEMBLY_MAX_PAGES = 60;
/**
 * 열린국회정보 앞단은 curl·wget 같은 도구의 기본 User-Agent 와 빈 값을 HTTP 400 으로 막는다(2026-12-19 실호출).
 * 실행 환경이 바뀌어도 막히지 않게 값을 정해 보낸다
 */
const USER_AGENT = 'Mozilla/5.0 (compatible; RegulatoryIngest/1.0)';

interface CachedPage {
  total: number;
  rows: AssemblyBillRow[];
  /** 이 쪽에서 값이 있는데 날짜로 읽지 못해 비운 칸 수 — 캐시에는 비운 행이 들어가므로 받을 때 센 수를 함께 둔다 */
  unreadableDates?: number;
}

/** 원천 행 → 읽는 칸만, 날짜로 읽지 못한 칸 수와 함께. `carried` 는 캐시에 함께 둔 수(받을 때 센 것) */
function pickPage(total: number, rows: readonly unknown[], carried?: number): CachedPage {
  const counted = rows.reduce<number>((sum, row) => sum + unreadableDateCells(row), 0);
  return { total, rows: rows.map(pickBillRow), unreadableDates: counted + (Number.isInteger(carried) && carried > 0 ? carried : 0) };
}

export interface AssemblyBillList {
  /** 받은 행 그대로 — 전체 건수와 같은 수다. 재의요구 행(의안번호가 원안과 같다)도 들어 있다. 같은 의안ID 는 두 번 없다 */
  rows: AssemblyBillRow[];
  total: number;
  age: string;
  pages: number;
  /** 캐시에서 읽은 쪽 수 */
  cachedPages: number;
  /** 다시 시도한 횟수 */
  retries: number;
  /** 받는 사이 목록이 바뀌어 처음부터 다시 받은 횟수 */
  restarts: number;
  /** 값이 있는데 날짜로 읽지 못해 비운 날짜 칸 수 — 많으면 원천의 날짜 형식이 바뀐 것이다 */
  unreadableDates: number;
}

type Stats = Pick<AssemblyBillList, 'cachedPages' | 'retries' | 'restarts'>;
/**
 * 처음부터 다시 받는 횟수 상한. 예약 실행(05:10 UTC)은 한국 낮이라 받는 1~2분 사이에 새 법률안이 접수될 수 있다 —
 * 그때마다 그날 수집을 실패로 남기지 않게 한다
 */
const SHIFT_RESTARTS = 2;

/**
 * 받는 사이 목록이 바뀌었다(쪽 경계가 밀려 빠지거나 겹치는 행이 생긴다) — 처음부터 다시 받으면 풀린다. `message` 는 실행 기록에 적는 사유,
 * `detail` 은 다시 받아도 풀리지 않았을 때 실행 기록에 함께 남길 것
 */
class Shifted extends Error {
  constructor(
    message: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
/** 겹친 의안ID 를 실행 기록에 몇 건까지 남기는가 */
const REPEATED_SAMPLE = 5;

/** 잠깐 뒤에 풀릴 수 있는 실패(연결 실패·시간 초과·HTTP 5xx) — 다시 시도한다. `reason` 은 로그에만 쓴다 */
class Transient extends Error {
  constructor(
    readonly reason: string,
    /** HTTP 5xx 로 답했으면 그 상태 코드 */
    readonly status?: number,
  ) {
    super(reason);
  }
}

/**
 * 열린국회정보 OPEN API 에서 현재 대수의 법률안 전부를 받는다 (T-241, SRS LAW-31, ADR-0030).
 *
 * - 인증키가 없으면 부르지 않는다. 키 없이 부르면 정상 코드로 견본 5건만 온다 — 그것을 수집으로 받아들이지 않는다
 *   (키가 있는데 견본이 오면 실패다).
 * - 캐시를 인증키 검사보다 먼저 본다(법제처 클라이언트와 같은 순서) — 통합 시험이 캐시에 응답을 심어 키 없이 돈다.
 * - 다 받은 뒤에만 돌려준다. 쪽마다 전체 건수가 같고, 받은 건수가 그 수와 맞고, 같은 의안ID 가 두 번 오지 않아야 한다 —
 *   받다 만 목록이나 한 건이 겹치고 한 건이 빠진 목록으로 비교하지 않게. 받는 사이 목록이 바뀌었으면 캐시를 읽지 않고
 *   처음부터 다시 받는다(두 번까지).
 * - 요청 주소에는 인증키가 붙는다. 로그와 오류 문구에 주소를 싣지 않는다.
 */
@Injectable()
export class AssemblyBillClient {
  private readonly log = new Logger(AssemblyBillClient.name);
  private readonly baseUrl = (process.env.ASSEMBLY_OPEN_API_BASE_URL || 'https://open.assembly.go.kr/portal/openapi').replace(/\/+$/, '');
  /** 시험이 줄여 쓴다 */
  retryDelaysMs: readonly number[] = RETRY_DELAYS_MS;
  /** 요청 하나의 제한 시간 — 1,000건 본문까지 */
  timeoutMs = 30_000;
  /** 목록 전체의 시간 상한 — 넘으면 실패로 남기고 다음 실행이 다시 받는다 */
  budgetMs = 10 * 60_000;

  constructor(private readonly cache: LawGoKrCache) {}

  async listBills(): Promise<AssemblyBillList> {
    const age = assemblyAge();
    const deadline = Date.now() + this.budgetMs;
    const stats: Stats = { cachedPages: 0, retries: 0, restarts: 0 };
    for (;;) {
      try {
        return { ...(await this.collect(age, deadline, stats)), age, ...stats };
      } catch (error) {
        if (!(error instanceof Shifted)) throw error;
        // 다시 받으려면 인증키가 있어야 한다 — 캐시에서 읽은 목록이 어긋난 것이면 새로 받을 길이 없다
        if (stats.restarts >= SHIFT_RESTARTS || !apiKey()) throw new IngestSourceError('failed', error.message, { ...stats, age, ...error.detail });
        stats.restarts += 1;
        this.log.warn(`열린국회정보 목록이 받는 사이 바뀌었습니다 — 처음부터 다시 받습니다(${stats.restarts}번째)`);
      }
    }
  }

  /** 목록 한 벌 — 다시 받는 벌(`restarts` > 0)은 캐시를 읽지 않는다 */
  private async collect(age: string, deadline: number, stats: Stats): Promise<Pick<AssemblyBillList, 'rows' | 'total' | 'pages' | 'unreadableDates'>> {
    const rows: AssemblyBillRow[] = [];
    let total = 0;
    let pages = 1;
    let unreadableDates = 0;
    for (let page = 1; page <= pages; page += 1) {
      const progress = { ...stats, age, total, pages: page - 1, received: rows.length };
      if (Date.now() > deadline) {
        throw new IngestSourceError('failed', `열린국회정보 수집이 시간 상한(${Math.round(this.budgetMs / 60_000)}분)을 넘었습니다.`, progress);
      }
      const got = await this.page(age, page, stats);
      if (page === 1) {
        total = got.total;
        pages = Math.ceil(total / ASSEMBLY_PAGE_SIZE);
        if (pages > ASSEMBLY_MAX_PAGES) {
          throw new IngestSourceError('failed', `열린국회정보의 법률안이 수집 상한(${ASSEMBLY_MAX_PAGES * ASSEMBLY_PAGE_SIZE}건)을 넘었습니다(전체 ${total}건).`, progress);
        }
      } else if (got.total !== total) {
        throw new Shifted('수집하는 사이 열린국회정보의 전체 건수가 바뀌었습니다. 다시 실행하세요.');
      }
      rows.push(...got.rows);
      unreadableDates += got.unreadableDates ?? 0;
    }
    if (rows.length !== total) throw new Shifted(`열린국회정보 목록을 끝까지 받지 못했습니다(받은 ${rows.length}건 / 전체 ${total}건).`);
    // 건수는 맞는데 같은 의안ID 가 두 번 왔으면 쪽을 받는 사이 순서가 바뀐 것이다 — 겹친 만큼 다른 행이 빠졌다
    const seen = new Set<string>();
    const repeated = new Set<string>();
    let extra = 0;
    for (const { BILL_ID: id } of rows) {
      if (!id) continue;
      if (seen.has(id)) {
        extra += 1;
        repeated.add(id);
      }
      seen.add(id);
    }
    if (extra) {
      // 다시 받아도 같으면 목록에 원래 겹친 의안ID 가 있는 것일 수 있다 — 어느 것인지 남겨 확인할 수 있게 한다
      const detail = { repeated: [...repeated].slice(0, REPEATED_SAMPLE) };
      throw new Shifted(`열린국회정보 목록에 같은 법률안이 겹쳐 왔습니다(${extra}건). 받는 사이 순서가 바뀐 것으로 보입니다 — 다시 실행하세요.`, detail);
    }
    return { rows, total, pages, unreadableDates };
  }

  /** 한 쪽 — 캐시, 없으면 인증키를 확인하고 호출. 견본 응답과 '자료 없음'은 캐시에서 읽은 것도 똑같이 거른다 */
  private async page(age: string, page: number, stats: Stats): Promise<CachedPage> {
    const cacheKey = assemblyBillPageCacheKey(age, page);
    const cached = stats.restarts ? null : await this.cache.get<CachedPage>(cacheKey);
    const hit = !!cached && Array.isArray(cached.rows) && Number.isInteger(cached.total);
    let got: CachedPage;
    if (hit) {
      stats.cachedPages += 1;
      got = pickPage(cached.total, cached.rows, cached.unreadableDates);
    } else {
      const key = apiKey();
      if (!key) throw new IngestSourceError('not_configured', '인증키가 없어 수집하지 않았습니다.');
      got = await this.fetchPage(key, age, page, stats);
    }
    if (page === 1 && isSampleResponse(got.total, got.rows.length, ASSEMBLY_PAGE_SIZE)) {
      // 인증키가 있는데 견본이 왔으면 키가 먹지 않은 것이다 — '설정 필요'로 두면 예약 실행이 실패로 세지 않아 아무도 모른다
      throw new IngestSourceError(apiKey() ? 'failed' : 'not_configured', '견본 응답(5건)만 와서 수집하지 않았습니다. 인증키를 확인하세요.');
    }
    if (page === 1 && got.total === 0) throw noBills();
    if (!hit) await this.cache.set(cacheKey, got, ASSEMBLY_CACHE_TTL_SECONDS);
    return got;
  }

  private async fetchPage(key: string, age: string, page: number, stats: Stats): Promise<CachedPage> {
    const url = new URL(`${this.baseUrl}/${SERVICE}`);
    const params = { KEY: key, Type: 'json', pIndex: page, pSize: ASSEMBLY_PAGE_SIZE, ERACO: `제${age}대`, BILL_KND: '법률안' };
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
    const body = await withRetry(() => this.request(url), {
      delaysMs: this.retryDelaysMs,
      retryable: (e) => e instanceof Transient,
      onRetry: (failed, e) => {
        stats.retries += 1;
        this.log.warn(`열린국회정보 호출을 다시 시도합니다 [${page}쪽, ${failed}번째 실패: ${(e as Transient).reason}]`);
      },
    }).catch((e) => {
      if (!(e instanceof Transient)) throw e;
      this.log.warn(`열린국회정보 호출 실패 [${page}쪽]: ${e.reason}`);
      const tries = `${this.retryDelaysMs.length + 1}번 시도`;
      throw new IngestSourceError(
        'failed',
        e.status ? `열린국회정보가 오류로 답했습니다(HTTP ${e.status}, ${tries}).` : `열린국회정보에 연결하지 못했습니다(${tries}).`,
      );
    });
    const parsed = parseAssemblyResponse(body, SERVICE);
    if (parsed.kind === 'ok') return pickPage(parsed.total, parsed.rows);
    if (parsed.kind === 'error') throw assemblyCodeFailure(parsed.code);
    // 첫 쪽의 '자료 없음'은 대수 설정이 틀렸을 때 나온다(ERACO 에 없는 대수). 뒤 쪽이면 받는 사이 목록이 줄어든 것이다
    if (parsed.kind === 'empty') throw page === 1 ? noBills() : new Shifted(`열린국회정보 목록을 끝까지 받지 못했습니다(${page}쪽에 자료 없음).`);
    throw new IngestSourceError('failed', '열린국회정보 응답을 읽지 못했습니다. 응답 형식이 바뀌었는지 확인하세요.');
  }

  /** 호출 1회 — 본문까지 제한 시간 안에 받는다. 주소는 로그에 남기지 않는다 */
  private async request(url: URL): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let status: number;
    let text: string;
    try {
      const res = await fetch(url, { signal: controller.signal, headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
      status = res.status;
      text = await res.text();
    } catch (e) {
      // fetch 는 연결 실패를 모두 'fetch failed' 로 올린다 — 이름 풀이·연결 거절·인증서를 가를 수 있게 원인 코드만 덧붙인다
      const code = causeCode(e);
      const reason = (e as Error)?.name === 'AbortError' ? `응답 시간 초과(${this.timeoutMs}ms)` : `${safeErrorText(e)}${code ? ` [${code}]` : ''}`;
      throw new Transient(reason);
    } finally {
      clearTimeout(timer);
    }
    if (status >= 500) throw new Transient(`HTTP ${status}`, status);
    if (status < 200 || status >= 300) {
      this.log.warn(`열린국회정보가 요청을 거절했습니다 status=${status}`);
      throw new IngestSourceError('failed', `열린국회정보가 요청을 거절했습니다(HTTP ${status}).`);
    }
    try {
      return JSON.parse(text);
    } catch {
      this.log.warn(`열린국회정보 응답을 JSON 으로 읽지 못했습니다 (길이 ${text.length})`);
      throw new IngestSourceError('failed', '열린국회정보 응답을 읽지 못했습니다. 응답 형식이 바뀌었는지 확인하세요.');
    }
  }
}

const noBills = () => new IngestSourceError('failed', '열린국회정보에 해당 대수의 법률안이 없습니다. 국회 대수 설정을 확인하세요.');

/** 인증키 — 부를 때마다 읽는다. 값은 요청 주소에만 싣는다 */
const apiKey = () => process.env.ASSEMBLY_OPEN_API_KEY?.trim() || undefined;

/** 받을 국회 대수 — 기본 22. 요청에는 '제22대' 꼴로 보낸다(숫자만 보내면 자료 없음으로 답한다) */
export function assemblyAge(): string {
  const age = (process.env.ASSEMBLY_AGE || '22').trim();
  if (!/^[1-9]\d{0,2}$/.test(age)) throw new IngestSourceError('failed', '국회 대수 설정이 숫자가 아닙니다.');
  return age;
}
