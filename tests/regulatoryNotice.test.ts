import { describe, it, expect } from 'vitest';
import { NOTICE_TITLE_LIMIT, TREND_NOTICE_KIND, TREND_NOTICE_LINK, certaintyLabel, trendNotice, type NoticeDocument } from '../apps/api/src/regulatory/regulatory-notice';

/**
 * 입법 동향 알림 문구 (T-242, SRS NOTIFY-4·LAW-32) — 수집 한 번에 회사마다 한 건으로 묶은 알림의 제목과 본문.
 *
 * 막고 싶은 사고:
 * 1. 법률안(본회의를 통과한 것 포함)을 확정된 법령처럼 적는다
 * 2. 새 항목도 단계 변경도 없는데 빈 알림이 간다
 * 3. 문서가 많은 날 본문이 제목으로 가득 찬다(3건 + '외 N건'), 공포된 법령이 법률안 뒤에 묻힌다
 */

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const bill = (title: string, stage = 'proposed'): NoticeDocument => ({ docType: 'bill', stage, title });
const law = (title: string, effective: string | null = '2027-01-01'): NoticeDocument => ({ docType: 'law', stage: 'promulgated', title, effectiveDate: effective ? d(effective) : null });

const CAUTION = '법률안은 아직 확정된 법령이 아닙니다. 국회를 통과해도 공포 전에는 확정이 아닙니다.';
const CLOSING = '입법 동향 화면에서 확인하고 검토 상태를 남겨 주세요.';

describe('입법 동향 알림 문구 (T-242)', () => {
  it('새 항목도 단계 변경도 없으면 알림이 없다', () => {
    expect(trendNotice({ created: [], stageChanged: [] })).toBeNull();
  });

  it('알림 종류와 이동 주소', () => {
    expect(TREND_NOTICE_KIND).toBe('legislative_trend');
    expect(TREND_NOTICE_LINK).toBe('/trends');
    expect(trendNotice({ created: [bill('가 법률안')], stageChanged: [] })?.link).toBe('/trends');
  });

  it('확정 정도를 문서마다 가른다 — 법률안, 국회 통과(공포 전), 공포, 폐기', () => {
    expect(certaintyLabel(bill('x', 'proposed'))).toBe('법률안');
    expect(certaintyLabel(bill('x', 'committee'))).toBe('법률안');
    expect(certaintyLabel(bill('x', 'judiciary'))).toBe('법률안');
    expect(certaintyLabel(bill('x', 'plenary_passed'))).toBe('국회 통과(공포 전)');
    expect(certaintyLabel(bill('x', 'transferred'))).toBe('국회 통과(공포 전)');
    expect(certaintyLabel(bill('x', 'promulgated'))).toBe('공포');
    expect(certaintyLabel(bill('x', 'discarded'))).toBe('폐기');
    expect(certaintyLabel(law('x'))).toBe('공포');
  });

  it('새 항목 — 법률안과 공포를 나눠 세고, 공포 법령에는 시행일을 적는다', () => {
    const n = trendNotice({ created: [bill('근로기준법 일부개정법률안(홍길동의원 등 10인)'), law('산업안전보건법')], stageChanged: [] })!;
    expect(n.title).toBe('[입법 동향] 새 검토 항목 2건');
    expect(n.body.split('\n')).toEqual([
      '새 검토 항목 2건(법률안 1건, 공포 법령 1건)',
      '· [공포] 산업안전보건법 (시행 2027-01-01)',
      '· [법률안] 근로기준법 일부개정법률안(홍길동의원 등 10인)',
      CAUTION,
      CLOSING,
    ]);
  });

  it('본회의를 통과한 법률안은 공포로 세지 않는다 — 머리에 "국회 통과(공포 전)"', () => {
    const n = trendNotice({ created: [bill('최저임금법 일부개정법률안(대안)', 'plenary_passed')], stageChanged: [] })!;
    expect(n.body.split('\n')).toEqual(['새 검토 항목 1건(법률안 1건)', '· [국회 통과(공포 전)] 최저임금법 일부개정법률안(대안)', CAUTION, CLOSING]);
    expect(n.body).not.toContain('[공포]');
  });

  it('공포된 것만 있으면 "확정이 아니다" 안내를 붙이지 않는다 — 시행일을 모르면 적지 않는다', () => {
    const n = trendNotice({ created: [law('고용보험법', null)], stageChanged: [] })!;
    expect(n.body.split('\n')).toEqual(['새 검토 항목 1건(공포 법령 1건)', '· [공포] 고용보험법', CLOSING]);
  });

  it(`제목은 ${NOTICE_TITLE_LIMIT}건까지 적고 나머지는 "외 N건" — 확정된 것부터 적는다`, () => {
    const created = [bill('가 법률안'), bill('나 법률안'), bill('다 법률안', 'transferred'), bill('라 법률안'), law('마 법')];
    const n = trendNotice({ created, stageChanged: [] })!;
    expect(n.title).toBe('[입법 동향] 새 검토 항목 5건');
    expect(n.body.split('\n')).toEqual([
      '새 검토 항목 5건(법률안 4건, 공포 법령 1건)',
      '· [공포] 마 법 (시행 2027-01-01)',
      '· [국회 통과(공포 전)] 다 법률안',
      '· [법률안] 가 법률안',
      '외 2건',
      CAUTION,
      CLOSING,
    ]);
  });

  it('딱 3건이면 "외 N건"이 없다', () => {
    const n = trendNotice({ created: [bill('가'), bill('나'), bill('다')], stageChanged: [] })!;
    expect(n.body).not.toContain('외 ');
  });

  it('단계 변경 — 법률안은 바뀐 단계 이름을 덧붙이고, 폐기는 머리 표기로 알린다', () => {
    const n = trendNotice({ created: [], stageChanged: [bill('근로기준법 일부개정법률안', 'plenary_passed'), bill('최저임금법 일부개정법률안', 'discarded'), bill('고용보험법 일부개정법률안', 'committee')] })!;
    expect(n.title).toBe('[입법 동향] 단계가 바뀐 검토 항목 3건');
    expect(n.body.split('\n')).toEqual([
      '단계가 바뀐 검토 항목 3건',
      '· [국회 통과(공포 전)] 근로기준법 일부개정법률안 — 본회의 의결',
      '· [법률안] 고용보험법 일부개정법률안 — 소관위 심사',
      '· [폐기] 최저임금법 일부개정법률안',
      CAUTION,
      CLOSING,
    ]);
  });

  it('공포된 법률안의 단계 변경은 "공포"로 적는다 — 안내 문장은 붙지 않는다', () => {
    const n = trendNotice({ created: [], stageChanged: [bill('근로기준법 일부개정법률안', 'promulgated')] })!;
    expect(n.body.split('\n')).toEqual(['단계가 바뀐 검토 항목 1건', '· [공포] 근로기준법 일부개정법률안', CLOSING]);
  });

  it('새 항목과 단계 변경이 함께 있으면 한 건에 둘 다 적는다', () => {
    const n = trendNotice({ created: [law('마 법')], stageChanged: [bill('가 법률안', 'transferred')] })!;
    expect(n.title).toBe('[입법 동향] 새 검토 항목 1건 · 단계 변경 1건');
    expect(n.body.split('\n')).toEqual([
      '새 검토 항목 1건(공포 법령 1건)',
      '· [공포] 마 법 (시행 2027-01-01)',
      '단계가 바뀐 검토 항목 1건',
      '· [국회 통과(공포 전)] 가 법률안 — 정부 이송',
      CAUTION,
      CLOSING,
    ]);
  });
});
