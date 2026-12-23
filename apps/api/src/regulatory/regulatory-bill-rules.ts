import { parseDateOnly } from '../common/date-only';
import { compareKey } from './regulatory-view';
import type { DocumentDraft } from './regulatory-diff';
import type { BillStage } from './regulatory.types';

/**
 * 국회 법률안 한 행을 문서로 읽는 규칙 (T-241, SRS LAW-31·32) — 단계 판정, 제목에서 법률명·제개정 구분 뽑기.
 * 순수 함수다. 원천은 열린국회정보 '의안정보 통합 API'(ALLBILLV2) — 접수부터 공포까지가 한 행에 있다.
 */

/** 원천 행에서 읽는 칸. 링크·보고서 파일 주소는 받지 않는다 — 원문 주소는 `officialUrl` 이 의안ID 로 조립한다 */
export const BILL_COLUMNS = [
  'BILL_ID', 'BILL_NO', 'BILL_KND', 'BILL_NM', 'PPSR_KND', 'PPSR_NM', 'PPSL_DT', 'JRCMIT_NM',
  'JRCMIT_CMMT_DT', 'JRCMIT_PRSNT_DT', 'JRCMIT_PROC_DT', 'JRCMIT_PROC_RSLT',
  'LAW_CMMT_DT', 'LAW_PRSNT_DT', 'LAW_PROC_DT', 'LAW_PROC_RSLT',
  'RGS_PRSNT_DT', 'RGS_RSLN_DT', 'RGS_CONF_RSLT', 'GVRN_TRSF_DT', 'PROM_LAW_NM', 'PROM_DT', 'PROM_NO',
] as const;
export type BillColumn = (typeof BILL_COLUMNS)[number];
export type AssemblyBillRow = Record<BillColumn, string | null>;

/** 문서 행의 칸으로 옮기지 않고 `payload` 에 두는 칸 — 단계를 왜 그렇게 읽었는지 뒤에 확인할 수 있게 */
const PAYLOAD_COLUMNS: readonly BillColumn[] = [
  'JRCMIT_CMMT_DT', 'JRCMIT_PRSNT_DT', 'JRCMIT_PROC_DT', 'JRCMIT_PROC_RSLT',
  'LAW_CMMT_DT', 'LAW_PRSNT_DT', 'LAW_PROC_DT', 'LAW_PROC_RSLT',
  'RGS_PRSNT_DT', 'RGS_RSLN_DT', 'RGS_CONF_RSLT', 'GVRN_TRSF_DT', 'PROM_LAW_NM', 'PROM_DT', 'PROM_NO',
];

const isDateColumn = (column: BillColumn) => column.endsWith('_DT');
/** 원천 값 → 글. 글자·숫자만 읽고 공백은 한 칸으로 줄인다 */
const cellText = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).normalize('NFC').replace(/\s+/g, ' ').trim() : '');

/** 원천 행 → 우리가 읽는 칸만. 빈 값·공백뿐인 값(`RGS_CONF_NM: " "` 같은)은 null, 날짜 칸은 `YYYY-MM-DD` 날짜가 아니면 null */
export function pickBillRow(raw: unknown): AssemblyBillRow {
  const source = (raw ?? {}) as Record<string, unknown>;
  const row = {} as AssemblyBillRow;
  for (const column of BILL_COLUMNS) {
    const text = cellText(source[column]);
    row[column] = text && (!isDateColumn(column) || parseDateOnly(text)) ? text : null;
  }
  return row;
}

/**
 * 값이 있는데 날짜로 읽지 못해 `pickBillRow` 가 비우는 날짜 칸의 수. 비운 칸은 "그 단계에 가지 않았다"로 읽힌다 — 원천이 날짜 형식을
 * 바꾼 날 모든 법률안이 접수 단계로 보인다. 받는 쪽이 이 수를 세어 그런 목록을 쓰지 않는다(`regulatory-plausibility.ts`)
 */
export function unreadableDateCells(raw: unknown): number {
  if (!raw || typeof raw !== 'object') return 0;
  const source = raw as Record<string, unknown>;
  let count = 0;
  for (const column of BILL_COLUMNS) {
    const value = source[column];
    if (!isDateColumn(column) || value == null) continue;
    const text = cellText(value);
    // 공백뿐인 글은 빈 값이다. 글자·숫자가 아닌 값(객체·배열)은 그 자체로 읽지 못한 것이다
    if (typeof value === 'string' && !text) continue;
    if (!parseDateOnly(text)) count += 1;
  }
  return count;
}

/** 원안가결·수정가결·대안가결 */
const PASSED = /가결/;
/** 대안반영폐기·임기만료폐기·폐기, 철회, 부결 */
const DROPPED = /폐기|철회|부결/;
const passed = (result: string | null) => !!result && PASSED.test(result);

/**
 * 재의요구 행인가. 대통령이 재의를 요구한 법률안은 같은 의안번호로 한 행이 더 온다 — 의안ID 가 `GOV_` 로 시작하고(뒤는 원안과 같다)
 * 제안자는 '대통령', 소관위 자리는 '본회의'다(2026-12-20 실호출: 22대에 재의에서 부결된 것만 27건). 새 법률안이 아니다
 */
const isReturned = (row: AssemblyBillRow) => !!row.BILL_ID && row.BILL_ID.startsWith('GOV_');

/**
 * 단계 판정 — **결과 칸이 먼저**다. 어느 단계에서든 부결·폐기·철회·대안반영폐기면 날짜 칸이 차 있어도 폐기다
 * (본회의 의결일이 있는 부결 법률안을 '국회 통과'로 보이면 안 된다 — 실제 예: 2215678). 소관위가 대안반영폐기로 의결한 원안은
 * 본회의 처리 전에도 폐기로 본다.
 *
 * 그 밖에는 날짜 칸이 채워진 가장 뒤 단계를 고르되, 의결 단계(소관위 의결·본회의 의결과 그 뒤의 이송·공포)는 결과가 가결일 때만
 * 인정한다. 원천의 진행 상태 문자열(PROC_STAGE_CD)은 기준이 공개돼 있지 않고 부결·대안반영폐기에서 날짜 칸과 어긋나 쓰지 않는다.
 *
 * @param returned 이 법률안의 재의요구 행. 재의에서 부결·폐기됐으면 원안도 폐기다 — 원안 행은 '원안가결·정부 이송'에서 바뀌지 않아
 *   그대로 읽으면 죽은 법률안이 '국회 통과'로 남는다(실제 예: 2208496 상법 일부개정법률안(대안), 2025-04-17 재의 부결)
 */
export function billStage(row: AssemblyBillRow, returned?: AssemblyBillRow | null): { stage: BillStage; stageDate: string | null; result: string | null } {
  if (returned?.RGS_CONF_RSLT && DROPPED.test(returned.RGS_CONF_RSLT)) {
    return { stage: 'discarded', stageDate: returned.RGS_RSLN_DT ?? returned.PPSL_DT, result: returned.RGS_CONF_RSLT };
  }
  const steps = [
    { result: row.RGS_CONF_RSLT, date: row.RGS_RSLN_DT },
    { result: row.LAW_PROC_RSLT, date: row.LAW_PROC_DT },
    { result: row.JRCMIT_PROC_RSLT, date: row.JRCMIT_PROC_DT },
  ];
  const dropped = steps.find((s) => s.result && DROPPED.test(s.result));
  if (dropped) {
    return { stage: 'discarded', stageDate: dropped.date ?? steps.find((s) => s.date)?.date ?? null, result: dropped.result };
  }
  // 가장 뒤 단계의 결과 — 본회의, 법사위, 소관위 순
  const result = steps.find((s) => s.result)?.result ?? null;
  if (passed(row.RGS_CONF_RSLT)) {
    if (row.PROM_DT) return { stage: 'promulgated', stageDate: row.PROM_DT, result };
    if (row.GVRN_TRSF_DT) return { stage: 'transferred', stageDate: row.GVRN_TRSF_DT, result };
    if (row.RGS_RSLN_DT) return { stage: 'plenary_passed', stageDate: row.RGS_RSLN_DT, result };
  }
  // 법사위는 회부된 날부터 — 위원장 대안은 회부일 없이 상정·처리일만 오기도 한다
  const judiciary = row.LAW_CMMT_DT ?? row.LAW_PRSNT_DT ?? row.LAW_PROC_DT;
  if (judiciary) return { stage: 'judiciary', stageDate: judiciary, result };
  if (row.JRCMIT_PROC_DT && passed(row.JRCMIT_PROC_RSLT)) return { stage: 'committee_passed', stageDate: row.JRCMIT_PROC_DT, result };
  const committee = row.JRCMIT_CMMT_DT ?? row.JRCMIT_PRSNT_DT;
  if (committee) return { stage: 'committee', stageDate: committee, result };
  return { stage: 'proposed', stageDate: row.PPSL_DT, result };
}

export type BillRevisionType = '일부개정' | '전부개정' | '제정' | '폐지';

/** 괄호 → 짝을 맞출 때의 종류. 반각과 전각은 같은 괄호로 본다 */
const CLOSER: Record<string, string> = { ')': '(', '）': '(', ']': '[', '］': '[' };
const OPENER: Record<string, string> = { '(': '(', '（': '(', '[': '[', '［': '[' };

/**
 * 제목 끝의 괄호 표기를 뗀다 — (대안), (홍길동의원 등 10인), (정부), [대안]. 괄호 안에 괄호가 겹쳐 있으면 가장 바깥 짝까지 뗀다.
 * 짝이 맞지 않거나 떼고 나면 남는 것이 없으면 그대로 둔다(읽지 못한 제목으로 남는다)
 */
function stripTailNotes(title: string): string {
  let text = title;
  for (;;) {
    if (!CLOSER[text.charAt(text.length - 1)]) return text;
    const wanted: string[] = [];
    let open = -1;
    for (let i = text.length - 1; i >= 0 && open < 0; i -= 1) {
      const ch = text.charAt(i);
      if (CLOSER[ch]) wanted.push(CLOSER[ch]);
      else if (OPENER[ch]) {
        if (wanted.pop() !== OPENER[ch]) return text;
        if (!wanted.length) open = i;
      }
    }
    const head = open > 0 ? text.slice(0, open).trim() : '';
    if (!head) return text;
    text = head;
  }
}

/** 띄어 쓴 꼴(`일부 개정 법률안`)도 읽는다. 폐지·제정은 붙여 쓴 꼬리만 — `사형 폐지 법률안` 은 그 이름의 제정안이다 */
const REVISION = /^(.+?)\s*(?:((?:일부|전부)\s*개정)\s*법률안|(폐지|제정)법률안)$/;
const ABOUT = /^(.+?)\s*((?:일부|전부)\s*개정|폐지)에 관한 법률안$/;
/** 법률명 없이 꼬리만 남은 토막 — `법률`, `폐지법률`, `일부개정법률` */
const FRAGMENT = /^(?:(?:일부|전부)\s*개정|폐지|제정)?(?:에 관한)?\s*(?:법률|법)$/;
const kindOf = (text: string) => text.replace(/\s/g, '') as BillRevisionType;

/**
 * 제목에서 대상 법률명과 제개정 구분을 뽑는다 — 회사가 연결한 법령과 맞추는 재료(T-242).
 *
 * - `근로기준법 일부개정법률안(홍길동의원 등 10인)` → 근로기준법 · 일부개정 (끝의 괄호 표기는 뗀다 — 대안·제안자)
 * - `○○법 전부개정법률안`, `○○법 폐지법률안` → ○○법 · 전부개정/폐지. `○○법 제정법률안` → ○○법 · 제정
 * - `○○ 기본법안`, `○○에 관한 법률안` → 끝의 '안'을 뗀 이름 · 제정
 * - `○○법 폐지에 관한 법률안`, `○○에 관한 법률 일부개정에 관한 법률안` → 한 법률을 없애거나 고치는 법률안 — 그 법률의 이름
 * - `… 소관 15개 법률의 일부개정에 관한 법률안` → 여러 법률을 한꺼번에 고치는 법률안이다. 꼴은 제정안이지만 새 제도를 만드는 것이
 *   아니라 '일부개정'으로 읽는다(제정 검토로 권하지 않게). 이름은 그 법률안의 이름 그대로 — 등록 법령과는 맞지 않는다
 * - 그 밖(수정안, 법률명이 없는 토막 등)은 둘 다 null
 */
export function parseBillTitle(title: string): { lawName: string | null; revisionType: BillRevisionType | null } {
  const text = stripTailNotes((title ?? '').normalize('NFC').replace(/\s+/g, ' ').trim());
  const about = ABOUT.exec(text);
  if (about) {
    const target = about[1].trim();
    const single = /(?:법|법률)$/.test(target) && !/\d+\s*개\s*법률$/.test(target);
    return { lawName: single ? target : text.slice(0, -1), revisionType: kindOf(about[2]) };
  }
  const revision = REVISION.exec(text);
  if (revision) return { lawName: revision[1].trim(), revisionType: kindOf(revision[2] ?? revision[3]) };
  const name = /(?:법|법률)안$/.test(text) ? text.slice(0, -1).trim() : '';
  if (name && !FRAGMENT.test(name)) return { lawName: name, revisionType: '제정' };
  return { lawName: null, revisionType: null };
}

/**
 * 원천 행 → 문서. 의안ID·의안명이 없거나 법률안이 아닌 행(동의안·결의안 — 요청에서 법률안만 청하지만 한 번 더 거른다)은 null.
 * `plenaryDate` 는 결과와 상관없이 본회의 의결일 그대로다 — '국회 통과'로 읽는 것은 단계가 가른다.
 * @param returned 이 법률안의 재의요구 행(있으면). 단계 판정에 쓰고, 요구일·다시 표결한 날·결과를 `payload` 에 남긴다.
 *   다시 표결했으면 `plenaryDate` 는 그날이다(가장 뒤의 본회의 의결일 — 재의에서 부결된 법률안이 본회의에서 부결된 법률안과 같은 꼴이 된다)
 */
export function billToDraft(row: AssemblyBillRow, returned?: AssemblyBillRow | null): DocumentDraft | null {
  if (!row.BILL_ID || !row.BILL_NM) return null;
  if (row.BILL_KND && row.BILL_KND !== '법률안') return null;
  const { stage, stageDate, result } = billStage(row, returned);
  const { lawName, revisionType } = parseBillTitle(row.BILL_NM);
  const payload: Record<string, string> = {};
  for (const column of PAYLOAD_COLUMNS) {
    const value = row[column];
    if (value) payload[column] = value;
  }
  if (returned) {
    const reconsider = { RECONSIDER_DT: returned.PPSL_DT, RECONSIDER_RSLN_DT: returned.RGS_RSLN_DT, RECONSIDER_RSLT: returned.RGS_CONF_RSLT };
    for (const [key, value] of Object.entries(reconsider)) if (value) payload[key] = value;
  }
  return {
    source: 'assembly_bill',
    externalId: row.BILL_ID,
    docType: 'bill',
    title: row.BILL_NM,
    lawName,
    lawNameKey: lawName ? compareKey(lawName) : null,
    externalLawId: null,
    revisionType,
    stage,
    stageDate,
    result,
    billNo: row.BILL_NO,
    proposerKind: row.PPSR_KND,
    proposer: row.PPSR_NM,
    committee: row.JRCMIT_NM,
    ministry: null,
    lawType: null,
    promulgationNo: row.PROM_NO,
    proposedDate: row.PPSL_DT,
    plenaryDate: returned?.RGS_RSLN_DT ?? row.RGS_RSLN_DT,
    promulgatedDate: row.PROM_DT,
    effectiveDate: null,
    payload: Object.keys(payload).length ? payload : null,
  };
}

/**
 * 받은 행 전부 → 문서. 재의요구 행은 문서로 만들지 않고 같은 의안번호의 원안에 합친다 — 따로 두면 대통령이 낸 새 법률안처럼 보이고,
 * 원안은 재의에서 부결돼도 '정부 이송'(국회 통과)으로 남는다(LAW-32). 같은 의안번호에 원안과 재의요구 행이 꼭 하나씩일 때만 합치고,
 * 아니면 그 행대로 문서를 만든다(짝을 짐작하지 않고, 자료를 버리지 않는다).
 * @returns `returned` — 원안에 합친 재의요구 행 수, `skipped` — 문서로 읽지 못한 행 수. 받은 행 수 = 문서 + returned + skipped
 */
export function billsToDrafts(rows: readonly AssemblyBillRow[]): { drafts: DocumentDraft[]; returned: number; skipped: number } {
  const originals = new Map<string, number>();
  const returnedBy = new Map<string, AssemblyBillRow[]>();
  for (const row of rows) {
    if (!row.BILL_NO || !row.BILL_ID) continue;
    if (isReturned(row)) returnedBy.set(row.BILL_NO, [...(returnedBy.get(row.BILL_NO) ?? []), row]);
    else originals.set(row.BILL_NO, (originals.get(row.BILL_NO) ?? 0) + 1);
  }
  const pairOf = (row: AssemblyBillRow) => {
    const pairs = row.BILL_NO ? returnedBy.get(row.BILL_NO) : undefined;
    return pairs?.length === 1 && originals.get(row.BILL_NO!) === 1 ? pairs[0] : undefined;
  };
  const drafts: DocumentDraft[] = [];
  let returned = 0;
  let skipped = 0;
  for (const row of rows) {
    const pair = pairOf(row);
    if (pair === row) {
      returned += 1;
      continue;
    }
    const draft = billToDraft(row, isReturned(row) ? null : pair);
    if (draft) drafts.push(draft);
    else skipped += 1;
  }
  return { drafts, returned, skipped };
}
