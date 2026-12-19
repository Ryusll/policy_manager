import { describe, it, expect } from 'vitest';
import type { Prisma } from '@prisma/client';
import { parseDateOnly, toDateOnlyString } from '../apps/api/src/common/date-only';
import {
  BRIEFING_DAYS,
  DOCUMENT_PRESETS,
  UPCOMING_DAYS,
  documentCondition,
  presetCondition,
  recentRange,
  upcomingRange,
} from '../apps/api/src/regulatory/regulatory-summary';
import { compareKey } from '../apps/api/src/regulatory/regulatory-view';

/**
 * 입법 동향 요약 숫자와 전체 동향 목록의 조건식 (T-242, SRS LAW-34) — 만들어진 SQL 조각과 날짜 값을 본다(실행은 통합 시험).
 *
 * 막고 싶은 사고:
 * 1. '최근 7일'이 오늘을 빼거나 8일을 세고, '시행 예정'이 오늘 시행되는 법령을 넣는다
 * 2. 요약 숫자와 그 숫자를 눌렀을 때의 목록이 다른 조건으로 세어 건수가 어긋난다
 * 3. 부결·폐기된 법률안이 '국회 통과'나 '새 법률안'에 든다
 * 4. 목록의 제목 검색이 맞추기와 다른 글자 규칙으로 공백·기호를 뗀다
 */

const TODAY = parseDateOnly('2026-12-19')!;
const range = (r: { from: Date; to: Date }) => [toDateOnlyString(r.from), toDateOnlyString(r.to)];
/** 조건식의 글(값 자리는 ?) — 줄바꿈·겹친 공백을 하나로 */
const text = (s: Prisma.Sql) => s.sql.replace(/\s+/g, ' ').trim();

describe('입법 동향 요약의 날짜 범위 (T-242)', () => {
  it('최근 N일은 오늘을 포함한 N일이다', () => {
    expect(BRIEFING_DAYS).toBe(7);
    expect(range(recentRange(TODAY, 7))).toEqual(['2026-12-13', '2026-12-19']);
    expect(range(recentRange(TODAY, 1))).toEqual(['2026-12-19', '2026-12-19']);
    expect(range(recentRange(TODAY, 30))).toEqual(['2026-11-20', '2026-12-19']);
    expect(range(recentRange(TODAY, 90))).toEqual(['2026-09-21', '2026-12-19']);
  });

  it('시행 예정은 내일부터 30일이다 — 오늘 시행되는 것은 이미 시행 중이다', () => {
    expect(UPCOMING_DAYS).toBe(30);
    expect(range(upcomingRange(TODAY))).toEqual(['2026-12-20', '2027-01-18']);
  });

  it('달과 해가 바뀌는 날에도 하루씩 센다', () => {
    const newYear = parseDateOnly('2027-01-03')!;
    expect(range(recentRange(newYear, 7))).toEqual(['2026-12-28', '2027-01-03']);
    expect(range(upcomingRange(newYear))).toEqual(['2027-01-04', '2027-02-02']);
    expect(range(recentRange(parseDateOnly('2028-03-01')!, 7))).toEqual(['2028-02-24', '2028-03-01']); // 윤년 2월 29일
  });
});

describe('요약 숫자의 조건식 (T-242)', () => {
  it('새 법률안 — 제안일이 최근 7일인 법률안, 폐기된 것은 뺀다', () => {
    const c = presetCondition('newBills', TODAY);
    expect(text(c)).toBe("(d.doc_type = 'bill' AND d.stage <> 'discarded' AND d.proposed_date BETWEEN ?::date AND ?::date)");
    expect(c.values).toEqual(['2026-12-13', '2026-12-19']);
  });

  it('국회 통과 — 본회의 의결일이 최근 7일이고 가결된 단계(본회의 의결·정부 이송·공포)인 법률안. 부결(폐기 단계)은 들지 않는다', () => {
    const c = presetCondition('plenaryPassed', TODAY);
    expect(text(c)).toBe("(d.doc_type = 'bill' AND d.stage IN ('plenary_passed', 'transferred', 'promulgated') AND d.plenary_date BETWEEN ?::date AND ?::date)");
    expect(c.values).toEqual(['2026-12-13', '2026-12-19']);
  });

  it('공포 — 공포일이 최근 7일인 법령(법률안의 공포는 세지 않는다)', () => {
    const c = presetCondition('promulgated', TODAY);
    expect(text(c)).toBe("(d.doc_type = 'law' AND d.promulgated_date BETWEEN ?::date AND ?::date)");
    expect(c.values).toEqual(['2026-12-13', '2026-12-19']);
  });

  it('시행 예정 — 시행일이 내일부터 30일 안인 법령', () => {
    const c = presetCondition('upcoming', TODAY);
    expect(text(c)).toBe("(d.doc_type = 'law' AND d.effective_date BETWEEN ?::date AND ?::date)");
    expect(c.values).toEqual(['2026-12-20', '2027-01-18']);
  });
});

describe('전체 동향 목록의 조건식 (T-242)', () => {
  const BASE = 'COALESCE(d.stage_date, d.proposed_date, d.promulgated_date) BETWEEN ?::date AND ?::date';

  it.each(DOCUMENT_PRESETS)('preset %s 는 요약 숫자와 같은 조건식이다 — type·days 를 함께 줘도 무시한다', (preset) => {
    const summary = presetCondition(preset, TODAY);
    for (const filter of [{ preset }, { preset, type: 'law' as const, days: 90 }, { preset, type: 'bill' as const, days: 7 }]) {
      const list = documentCondition(filter, TODAY);
      expect(text(list)).toBe(text(summary));
      expect(list.values).toEqual(summary.values);
    }
  });

  it('기본은 기준 날짜(지금 단계의 날 → 제안일 → 공포일)가 최근 30일 안인 문서다', () => {
    const c = documentCondition({}, TODAY);
    expect(text(c)).toBe(BASE);
    expect(c.values).toEqual(['2026-11-20', '2026-12-19']);
  });

  it('days 와 type 을 주면 그 기간·종류로 거른다', () => {
    expect(documentCondition({ days: 7 }, TODAY).values).toEqual(['2026-12-13', '2026-12-19']);
    expect(documentCondition({ days: 90 }, TODAY).values).toEqual(['2026-09-21', '2026-12-19']);
    const typed = documentCondition({ type: 'bill', days: 7 }, TODAY);
    expect(text(typed)).toBe(`d.doc_type = ? AND ${BASE}`);
    expect(typed.values).toEqual(['bill', '2026-12-13', '2026-12-19']);
  });

  it('검색어는 공백·기호를 뗀 비교 키로 제목의 비교 키 안에서 찾는다', () => {
    const c = documentCondition({ q: ' 개인정보 「보호」 ' }, TODAY);
    expect(text(c)).toBe(`${BASE} AND strpos(lower(regexp_replace(normalize(d.title, NFC), ?, '', 'g')), ?) > 0`);
    expect(c.values.slice(0, 2)).toEqual(['2026-11-20', '2026-12-19']);
    expect(c.values[3]).toBe('개인정보보호');
  });

  it('SQL 이 제목에서 떼는 글자는 compareKey 와 같다', () => {
    const pattern = documentCondition({ q: '가나' }, TODAY).values[2] as string;
    const strip = new RegExp(pattern, 'g');
    const samples = ['개인정보 보호법', '남녀고용평등과 일ㆍ가정 양립 지원에 관한 법률', '「근로기준법」 일부개정법률안(대안)', "AI '기본'법 “안” [대안]", '중대재해　처벌 등에 관한 법률', '일·가정・양립‧지원∙법•안 『시행』 （안）'];
    samples.push('개인정보\u00a0보호법', '개인정보\u2007보호\u202f법\ufeff', '일\u0387가정 양립');
    for (const s of samples) expect(s.normalize('NFC').replace(strip, '').toLowerCase(), s).toBe(compareKey(s));
  });

  it('SQL 패턴은 글자를 하나씩 적는다 — 정규식 엔진마다 뜻이 다른 공백 묶음을 쓰지 않고, JS 가 공백으로 보는 글자를 모두 담는다', () => {
    // PostgreSQL 의 \s 는 JS 의 \s 보다 좁다(줄 바꿈 없는 공백 U+00A0·U+2007·U+202F, U+FEFF, U+1680 을 떼지 않는다).
    // 엔진이 실제로 같은 글자를 떼는지는 통합 시험(regulatory-input)이 실제 DB 로 견준다 — 여기서는 패턴의 꼴만 본다
    const pattern = documentCondition({ q: '가나' }, TODAY).values[2] as string;
    expect(pattern.startsWith('[') && pattern.endsWith(']'), pattern).toBe(true);
    const body = pattern.slice(1, -1).replace(/\\([[\]])/g, '$1');
    expect(body, '역슬래시 묶음이 남아 있다').not.toContain('\\');
    const listed = new Set(Array.from(body));
    const hex = (c: string) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

    const bmp: string[] = [];
    for (let n = 0; n <= 0xffff; n += 1) if (n < 0xd800 || n > 0xdfff) bmp.push(String.fromCharCode(n));
    expect(bmp.filter((c) => /\s/.test(c) && !listed.has(c)).map(hex), '패턴에 빠진 공백 글자').toEqual([]);
    // 패턴에 적힌 글자는 모두 compareKey 가 떼는 글자이고, compareKey 가 떼는 글자는 (NFC 로 바꾼 꼴로) 모두 패턴에 있다
    expect([...listed].filter((c) => compareKey(c) !== '').map(hex), 'compareKey 는 떼지 않는 글자').toEqual([]);
    expect(bmp.filter((c) => compareKey(c) === '' && !listed.has(c.normalize('NFC'))).map(hex), '패턴에 빠진 글자').toEqual([]);
  });

  it('공백·기호뿐인 검색어는 거르지 않는다 — 빈 키는 모든 제목에 맞는다', () => {
    for (const q of ['', '   ', '· ·', '( )']) expect(text(documentCondition({ q }, TODAY)), q).toBe(BASE);
  });

  it('preset 에 검색어를 함께 주면 그 안에서 찾는다', () => {
    const c = documentCondition({ preset: 'upcoming', q: '산업안전' }, TODAY);
    expect(text(c)).toBe(`${text(presetCondition('upcoming', TODAY))} AND strpos(lower(regexp_replace(normalize(d.title, NFC), ?, '', 'g')), ?) > 0`);
    expect(c.values[3]).toBe('산업안전');
  });
});
