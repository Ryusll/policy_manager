import { IngestSourceError } from './regulatory-ingest.errors';

/**
 * 열린국회정보 응답 판정 (T-241) — 순수 함수다.
 *
 * 열린국회정보는 오류도 HTTP 200 으로 준다. 정상은 `{ 서비스코드: [{ head: [{ list_total_count }, { RESULT }] }, { row: [...] }] }`,
 * 오류와 '자료 없음'은 서비스코드 없이 `{ RESULT: { CODE, MESSAGE } }` 다. 두 모양을 다 읽고 본문의 결과 코드로 가른다.
 */
export type AssemblyPage =
  | { kind: 'ok'; total: number; rows: unknown[] }
  /** INFO-200 — 해당하는 자료가 없다 */
  | { kind: 'empty' }
  /** 그 밖의 결과 코드(ERROR-290 인증키 거절, ERROR-337 하루 한도 등) */
  | { kind: 'error'; code: string }
  /** 아는 모양이 아니다 — 응답 형식이 바뀌었을 수 있다 */
  | { kind: 'unreadable' };

const CODE = /^(INFO|ERROR)-\d{3}$/;

function resultCode(node: unknown): string | null {
  const code = (node as { RESULT?: { CODE?: unknown } } | null)?.RESULT?.CODE;
  return typeof code === 'string' && CODE.test(code) ? code : null;
}

const byCode = (code: string): AssemblyPage => (code === 'INFO-200' ? { kind: 'empty' } : { kind: 'error', code });

export function parseAssemblyResponse(body: unknown, service: string): AssemblyPage {
  if (!body || typeof body !== 'object') return { kind: 'unreadable' };
  const box = (body as Record<string, unknown>)[service];
  if (!Array.isArray(box)) {
    const code = resultCode(body);
    // 서비스코드 없이 정상 코드만 온 응답은 읽을 행이 없다 — 0건으로 받아들이지 않는다
    return code && code !== 'INFO-000' ? byCode(code) : { kind: 'unreadable' };
  }
  const head = box.map((part) => (part as { head?: unknown })?.head).find(Array.isArray) as unknown[] | undefined;
  if (!head) return { kind: 'unreadable' };
  const code = head.map(resultCode).find(Boolean);
  if (!code) return { kind: 'unreadable' };
  if (code !== 'INFO-000') return byCode(code);
  const count = head.map((h) => (h as { list_total_count?: unknown })?.list_total_count).find((n) => n !== undefined);
  // 전체 건수는 숫자로 온다. 숫자 문자열로 바뀌어도 읽는다
  const total = typeof count === 'number' ? count : typeof count === 'string' && /^\d+$/.test(count) ? Number(count) : NaN;
  if (!Number.isInteger(total) || total < 0) return { kind: 'unreadable' };
  const row = box.map((part) => (part as { row?: unknown })?.row).find((value) => value != null);
  // 행은 배열로 온다. 한 건짜리 쪽이 객체 하나로 와도 한 건으로 읽는다 — 0행으로 읽으면 "끝까지 받지 못했다"는 사유만 남아 원인을 알 수 없다
  const rows = Array.isArray(row) ? (row as unknown[]) : row && typeof row === 'object' ? [row] : [];
  return { kind: 'ok', total, rows };
}

/** 인증키 없이 부르면 오는 견본 응답의 행 수 — 쪽 크기를 얼마로 청하든 첫 5건만 준다(전체 건수는 실제 값 그대로) */
export const ASSEMBLY_SAMPLE_ROWS = 5;

/**
 * 견본 응답인가 — 5건보다 많이 청했는데 5건만 왔고 전체는 그보다 많다. 정상 코드(INFO-000)로 오기 때문에 따로 가른다:
 * 일부만 받은 자료를 저장하면 '소식 없음'과 '못 받음'이 섞인다(ADR-0030)
 */
export function isSampleResponse(total: number, rowCount: number, pageSize: number): boolean {
  return pageSize > ASSEMBLY_SAMPLE_ROWS && rowCount === ASSEMBLY_SAMPLE_ROWS && total > ASSEMBLY_SAMPLE_ROWS;
}

/** 인증키를 받아들이지 않는 코드 — 유효하지 않은 키, 관리자가 막은 키, 폐기된 인증서 */
const KEY_REJECTED = new Set(['ERROR-290', 'INFO-300', 'ERROR-990']);

/**
 * 결과 코드 → 실행 기록의 사유. 인증키가 거절돼도 '설정 필요'가 아니라 실패다 — 키가 있는데 받지 못한 것이라
 * 운영자가 키를 다시 확인해야 한다(키가 아예 없을 때만 '설정 필요')
 */
export function assemblyCodeFailure(code: string): IngestSourceError {
  if (KEY_REJECTED.has(code)) return new IngestSourceError('failed', `열린국회정보가 인증키를 받아들이지 않았습니다(${code}).`);
  if (code === 'ERROR-337') return new IngestSourceError('failed', `열린국회정보의 하루 호출 한도를 넘었습니다(${code}).`);
  return new IngestSourceError('failed', `열린국회정보가 오류로 답했습니다(${code}).`);
}
