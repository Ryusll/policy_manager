import { describe, it, expect } from 'vitest';
import { parseBillTitle } from '../apps/api/src/regulatory/regulatory-bill-rules';

/**
 * 법률안 제목 읽기의 경계 (T-241, SRS LAW-31) — 검토에서 나온 꼴들. 지침의 예시 제목은 `regulatoryIngestBillRules.test.ts`.
 * 실제 목록(견본 179건)에서 본 꼴은 아니다 — 원천의 표기가 흔들릴 때 법률명이 틀리게 뽑혀 회사의 연결 법령과 어긋나지 않게 한다.
 */
describe('법률안 제목 읽기의 경계 parseBillTitle (T-241)', () => {
  it('띄어 쓴 개정 법률안 — "일부 개정 법률안"·"전부 개정 법률안"도 개정으로 읽는다', () => {
    expect(parseBillTitle('국가재정법 일부 개정 법률안')).toEqual({ lawName: '국가재정법', revisionType: '일부개정' });
    expect(parseBillTitle('국가재정법 일부개정 법률안(정부)')).toEqual({ lawName: '국가재정법', revisionType: '일부개정' });
    expect(parseBillTitle('개인정보 보호법 전부 개정 법률안')).toEqual({ lawName: '개인정보 보호법', revisionType: '전부개정' });
    expect(parseBillTitle('독점규제 및 공정거래에 관한 법률 일부 개정 법률안(대안)')).toEqual({ lawName: '독점규제 및 공정거래에 관한 법률', revisionType: '일부개정' });
  });

  it('"제정법률안" 꼬리 — 법률명에 "제정법률"을 붙이지 않는다', () => {
    expect(parseBillTitle('국가우주위원회 설치법 제정법률안')).toEqual({ lawName: '국가우주위원회 설치법', revisionType: '제정' });
    expect(parseBillTitle('디지털 헬스케어법 제정법률안(홍길동의원 등 10인)')).toEqual({ lawName: '디지털 헬스케어법', revisionType: '제정' });
  });

  it('한 법률을 고치거나 없애는 "…에 관한 법률안" — 그 법률의 이름으로 읽는다. 여러 법률을 묶은 것은 지금처럼', () => {
    expect(parseBillTitle('한국은행법 폐지에 관한 법률안')).toEqual({ lawName: '한국은행법', revisionType: '폐지' });
    expect(parseBillTitle('독점규제 및 공정거래에 관한 법률 일부개정에 관한 법률안')).toEqual({ lawName: '독점규제 및 공정거래에 관한 법률', revisionType: '일부개정' });
    const bundle = '전남광주통합특별시 설치에 따른 지방행정체제 개편 반영을 위한 감사원 소관 2개 법률의 일부개정에 관한 법률안';
    expect(parseBillTitle(bundle)).toEqual({ lawName: bundle.slice(0, -1), revisionType: '일부개정' });
    const counted = '어려운 법령용어 정비를 위한 정무위원회 소관 12개 법률 일부개정에 관한 법률안';
    expect(parseBillTitle(counted)).toEqual({ lawName: counted.slice(0, -1), revisionType: '일부개정' });
    // 법률 이름이 아닌 것의 폐지를 다루는 법률안은 건드리지 않는다
    expect(parseBillTitle('사형제도 폐지에 관한 법률안')).toEqual({ lawName: '사형제도 폐지에 관한 법률', revisionType: '폐지' });
  });

  it('겹친 괄호와 대괄호 표기도 끝에서 뗀다 — 가장 바깥 괄호까지', () => {
    expect(parseBillTitle('근로기준법 일부개정법률안(홍길동의원 등 10인(수정))')).toEqual({ lawName: '근로기준법', revisionType: '일부개정' });
    expect(parseBillTitle('근로기준법 일부개정법률안[대안]')).toEqual({ lawName: '근로기준법', revisionType: '일부개정' });
    expect(parseBillTitle('근로기준법 일부개정법률안(대안)[기후에너지환경노동위원장]')).toEqual({ lawName: '근로기준법', revisionType: '일부개정' });
    expect(parseBillTitle('반도체산업 경쟁력 강화 특별법안（홍길동의원 등 12인（수정））')).toEqual({ lawName: '반도체산업 경쟁력 강화 특별법', revisionType: '제정' });
    // 제목 가운데의 괄호는 그대로 둔다
    expect(parseBillTitle('소재·부품·장비(소부장) 산업 특별법 일부개정법률안')).toEqual({ lawName: '소재·부품·장비(소부장) 산업 특별법', revisionType: '일부개정' });
  });

  it('짝이 맞지 않는 괄호나 괄호뿐인 제목은 읽지 않는다', () => {
    expect(parseBillTitle('근로기준법 일부개정법률안 대안)')).toEqual({ lawName: null, revisionType: null });
    expect(parseBillTitle('(대안)')).toEqual({ lawName: null, revisionType: null });
  });

  it('법률명이 없는 토막은 제정안으로 읽지 않는다', () => {
    for (const title of ['법률안', '폐지법률안', '일부개정법률안', '전부개정법률안', '제정법률안', '일부 개정 법률안', '법률안(대안)']) {
      expect(parseBillTitle(title), title).toEqual({ lawName: null, revisionType: null });
    }
  });

  it('제정안의 이름에 든 "폐지"·"제정"은 띄어 써 있으면 꼬리로 보지 않는다', () => {
    expect(parseBillTitle('사형 폐지 법률안')).toEqual({ lawName: '사형 폐지 법률', revisionType: '제정' });
    expect(parseBillTitle('사형폐지에 관한 특별법안')).toEqual({ lawName: '사형폐지에 관한 특별법', revisionType: '제정' });
  });
});
