/**
 * 열린국회정보 응답 캐시 키 (T-241) — 수집기와 시험이 같은 함수를 쓴다(통합 시험은 이 키로 가짜 응답을 캐시에 심어 국회 API 없이 돈다.
 * `lawgokr/lawgokr-cache-keys.ts` 와 같은 관례).
 */

/** 한 번에 받는 건수 — 열린국회정보가 받는 최대값 */
export const ASSEMBLY_PAGE_SIZE = 1000;

/**
 * 캐시에 두는 시간(초) — 5분 안쪽. 길면 인증키를 뺀 뒤에도 캐시로 수집이 성공처럼 보인다.
 * 쓸모는 실패한 실행을 바로 다시 돌릴 때 이미 받은 쪽을 다시 청하지 않는 것뿐이다(수집은 하루에 한 번이다)
 */
export const ASSEMBLY_CACHE_TTL_SECONDS = 240;

/**
 * 의안정보 통합 API(ALLBILLV2)의 법률안 목록 한 쪽 — 값은 `{ total, rows, unreadableDates }`(rows 는 `pickBillRow` 를 거친 원천 행,
 * unreadableDates 는 그때 날짜로 읽지 못해 비운 칸 수).
 * @param age 국회 대수(숫자 문자열, 예 '22')
 */
export const assemblyBillPageCacheKey = (age: string, page: number) => `assembly:allbillv2:v1:bill:${age}:${ASSEMBLY_PAGE_SIZE}:${page}`;
