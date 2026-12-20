import { createHash } from 'crypto';
import { toDateOnlyString } from '../common/date-only';
import { NEW_EVENT_WINDOW_DAYS, type RegulatoryDocType, type RegulatorySourceCode } from './regulatory.types';

/**
 * 받은 문서를 저장된 문서와 견주는 규칙 (T-241, SRS LAW-31) — 순수 함수다.
 * 처음 본 문서, 값이 바뀐 문서, 변경 기록을 만들 문서를 가른다. 쓰기는 `regulatory-store.ts`.
 */

/** 원천 한 행을 우리 문서 칸으로 옮긴 것. 날짜는 `YYYY-MM-DD` 문자열(지문과 비교가 시간대에 흔들리지 않게) */
export interface DocumentDraft {
  source: RegulatorySourceCode;
  externalId: string;
  docType: RegulatoryDocType;
  title: string;
  lawName: string | null;
  lawNameKey: string | null;
  externalLawId: string | null;
  revisionType: string | null;
  stage: string;
  stageDate: string | null;
  result: string | null;
  billNo: string | null;
  proposerKind: string | null;
  proposer: string | null;
  committee: string | null;
  ministry: string | null;
  lawType: string | null;
  promulgationNo: string | null;
  proposedDate: string | null;
  plenaryDate: string | null;
  promulgatedDate: string | null;
  effectiveDate: string | null;
  /** 원천 행에서 점검용으로 남기는 칸 — 인증값이 든 링크는 넣지 않는다 */
  payload: Record<string, unknown> | null;
  /**
   * 이미 저장된 문서면 고치지 않는다. 법제처의 '시행 예정' 목록에서만 본 판은 그 판의 시행일 가운데 일부만 알려 준다 —
   * 그 값으로 덮으면 공포 때 받은 가장 이른 시행일이 뒤 날짜로 바뀐다
   */
  keepStored?: boolean;
}

/** 문서 행에 그대로 들어가는 칸 — 지문과 앞뒤 비교가 같은 목록을 쓴다 */
export const DRAFT_COLUMNS = [
  'docType', 'title', 'lawName', 'lawNameKey', 'externalLawId', 'revisionType', 'stage', 'stageDate', 'result',
  'billNo', 'proposerKind', 'proposer', 'committee', 'ministry', 'lawType', 'promulgationNo',
  'proposedDate', 'plenaryDate', 'promulgatedDate', 'effectiveDate',
] as const;
export type DraftColumn = (typeof DRAFT_COLUMNS)[number];

/** 지문을 만드는 규칙의 판 — 칸을 더하거나 읽는 규칙을 고치면 올린다(모든 문서를 한 번 다시 쓴다. 변경 기록은 단계가 바뀐 것만) */
const FINGERPRINT_VERSION = 1;

/** 저장하는 칸 전부의 지문 — 다음 수집에서 이 값이 다르면 바뀐 문서다. 단계를 가르는 날짜·결과 칸이 모두 들어 있다 */
export function fingerprintOf(draft: DocumentDraft): string {
  const values = [FINGERPRINT_VERSION, ...DRAFT_COLUMNS.map((column) => draft[column] ?? null), draft.payload ?? null];
  return createHash('sha256').update(JSON.stringify(values), 'utf8').digest('hex').slice(0, 40);
}

const DAY_MS = 86_400_000;

/**
 * 처음 본 문서에 변경 기록(new)을 만들 날짜인가 — 제안일(법률안)·공포일(법령)이 오늘에서 30일 안.
 * 처음 수집할 때 들어오는 지난 문서 2만여 건으로 알림이 쏟아지지 않게 한다. 날짜를 모르면 만들지 않는다.
 * @param today 한국 날짜의 UTC 자정(`todayDateOnly()`)
 */
export function withinNewWindow(date: string | null, today: Date): boolean {
  if (!date) return false;
  return date >= toDateOnlyString(new Date(today.getTime() - NEW_EVENT_WINDOW_DAYS * DAY_MS));
}

/** 새 문서인지 가르는 기준 날짜 — 법률안은 제안일, 법령은 공포일 */
export const baseDateOf = (draft: DocumentDraft): string | null => (draft.docType === 'bill' ? draft.proposedDate : draft.promulgatedDate);

/** 저장된 문서에서 비교에 쓰는 칸 — 2만 건이 넘어 이것만 읽는다 */
export interface StoredDocument {
  id: string;
  externalId: string;
  fingerprint: string;
  stage: string;
}

export interface DocumentDiff {
  /** 처음 본 문서. `event` — 변경 기록(new)을 만든다(30일 창 안) */
  creates: { draft: DocumentDraft; fingerprint: string; event: boolean }[];
  /** 값이 바뀐 문서. `fromStage` — 단계가 바뀌었으면 앞 단계(변경 기록 stage 를 만든다), 아니면 null */
  updates: { id: string; draft: DocumentDraft; fingerprint: string; fromStage: string | null }[];
  /** 저장돼 있고 이번에도 원천에 있던 문서(바뀐 것 포함) — 마지막으로 본 때를 찍는다 */
  seenIds: string[];
}

/**
 * @param stored 그 원천의 저장된 문서(externalId → 비교 칸)
 * @param drafts 이번에 받은 문서 — 같은 externalId 가 두 번 오면 앞의 것만 본다
 */
export function diffDocuments(stored: ReadonlyMap<string, StoredDocument>, drafts: readonly DocumentDraft[], today: Date): DocumentDiff {
  const diff: DocumentDiff = { creates: [], updates: [], seenIds: [] };
  const done = new Set<string>();
  for (const draft of drafts) {
    if (done.has(draft.externalId)) continue;
    done.add(draft.externalId);
    const fingerprint = fingerprintOf(draft);
    const had = stored.get(draft.externalId);
    if (!had) {
      diff.creates.push({ draft, fingerprint, event: withinNewWindow(baseDateOf(draft), today) });
      continue;
    }
    diff.seenIds.push(had.id);
    if (draft.keepStored || had.fingerprint === fingerprint) continue;
    diff.updates.push({ id: had.id, draft, fingerprint, fromStage: had.stage !== draft.stage ? had.stage : null });
  }
  return diff;
}

const comparable = (value: unknown): string | null => {
  if (value == null) return null;
  return value instanceof Date ? toDateOnlyString(value) : String(value);
};

/** 변경 기록에 남기는 앞뒤 값 `{ 칸: [앞, 뒤] }` — 바뀐 칸만. 저장된 행의 날짜(Date)와 받은 값(문자열)을 같은 꼴로 견준다 */
export function changedColumns(before: Partial<Record<DraftColumn, unknown>>, after: DocumentDraft): Record<string, [string | null, string | null]> {
  const changes: Record<string, [string | null, string | null]> = {};
  for (const column of DRAFT_COLUMNS) {
    const from = comparable(before[column]);
    const to = comparable(after[column]);
    if (from !== to) changes[column] = [from, to];
  }
  return changes;
}
