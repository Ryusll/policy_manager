import type { RegulatoryRunStatus } from './regulatory.types';

/**
 * 원천 하나의 수집을 끝내는 실패 (T-241) — 실행 기록의 상태와 사유를 정한다.
 *
 * `message` 는 통합 관리 화면에 그대로 보인다. 고정 문구와 상태 코드만 싣는다 — 인증값, 요청 주소, 환경 변수 이름,
 * 상대 서버가 준 원문을 넣지 않는다(법제처·열린국회정보 주소에는 인증값이 붙는다).
 */
export class IngestSourceError extends Error {
  constructor(
    /** failed — 받지 못했다(인증값이 있는데 견본 응답이 온 것도) / not_configured — 인증값이 없어 수집하지 않았다 */
    readonly status: Extract<RegulatoryRunStatus, 'failed' | 'not_configured'>,
    message: string,
    /** 실행 기록의 detail 에 남길 것(쪽 수·받은 건수 등) */
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'IngestSourceError';
  }
}

/** 예상하지 못한 오류에 쓰는 사유 — 원문은 서버 로그에만 남긴다 */
export const UNEXPECTED_INGEST_ERROR = '수집 중 오류가 났습니다. 서버 로그를 확인하세요.';

/** 인증값이 든 환경 변수 — 값이 글에 그대로 실리면 이름이 없어도 가린다 */
const SECRET_ENVS = ['ASSEMBLY_OPEN_API_KEY', 'LAW_GO_KR_OC'] as const;
/** 이보다 짧은 값은 가리지 않는다 — 한두 글자짜리 값으로 글 전체가 지워지지 않게 */
const MIN_SECRET_LENGTH = 4;
/**
 * `이름=값` 꼴의 인증값 — 이름이 KEY 로 끝나거나 OC 인 것. 앞 구분자(`?`·`&`·`;`·`&amp;`)를 가리지 않고, `:` 로 잇는 꼴(JSON·설정 줄)과
 * 주소에 다시 실린 꼴(`%3D`)도 본다. 값은 다음 구분자나 따옴표 앞까지
 */
const NAMED_SECRET = /((?<![A-Za-z0-9])(?:[A-Za-z0-9_]*KEY|OC)["']?\s*(?:[=:]|%3D)\s*["']?)[^&;\s"'<>(){}[\],]*/gi;
/** 가리기 전에 자르는 길이 — 긴 본문이 실려 와도 정규식이 오래 돌지 않게 */
const SCAN_LENGTH = 2000;

/** 로그에 남길 오류 글 — 인증값(KEY·OC)은 가린다. 오류의 `cause` 는 싣지 않는다(주소가 들어 있을 수 있다) */
export function safeErrorText(error: unknown): string {
  let text = (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, SCAN_LENGTH);
  for (const name of SECRET_ENVS) {
    const secret = process.env[name]?.trim();
    if (!secret || secret.length < MIN_SECRET_LENGTH) continue;
    for (const form of new Set([secret, encodeURIComponent(secret)])) text = text.split(form).join('***');
  }
  return text.replace(NAMED_SECRET, '$1***').slice(0, 500);
}

const CAUSE_CODE = /^[A-Z][A-Z0-9_]{1,40}$/;

/**
 * 연결 실패의 원인 코드(ENOTFOUND·ECONNREFUSED·CERT_HAS_EXPIRED 등) — fetch 는 실패를 모두 'fetch failed' 로 올리고 원인은 `cause` 에 둔다.
 * 코드 꼴인 값만 돌려준다. `cause` 의 문구에는 호스트 이름과 주소가 들어 있어 쓰지 않는다
 */
export function causeCode(error: unknown): string | null {
  const codeOf = (value: unknown) => {
    const code = (value as { code?: unknown } | null | undefined)?.code;
    return typeof code === 'string' && CAUSE_CODE.test(code) ? code : null;
  };
  return codeOf((error as { cause?: unknown } | null | undefined)?.cause) ?? codeOf(error);
}
