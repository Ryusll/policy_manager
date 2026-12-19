import { Prisma } from '@prisma/client';
import { toDateOnlyString } from '../common/date-only';
import { compareKey } from './regulatory-view';
import type { RegulatoryDocType, RegulatorySummaryDto } from './regulatory.types';

/**
 * 입법 동향 요약 숫자와 전체 동향 목록의 조건식 (T-242, SRS LAW-34) — 한 파일에 둔다.
 * 요약의 네 숫자와 그 숫자를 눌렀을 때의 목록(`preset`)이 같은 식(`presetCondition`)에서 나와야 건수가 어긋나지 않는다.
 * 날짜는 모두 한국 날짜의 UTC 자정(`todayDateOnly()`)을 받아 계산한다.
 */

/** 요약의 '최근' — 오늘을 포함한 7일 */
export const BRIEFING_DAYS = 7;
/** 시행 예정 — 내일부터 30일 */
export const UPCOMING_DAYS = 30;
export const DOCUMENT_WINDOW_DAYS = [7, 30, 90] as const;
export const DEFAULT_WINDOW_DAYS = 30;
export const DOCUMENT_PRESETS = ['newBills', 'plenaryPassed', 'promulgated', 'upcoming'] as const;
export type DocumentPreset = (typeof DOCUMENT_PRESETS)[number];

export interface DateRange {
  from: Date;
  to: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY_MS);

/** '최근 N일' — 오늘을 포함한 N일: 오늘−(N−1)일 ~ 오늘 */
export function recentRange(today: Date, days: number): DateRange {
  return { from: addDays(today, -(days - 1)), to: today };
}

/** 시행 예정 — 내일 ~ 오늘+30일(오늘 시행되는 것은 이미 시행 중이다) */
export function upcomingRange(today: Date): DateRange {
  return { from: addDays(today, 1), to: addDays(today, UPCOMING_DAYS) };
}

/** 날짜 값 — 문자열을 date 로 못박아 넘긴다(세션 시간대에 따라 하루가 밀리지 않게) */
const day = (d: Date) => Prisma.sql`${toDateOnlyString(d)}::date`;
const within = (column: Prisma.Sql, r: DateRange) => Prisma.sql`${column} BETWEEN ${day(r.from)} AND ${day(r.to)}`;

/** 목록의 기준 날짜 — 지금 단계에 든 날, 없으면 제안일·공포일. 기간 거르기·정렬·키워드 소급이 함께 쓴다 */
export const BASE_DATE = Prisma.sql`COALESCE(d.stage_date, d.proposed_date, d.promulgated_date)`;

/**
 * JS 정규식의 `\s` 가 가리키는 글자(공백과 줄 끝) — `compareKey` 가 공백으로 떼는 글자다.
 * PostgreSQL 정규식의 `\s` 는 이와 다르다: 줄 바꿈 없는 공백(U+00A0·U+2007·U+202F)과 U+1680·U+FEFF 를 떼지 않고 U+0085 를 뗀다.
 * 그래서 SQL 패턴에는 `\s` 를 쓰지 않고 이 글자들을 하나씩 적는다
 */
const JS_WHITESPACE = [
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
];

/**
 * `compareKey` 와 같은 일을 하는 SQL — 제목에서 공백·가운뎃점·따옴표·괄호를 빼고 소문자로.
 * 떼는 글자는 `regulatory-view.ts` 의 `compareKey` 와 같다(값으로 넘겨 SQL 따옴표와 섞이지 않게 한다). 제목 검색과 맞추기·키워드
 * 소급이 다른 글자를 떼면 같은 제목이 한쪽에서만 찾아진다 — 두 쪽이 실제로 같은 글자를 떼는지는 통합 시험이 DB 에서 견준다
 */
const KEY_STRIP = `[${String.fromCodePoint(...JS_WHITESPACE)}·ㆍ・‧∙•「」『』"'“”‘’()（）\\[\\]]`;
const TITLE_KEY = Prisma.sql`lower(regexp_replace(normalize(d.title, NFC), ${KEY_STRIP}, '', 'g'))`;

/**
 * 요약 숫자 하나의 조건식 — 요약(`briefingCounts`)과 목록의 `preset` 이 이 함수 하나를 쓴다.
 * - newBills: 제안일이 최근 7일인 법률안(폐기·철회된 것은 뺀다)
 * - plenaryPassed: 본회의 의결일이 최근 7일이고 가결된(본회의 의결·정부 이송·공포) 법률안 — 부결은 단계가 폐기라 빠진다
 * - promulgated: 공포일이 최근 7일인 법령
 * - upcoming: 시행일이 내일부터 30일 안인 법령
 */
export function presetCondition(preset: DocumentPreset, today: Date): Prisma.Sql {
  const recent = recentRange(today, BRIEFING_DAYS);
  switch (preset) {
    case 'newBills':
      return Prisma.sql`(d.doc_type = 'bill' AND d.stage <> 'discarded' AND ${within(Prisma.sql`d.proposed_date`, recent)})`;
    case 'plenaryPassed':
      return Prisma.sql`(d.doc_type = 'bill' AND d.stage IN ('plenary_passed', 'transferred', 'promulgated') AND ${within(Prisma.sql`d.plenary_date`, recent)})`;
    case 'promulgated':
      return Prisma.sql`(d.doc_type = 'law' AND ${within(Prisma.sql`d.promulgated_date`, recent)})`;
    case 'upcoming':
      return Prisma.sql`(d.doc_type = 'law' AND ${within(Prisma.sql`d.effective_date`, upcomingRange(today))})`;
  }
}

export interface DocumentFilter {
  type?: RegulatoryDocType;
  /** 제목 검색어 — 공백·기호를 무시하고 찾는다 */
  q?: string;
  /** 기준 날짜가 최근 며칠 안인가(7·30·90, 기본 30) */
  days?: number;
  /** 주면 `type`·`days` 를 무시하고 요약 숫자와 같은 조건으로 거른다 */
  preset?: DocumentPreset;
}

/** 전체 동향 목록의 조건식 */
export function documentCondition(f: DocumentFilter, today: Date): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (f.preset) {
    parts.push(presetCondition(f.preset, today));
  } else {
    if (f.type) parts.push(Prisma.sql`d.doc_type = ${f.type}`);
    parts.push(within(BASE_DATE, recentRange(today, f.days ?? DEFAULT_WINDOW_DAYS)));
  }
  const key = compareKey(f.q);
  if (key) parts.push(Prisma.sql`strpos(${TITLE_KEY}, ${key}) > 0`);
  return Prisma.join(parts, ' AND ');
}

type Db = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** 최근 7일 요약의 네 숫자 — 문서 표를 한 번 훑어 센다 */
export async function briefingCounts(db: Db, today: Date): Promise<RegulatorySummaryDto['briefing']> {
  const [row] = await db.$queryRaw<{ newBills: number; plenaryPassed: number; promulgated: number; upcoming: number }[]>(Prisma.sql`
    SELECT
      (count(*) FILTER (WHERE ${presetCondition('newBills', today)}))::int AS "newBills",
      (count(*) FILTER (WHERE ${presetCondition('plenaryPassed', today)}))::int AS "plenaryPassed",
      (count(*) FILTER (WHERE ${presetCondition('promulgated', today)}))::int AS "promulgated",
      (count(*) FILTER (WHERE ${presetCondition('upcoming', today)}))::int AS "upcoming"
    FROM regulatory_documents d`);
  return { days: BRIEFING_DAYS, newBills: row.newBills, plenaryPassed: row.plenaryPassed, promulgated: row.promulgated, upcoming: row.upcoming };
}

/**
 * 목록 한 쪽의 문서 id 와 전체 건수 — 기준 날짜 내림차순. 줄마다 이 회사가 이미 담은 검토 항목 id 를 함께 준다.
 * 문서는 회사 공용이고, 검토 항목은 `tenant_id` 로 이 회사 것만 잇는다.
 *
 * 한 쪽(100건까지)을 먼저 자르고 그 문서에만 검토 항목을 잇는다. 조건에 맞는 문서 전체에 이은 뒤에 자르면, 항목을 한꺼번에 많이
 * 만든 직후(표의 통계가 아직 낡은 동안) 문서마다 그 회사의 항목을 모두 훑는 계획이 잡혀 목록이 10초 넘게 걸렸다
 */
export async function documentPage(
  db: Db,
  tenantId: string,
  f: DocumentFilter,
  today: Date,
  page: { offset: number; limit: number },
): Promise<{ rows: { id: string; itemId: string | null }[]; total: number }> {
  const where = documentCondition(f, today);
  const [{ n }] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM regulatory_documents d WHERE ${where}`);
  if (!n) return { rows: [], total: 0 };
  const rows = await db.$queryRaw<{ id: string; itemId: string | null }[]>(Prisma.sql`
    SELECT p.id, i.id AS "itemId"
    FROM (
      SELECT d.id, ${BASE_DATE} AS base_date
      FROM regulatory_documents d
      WHERE ${where}
      ORDER BY ${BASE_DATE} DESC NULLS LAST, d.id ASC
      LIMIT ${page.limit} OFFSET ${page.offset}
    ) p
    LEFT JOIN regulatory_review_items i ON i.document_id = p.id AND i.tenant_id = ${tenantId}
    ORDER BY p.base_date DESC NULLS LAST, p.id ASC`);
  return { rows, total: n };
}

/** 맞추기가 읽는 문서 칸(`toMatchDocument` 의 입력) */
export interface RecentDocumentRow {
  id: string;
  docType: string;
  title: string;
  lawNameKey: string | null;
  externalLawId: string | null;
  revisionType: string | null;
  stage: string;
}

/**
 * 키워드를 더했을 때 바로 맞춰 볼 문서 — 기준 날짜가 최근 `days` 일 안인 것(목록의 기간 거르기와 같은 기준 날짜).
 * 제목은 여기서 거르지 않는다 — 맞추기와 같은 함수(`keywordReasons`)가 판정하게 맞추기에 쓰는 칸만 돌려준다
 */
export function recentDocuments(db: Db, today: Date, days: number): Promise<RecentDocumentRow[]> {
  return db.$queryRaw<RecentDocumentRow[]>(Prisma.sql`
    SELECT d.id, d.doc_type AS "docType", d.title, d.law_name_key AS "lawNameKey", d.external_law_id AS "externalLawId",
           d.revision_type AS "revisionType", d.stage
    FROM regulatory_documents d
    WHERE ${within(BASE_DATE, recentRange(today, days))}`);
}
