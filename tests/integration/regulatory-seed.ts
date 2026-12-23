import { execFileSync } from 'child_process';
import { randomInt } from 'crypto';
import { todayDateOnly, toDateOnlyString } from '../../apps/api/src/common/date-only';
import { recentLawListCacheKey, RECENT_LAW_PAGE_SIZE } from '../../apps/api/src/lawgokr/lawgokr-cache-keys';
import { mapSearchItem } from '../../apps/api/src/lawgokr/lawgokr.mapper';
import { assemblyBillPageCacheKey } from '../../apps/api/src/regulatory/assembly-cache-keys';
import { lawRanges } from '../../apps/api/src/regulatory/regulatory-law-rules';
import { sql } from './race';

/**
 * 가짜 원천 — 입법 동향 수집(T-241)은 열린국회정보·법제처를 부르기 전에 캐시(Redis)를 먼저 본다. 응답을 캐시에 심어
 * 인증키 없이, 실제 자료가 바뀌어도 같은 결과로 돈다. 키는 수집기와 같은 함수로 만든다.
 * 문서 식별자는 실행마다 달라 실제 수집분·다른 시험과 겹치지 않는다(법률안은 `PRC_IT241_`, 재의요구 행은 `GOV_IT241_`,
 * 법령일련번호는 97 로 시작).
 */
function redis(args: string[], input?: string): string {
  return execFileSync('docker', ['compose', 'exec', '-T', 'redis', 'redis-cli', ...args], { input, encoding: 'utf8' }).trim();
}

// psql 은 동시성 시험 도구(race)의 것을 그대로 쓴다 — 같은 명령을 여기 또 두지 않는다
export { sql };

/** 조회 결과를 행 객체로 */
export const rows = <T = Record<string, any>>(query: string): T[] => JSON.parse(sql(`SELECT coalesce(json_agg(t), '[]'::json) FROM (${query}) t;`));

/** API 컨테이너의 환경 값 — 값은 읽지 않고 있는지만 본다 */
function apiSh(script: string): string {
  return execFileSync('docker', ['compose', 'exec', '-T', 'api', 'sh', '-c', script], { encoding: 'utf8' }).trim();
}
export const apiHasEnv = (name: string) => apiSh(`test -n "$${name}" && echo yes || echo no`) === 'yes';

/** 오늘(한국 날짜)에서 `offset` 일 — `YYYY-MM-DD` */
export const day = (offset: number) => toDateOnlyString(new Date(todayDateOnly().getTime() + offset * 86_400_000));

function setex(key: string, value: unknown) {
  const out = redis(['-x', 'SETEX', key, '900'], JSON.stringify(value));
  if (out !== 'OK') throw new Error(`캐시 심기 실패(${key}): ${out}`);
}

export class FakeTrends {
  private readonly tag = String(randomInt(1_000_000, 9_999_999));
  /** API 가 받는 국회 대수(환경 값이 없으면 22) — 캐시 키에 들어간다 */
  private readonly age = apiSh('printf %s "${ASSEMBLY_AGE:-22}"');
  private readonly keys = new Set<string>();
  /** API 에 열린국회정보 인증키가 있는가 — 있으면 캐시에 없는 목록은 실제 원천에서 받으려 한다 */
  readonly hasAssemblyKey = apiHasEnv('ASSEMBLY_OPEN_API_KEY');
  readonly billPrefix = `PRC_IT241_${this.tag}_`;

  billId = (n: number) => `${this.billPrefix}${n}`;
  /** 재의요구 행의 의안ID — 원안과 뒤가 같고 앞만 `GOV_` 다(실제 자료와 같은 꼴) */
  vetoId = (n: number) => `GOV_IT241_${this.tag}_${n}`;
  /** 가짜 법령일련번호 — 숫자만 */
  mst = (n: number) => `97${this.tag}${n}`;
  /** 시험이 만든 법령 문서를 고르는 조건 */
  get lawWhere() {
    return `source = 'moleg_law' AND external_id LIKE '97${this.tag}%'`;
  }
  get billWhere() {
    return `source = 'assembly_bill' AND external_id LIKE '${this.billPrefix}%'`;
  }
  /** 재의요구 행이 문서로 들어갔다면 그것 — 들어가면 안 된다. 지울 때 함께 본다 */
  get vetoWhere() {
    return `source = 'assembly_bill' AND external_id LIKE 'GOV_IT241_${this.tag}_%'`;
  }

  /** 열린국회정보 원문 모양의 행. 링크 칸도 실제처럼 넣는다 — 저장 값에 실리면 안 된다 */
  bill(n: number, over: Record<string, string> = {}) {
    return {
      BILL_ID: this.billId(n),
      BILL_NO: String(2290000 + n),
      BILL_KND: '법률안',
      BILL_NM: `통합시험법${this.tag} 일부개정법률안(홍길동의원 등 10인)`,
      PPSR_KND: '의원',
      PPSR_NM: '홍길동의원 등 10인',
      PPSL_DT: day(-3),
      JRCMIT_NM: '정무위원회',
      RGS_CONF_NM: ' ',
      LINK_URL: `https://likms.assembly.go.kr/bill/billDetail.do?billId=${this.billId(n)}`,
      ...over,
    };
  }

  /** 법제처 목록의 한 행(매핑을 마친 모양 — 수집기가 캐시에 넣는 것과 같다). 날짜는 `YYYY-MM-DD` */
  law(n: number, o: { promulgated: string; effective: string; name?: string; status?: string }) {
    const compact = (d: string) => d.replace(/-/g, '');
    return mapSearchItem({
      법령일련번호: this.mst(n),
      법령ID: `9${this.tag}`,
      법령명한글: o.name ?? `통합시험법${this.tag}`,
      법령구분명: '법률',
      현행연혁코드: o.status ?? '현행',
      공포일자: compact(o.promulgated),
      공포번호: String(21000 + n),
      제개정구분명: '일부개정',
      소관부처명: '법무부',
      시행일자: compact(o.effective),
    });
  }

  /** 현재 대수 법률안 목록의 첫 쪽을 심는다. `total` 을 행 수와 다르게 주면 받다 만 목록이 된다 */
  seedBills(list: unknown[], total = list.length) {
    const key = assemblyBillPageCacheKey(this.age, 1);
    setex(key, { total, rows: list });
    this.keys.add(key);
  }

  dropBills() {
    redis(['DEL', assemblyBillPageCacheKey(this.age, 1)]);
  }

  /**
   * 받지 못할 목록을 심고, 그때의 실패 사유를 돌려준다. 인증키가 없는 환경에서는 받다 만 목록(전체 건수보다 적게 온 쪽).
   * 키가 있는 환경에서는 수집기가 어긋난 목록을 실제 열린국회정보에서 다시 받으려 하므로, 수집 상한을 넘는 전체 건수로 심는다
   */
  seedBrokenBills(list: unknown[]): string {
    if (this.hasAssemblyKey) {
      this.seedBills(list, 60_001);
      return '열린국회정보의 법률안이 수집 상한(60000건)을 넘었습니다(전체 60001건).';
    }
    this.seedBills(list, list.length + 2);
    return `열린국회정보 목록을 끝까지 받지 못했습니다(받은 ${list.length}건 / 전체 ${list.length + 2}건).`;
  }

  /** 법제처의 두 범위(최근 30일 공포, 60일 안 시행 예정)를 심는다 — 심지 않으면 수집이 실제 법제처를 부른다 */
  seedLaws(promulgated: unknown[], upcoming: unknown[] = []) {
    const ranges = lawRanges(todayDateOnly());
    for (const [range, items] of [[ranges.promulgated, promulgated], [ranges.upcoming, upcoming]] as const) {
      const key = recentLawListCacheKey(range.kind, range.from, range.to, 1);
      setex(key, { total: items.length, page: 1, display: RECENT_LAW_PAGE_SIZE, items });
      this.keys.add(key);
    }
  }

  /** 심은 캐시, 시험이 만든 문서(변경 기록은 함께 지워진다)와 실행 기록을 지운다 */
  cleanup(runIds: string[]) {
    if (this.keys.size) redis(['DEL', ...this.keys]);
    this.keys.clear();
    const ids = runIds.filter((id) => /^[0-9a-f-]{36}$/.test(id)).map((id) => `'${id}'`);
    sql(`
      DELETE FROM regulatory_documents WHERE (${this.billWhere}) OR (${this.vetoWhere}) OR (${this.lawWhere});
      ${ids.length ? `DELETE FROM regulatory_ingestion_runs WHERE id IN (${ids.join(',')});` : ''}
    `);
  }
}
