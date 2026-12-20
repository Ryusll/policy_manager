import { describe, it, expect } from 'vitest';
import { billStage, billToDraft, billsToDrafts, parseBillTitle, pickBillRow } from '../apps/api/src/regulatory/regulatory-bill-rules';

/**
 * 국회 법률안 한 행을 읽는 규칙 (T-241, SRS LAW-31·32) — 단계 판정과 제목 읽기.
 *
 * 막고 싶은 사고:
 * 1. 본회의에서 부결된 법률안이 의결일이 있다는 이유로 '국회 통과'로 보인다(확정되지 않은 것을 확정처럼 — LAW-32)
 * 2. 대안에 반영돼 폐기된 원안이 '심사 중'으로 남는다
 * 3. 제목 끝의 제안자·대안 표기 때문에 법률명을 못 뽑아 회사가 연결한 법령과 맞지 않는다
 * 4. 대통령이 재의를 요구해 다시 표결에서 부결된 법률안이 '정부 이송'(국회 통과)으로 남고, 재의요구 행이 새 법률안으로 들어온다
 */
const row = (over: Record<string, unknown> = {}) =>
  pickBillRow({
    BILL_ID: 'PRC_T241UNIT0001',
    BILL_NO: '2299001',
    BILL_KND: '법률안',
    BILL_NM: '근로기준법 일부개정법률안',
    PPSR_KND: '의원',
    PPSR_NM: '홍길동의원 등 10인',
    PPSL_DT: '2026-11-25',
    JRCMIT_NM: '기후에너지환경노동위원회',
    ...over,
  });

describe('법률안 단계 판정 billStage (T-241)', () => {
  const stage = (over: Record<string, unknown>) => billStage(row(over));

  it('날짜 칸이 제안일뿐이면 접수 — 단계 날짜는 제안일', () => {
    expect(stage({})).toEqual({ stage: 'proposed', stageDate: '2026-11-25', result: null });
  });

  it('소관위에 회부되거나 상정되면 소관위 심사', () => {
    expect(stage({ JRCMIT_CMMT_DT: '2026-11-26' })).toEqual({ stage: 'committee', stageDate: '2026-11-26', result: null });
    expect(stage({ JRCMIT_PRSNT_DT: '2026-12-01' })).toMatchObject({ stage: 'committee', stageDate: '2026-12-01' });
    expect(stage({ JRCMIT_CMMT_DT: '2026-11-26', JRCMIT_PRSNT_DT: '2026-12-01' })).toMatchObject({ stage: 'committee', stageDate: '2026-11-26' });
  });

  it('소관위 처리일이 있어도 결과가 가결이 아니면 소관위 의결로 올리지 않는다', () => {
    const dates = { JRCMIT_CMMT_DT: '2026-11-26', JRCMIT_PROC_DT: '2026-12-03' };
    expect(stage({ ...dates, JRCMIT_PROC_RSLT: '원안가결' })).toEqual({ stage: 'committee_passed', stageDate: '2026-12-03', result: '원안가결' });
    expect(stage({ ...dates, JRCMIT_PROC_RSLT: '수정가결' })).toMatchObject({ stage: 'committee_passed', result: '수정가결' });
    expect(stage(dates)).toEqual({ stage: 'committee', stageDate: '2026-11-26', result: null });
  });

  it('법사위는 회부·상정·처리일 가운데 하나만 있어도 법사위 심사 — 위원장 대안은 회부일 없이 온다', () => {
    const committee = { JRCMIT_PROC_DT: '2026-12-03', JRCMIT_PROC_RSLT: '수정가결' };
    expect(stage({ ...committee, LAW_CMMT_DT: '2026-12-04' })).toEqual({ stage: 'judiciary', stageDate: '2026-12-04', result: '수정가결' });
    expect(stage({ LAW_PRSNT_DT: '2026-12-08' })).toMatchObject({ stage: 'judiciary', stageDate: '2026-12-08' });
    expect(stage({ LAW_PROC_DT: '2026-12-09', LAW_PROC_RSLT: '원안가결' })).toEqual({ stage: 'judiciary', stageDate: '2026-12-09', result: '원안가결' });
  });

  const passed = { JRCMIT_PROC_DT: '2026-12-03', JRCMIT_PROC_RSLT: '수정가결', LAW_PROC_DT: '2026-12-09', LAW_PROC_RSLT: '원안가결', RGS_RSLN_DT: '2026-12-10', RGS_CONF_RSLT: '원안가결' };

  it('본회의에서 가결되면 본회의 의결, 정부 이송일이 차면 이송, 공포일이 차면 공포 — 결과는 가장 뒤 단계의 것', () => {
    expect(stage(passed)).toEqual({ stage: 'plenary_passed', stageDate: '2026-12-10', result: '원안가결' });
    expect(stage({ ...passed, GVRN_TRSF_DT: '2026-12-15' })).toEqual({ stage: 'transferred', stageDate: '2026-12-15', result: '원안가결' });
    expect(stage({ ...passed, GVRN_TRSF_DT: '2026-12-15', PROM_DT: '2026-12-18' })).toEqual({ stage: 'promulgated', stageDate: '2026-12-18', result: '원안가결' });
    expect(stage({ ...passed, RGS_CONF_RSLT: '수정가결' })).toMatchObject({ stage: 'plenary_passed', result: '수정가결' });
    expect(stage({ ...passed, RGS_CONF_RSLT: '대안가결' })).toMatchObject({ stage: 'plenary_passed', result: '대안가결' });
  });

  it('본회의에서 부결되면 의결일·이송일·공포일이 차 있어도 폐기다 — 결과 칸이 날짜 칸보다 먼저', () => {
    const rejected = { ...passed, RGS_CONF_RSLT: '부결' };
    expect(stage(rejected)).toEqual({ stage: 'discarded', stageDate: '2026-12-10', result: '부결' });
    expect(stage({ ...rejected, GVRN_TRSF_DT: '2026-12-15', PROM_DT: '2026-12-18' })).toMatchObject({ stage: 'discarded', result: '부결' });
  });

  it('소관위가 대안반영폐기로 의결한 원안은 본회의 처리 전에도 폐기다', () => {
    expect(stage({ JRCMIT_CMMT_DT: '2026-11-26', JRCMIT_PROC_DT: '2026-12-03', JRCMIT_PROC_RSLT: '대안반영폐기' })).toEqual({
      stage: 'discarded',
      stageDate: '2026-12-03',
      result: '대안반영폐기',
    });
  });

  it('철회·임기만료폐기·폐기도 폐기다. 처리일이 없으면 날짜가 있는 다른 단계의 날, 그것도 없으면 비운다', () => {
    expect(stage({ JRCMIT_PROC_DT: '2026-12-02', JRCMIT_PROC_RSLT: '철회' })).toEqual({ stage: 'discarded', stageDate: '2026-12-02', result: '철회' });
    expect(stage({ RGS_CONF_RSLT: '임기만료폐기' })).toEqual({ stage: 'discarded', stageDate: null, result: '임기만료폐기' });
    expect(stage({ LAW_PROC_RSLT: '폐기', JRCMIT_PROC_DT: '2026-12-03', JRCMIT_PROC_RSLT: '원안가결' })).toEqual({ stage: 'discarded', stageDate: '2026-12-03', result: '폐기' });
  });

  it('본회의 의결일이나 공포일만 있고 본회의 결과가 비면 통과로 읽지 않는다', () => {
    expect(stage({ JRCMIT_CMMT_DT: '2026-11-26', RGS_RSLN_DT: '2026-12-10' })).toMatchObject({ stage: 'committee' });
    expect(stage({ JRCMIT_CMMT_DT: '2026-11-26', RGS_RSLN_DT: '2026-12-10', GVRN_TRSF_DT: '2026-12-15', PROM_DT: '2026-12-18' })).toMatchObject({ stage: 'committee' });
  });
});

describe('법률안 제목 읽기 parseBillTitle (T-241)', () => {
  it('개정 법률안 — 법률명과 제개정 구분', () => {
    expect(parseBillTitle('근로기준법 일부개정법률안')).toEqual({ lawName: '근로기준법', revisionType: '일부개정' });
    expect(parseBillTitle('개인정보 보호법 전부개정법률안')).toEqual({ lawName: '개인정보 보호법', revisionType: '전부개정' });
    expect(parseBillTitle('독점규제 및 공정거래에 관한 법률 일부개정법률안')).toEqual({ lawName: '독점규제 및 공정거래에 관한 법률', revisionType: '일부개정' });
    expect(parseBillTitle('민방위기본법 폐지법률안')).toEqual({ lawName: '민방위기본법', revisionType: '폐지' });
  });

  it('제목 끝의 괄호 표기(제안자·대안·위원장)는 떼고 읽는다 — 여러 개여도, 전각 괄호여도', () => {
    expect(parseBillTitle('근로기준법 일부개정법률안(홍길동의원 등 10인)')).toEqual({ lawName: '근로기준법', revisionType: '일부개정' });
    expect(parseBillTitle('근로기준법 일부개정법률안(대안)')).toEqual({ lawName: '근로기준법', revisionType: '일부개정' });
    expect(parseBillTitle('근로기준법 일부개정법률안(대안)(기후에너지환경노동위원장)')).toEqual({ lawName: '근로기준법', revisionType: '일부개정' });
    expect(parseBillTitle('근로기준법 일부개정법률안（정부）')).toEqual({ lawName: '근로기준법', revisionType: '일부개정' });
    expect(parseBillTitle('  근로기준법   일부개정법률안 (대안) ')).toEqual({ lawName: '근로기준법', revisionType: '일부개정' });
  });

  it('제정 법률안 — 끝의 "안"을 뗀 이름', () => {
    expect(parseBillTitle('인공지능 발전과 신뢰 기반 조성 등에 관한 기본법안')).toEqual({ lawName: '인공지능 발전과 신뢰 기반 조성 등에 관한 기본법', revisionType: '제정' });
    expect(parseBillTitle('중대재해 처벌 등에 관한 법률안(정부)')).toEqual({ lawName: '중대재해 처벌 등에 관한 법률', revisionType: '제정' });
    expect(parseBillTitle('반도체산업 경쟁력 강화 특별법안(홍길동의원 등 12인)')).toEqual({ lawName: '반도체산업 경쟁력 강화 특별법', revisionType: '제정' });
  });

  it('여러 법률을 한꺼번에 고치는 법률안은 제정이 아니라 일부개정으로 읽는다', () => {
    expect(parseBillTitle('정부조직법 개정에 따른 행정안전부 소관 15개 법률의 일부개정에 관한 법률안')).toEqual({
      lawName: '정부조직법 개정에 따른 행정안전부 소관 15개 법률의 일부개정에 관한 법률',
      revisionType: '일부개정',
    });
  });

  it('법률안 꼴이 아니면 둘 다 비운다', () => {
    expect(parseBillTitle('근로기준법 일부개정법률안에 대한 수정안')).toEqual({ lawName: null, revisionType: null });
    expect(parseBillTitle('국정감사 결과보고서 채택의 건')).toEqual({ lawName: null, revisionType: null });
    expect(parseBillTitle('법안')).toEqual({ lawName: null, revisionType: null });
    expect(parseBillTitle('')).toEqual({ lawName: null, revisionType: null });
  });

  it('자소가 풀린 제목(NFD)도 합친 꼴로 읽는다', () => {
    expect(parseBillTitle('근로기준법 일부개정법률안'.normalize('NFD'))).toEqual({ lawName: '근로기준법', revisionType: '일부개정' });
  });
});

describe('원천 행 읽기 pickBillRow · billToDraft (T-241)', () => {
  it('빈 값·공백뿐인 값은 null, 날짜 칸은 날짜가 아니면 null, 모르는 칸(링크)은 받지 않는다', () => {
    const picked = pickBillRow({
      BILL_ID: ' PRC_X ',
      BILL_NM: '근로기준법   일부개정법률안',
      RGS_CONF_RSLT: ' ',
      PPSL_DT: '2026-13-45',
      JRCMIT_CMMT_DT: '20261126',
      PROM_DT: '',
      LINK_URL: 'https://likms.assembly.go.kr/bill/billDetail.do?billId=PRC_X',
    });
    expect(picked).toMatchObject({ BILL_ID: 'PRC_X', BILL_NM: '근로기준법 일부개정법률안', RGS_CONF_RSLT: null, PPSL_DT: null, JRCMIT_CMMT_DT: null, PROM_DT: null });
    expect(Object.keys(picked)).not.toContain('LINK_URL');
    expect(pickBillRow(null).BILL_ID).toBeNull();
  });

  it('문서 칸으로 옮긴다 — 의안ID·의안번호·제목에서 뽑은 법률명·비교 키·제안자·소관위·날짜', () => {
    const draft = billToDraft(row({ BILL_NM: '개인정보 보호법 일부개정법률안(홍길동의원 등 10인)', JRCMIT_CMMT_DT: '2026-11-26' }));
    expect(draft).toMatchObject({
      source: 'assembly_bill',
      externalId: 'PRC_T241UNIT0001',
      docType: 'bill',
      title: '개인정보 보호법 일부개정법률안(홍길동의원 등 10인)',
      lawName: '개인정보 보호법',
      lawNameKey: '개인정보보호법',
      revisionType: '일부개정',
      stage: 'committee',
      stageDate: '2026-11-26',
      result: null,
      billNo: '2299001',
      proposerKind: '의원',
      proposer: '홍길동의원 등 10인',
      committee: '기후에너지환경노동위원회',
      proposedDate: '2026-11-25',
      plenaryDate: null,
      promulgatedDate: null,
      effectiveDate: null,
      externalLawId: null,
    });
    // payload 에는 단계를 가른 날짜·결과 칸만 — 행을 통째로 넣지 않는다(원천의 링크 칸이 따라 들어온다)
    expect(draft!.payload).toEqual({ JRCMIT_CMMT_DT: '2026-11-26' });
    expect(billToDraft(row())!.payload).toBeNull();
  });

  it('본회의 의결일은 부결이어도 그대로 남긴다 — 통과로 읽는 것은 단계가 가른다', () => {
    const draft = billToDraft(row({ RGS_RSLN_DT: '2026-12-10', RGS_CONF_RSLT: '부결' }));
    expect(draft).toMatchObject({ stage: 'discarded', plenaryDate: '2026-12-10', result: '부결' });
  });

  it('공포된 법률안은 공포일·공포번호를 싣는다', () => {
    const draft = billToDraft(row({ RGS_RSLN_DT: '2026-12-10', RGS_CONF_RSLT: '원안가결', GVRN_TRSF_DT: '2026-12-15', PROM_DT: '2026-12-18', PROM_NO: '21234', PROM_LAW_NM: '근로기준법' }));
    expect(draft).toMatchObject({ stage: 'promulgated', stageDate: '2026-12-18', promulgatedDate: '2026-12-18', promulgationNo: '21234', plenaryDate: '2026-12-10' });
  });

  it('의안ID·의안명이 없거나 법률안이 아닌 행은 문서로 만들지 않는다', () => {
    expect(billToDraft(row({ BILL_ID: '' }))).toBeNull();
    expect(billToDraft(row({ BILL_NM: ' ' }))).toBeNull();
    expect(billToDraft(row({ BILL_KND: '결의안' }))).toBeNull();
    // 종류 칸이 비어 오면 버리지 않는다 — 요청이 법률안만 청한다
    expect(billToDraft(row({ BILL_KND: '' }))).not.toBeNull();
  });
});

describe('재의요구 행 합치기 billsToDrafts (T-241)', () => {
  // 본회의를 통과해 정부로 넘어간 원안과, 같은 의안번호로 온 재의요구 행(의안ID 가 GOV_ 로 시작, 제안자 대통령, 소관위 자리에 본회의)
  const original = (over: Record<string, unknown> = {}) => row({ RGS_RSLN_DT: '2026-11-13', RGS_CONF_RSLT: '원안가결', GVRN_TRSF_DT: '2026-11-21', ...over });
  const veto = (over: Record<string, unknown> = {}) =>
    row({ BILL_ID: 'GOV_T241UNIT0001', PPSR_KND: '정부', PPSR_NM: '대통령', JRCMIT_NM: '본회의', PPSL_DT: '2026-12-01', ...over });
  const rejected = { RGS_RSLN_DT: '2026-12-17', RGS_CONF_RSLT: '부결' };

  it('재의에서 부결되면 원안이 폐기다 — 단계 날짜와 본회의 의결일은 다시 표결한 날, 결과는 부결. 재의요구 행은 문서가 되지 않는다(행 순서와 무관)', () => {
    for (const rows of [[original(), veto(rejected)], [veto(rejected), original()]]) {
      const { drafts, returned, skipped } = billsToDrafts(rows);
      expect({ returned, skipped }).toEqual({ returned: 1, skipped: 0 });
      expect(drafts).toHaveLength(1);
      expect(drafts[0]).toMatchObject({
        externalId: 'PRC_T241UNIT0001',
        stage: 'discarded',
        stageDate: '2026-12-17',
        result: '부결',
        plenaryDate: '2026-12-17', // 가장 뒤의 본회의 의결일 — 원안이 통과한 날(11-13)은 payload 에 남는다
        proposerKind: '의원',
        proposer: '홍길동의원 등 10인',
        committee: '기후에너지환경노동위원회',
        proposedDate: '2026-11-25',
      });
      // 왜 폐기로 읽었는지 — 원안의 칸과 재의 요구일·표결일·결과가 함께 남는다
      expect(drafts[0].payload).toEqual({
        RGS_RSLN_DT: '2026-11-13', RGS_CONF_RSLT: '원안가결', GVRN_TRSF_DT: '2026-11-21',
        RECONSIDER_DT: '2026-12-01', RECONSIDER_RSLN_DT: '2026-12-17', RECONSIDER_RSLT: '부결',
      });
    }
  });

  it('재의요구만 오고 아직 표결 전이면 원안 단계 그대로(정부 이송) — 요구일만 남긴다', () => {
    const { drafts, returned } = billsToDrafts([original(), veto()]);
    expect(returned).toBe(1);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ stage: 'transferred', stageDate: '2026-11-21', result: '원안가결', plenaryDate: '2026-11-13' });
    expect(drafts[0].payload).toMatchObject({ RECONSIDER_DT: '2026-12-01' });
    expect(Object.keys(drafts[0].payload!)).not.toContain('RECONSIDER_RSLT');
  });

  it('재의 중에 임기가 끝나 폐기된 것도 폐기다 — 표결일이 없으면 요구일을 단계 날짜로', () => {
    const expired = billsToDrafts([original(), veto({ RGS_CONF_RSLT: '임기만료폐기' })]).drafts[0];
    expect(expired).toMatchObject({ stage: 'discarded', stageDate: '2026-12-01', result: '임기만료폐기', plenaryDate: '2026-11-13' });
    const dated = billsToDrafts([original(), veto({ RGS_CONF_RSLT: '임기만료폐기', RGS_RSLN_DT: '2028-05-29' })]).drafts[0];
    expect(dated).toMatchObject({ stage: 'discarded', stageDate: '2028-05-29' });
  });

  it('재의에서 다시 가결되면 폐기로 읽지 않는다 — 원안 행의 날짜 칸대로(공포일이 차면 공포)', () => {
    const passedAgain = veto({ RGS_RSLN_DT: '2026-12-17', RGS_CONF_RSLT: '가결' });
    expect(billsToDrafts([original(), passedAgain]).drafts[0]).toMatchObject({ stage: 'transferred', result: '원안가결', plenaryDate: '2026-12-17' });
    const promulgated = billsToDrafts([original({ PROM_DT: '2026-12-22', PROM_NO: '21300' }), passedAgain]).drafts[0];
    expect(promulgated).toMatchObject({ stage: 'promulgated', stageDate: '2026-12-22', promulgatedDate: '2026-12-22' });
    expect(promulgated.payload).toMatchObject({ RECONSIDER_RSLT: '가결' });
  });

  it('짝이 분명하지 않으면 합치지 않고 행마다 문서로 둔다 — 원안이 없거나 둘이거나, 재의요구 행이 둘', () => {
    const alone = billsToDrafts([veto(rejected)]);
    expect(alone).toMatchObject({ returned: 0, skipped: 0 });
    expect(alone.drafts.map((d) => [d.externalId, d.stage])).toEqual([['GOV_T241UNIT0001', 'discarded']]);

    const twoOriginals = billsToDrafts([original(), original({ BILL_ID: 'PRC_T241UNIT0002' }), veto(rejected)]);
    expect(twoOriginals.returned).toBe(0);
    expect(twoOriginals.drafts.map((d) => [d.externalId, d.stage])).toEqual([
      ['PRC_T241UNIT0001', 'transferred'],
      ['PRC_T241UNIT0002', 'transferred'],
      ['GOV_T241UNIT0001', 'discarded'],
    ]);

    const twoVetoes = billsToDrafts([original(), veto(rejected), veto({ BILL_ID: 'GOV_T241UNIT0009' })]);
    expect(twoVetoes.returned).toBe(0);
    expect(twoVetoes.drafts.map((d) => [d.externalId, d.stage])).toEqual([
      ['PRC_T241UNIT0001', 'transferred'],
      ['GOV_T241UNIT0001', 'discarded'],
      ['GOV_T241UNIT0009', 'proposed'],
    ]);
  });

  it('의안번호가 다른 법률안은 건드리지 않는다. 받은 행 수 = 문서 + 합친 재의요구 행 + 읽지 못한 행', () => {
    const other = row({ BILL_ID: 'PRC_T241UNIT0003', BILL_NO: '2299003', RGS_RSLN_DT: '2026-11-13', RGS_CONF_RSLT: '원안가결', GVRN_TRSF_DT: '2026-11-21' });
    const rows = [original(), veto(rejected), other, row({ BILL_ID: 'PRC_T241UNIT0004', BILL_NO: '2299004', BILL_NM: '' }), row({ BILL_ID: '', BILL_NO: '2299001' })];
    const { drafts, returned, skipped } = billsToDrafts(rows);
    expect(drafts.map((d) => [d.externalId, d.stage])).toEqual([
      ['PRC_T241UNIT0001', 'discarded'],
      ['PRC_T241UNIT0003', 'transferred'],
    ]);
    expect(drafts[1].payload).toEqual({ RGS_RSLN_DT: '2026-11-13', RGS_CONF_RSLT: '원안가결', GVRN_TRSF_DT: '2026-11-21' });
    expect({ returned, skipped }).toEqual({ returned: 1, skipped: 2 });
    expect(drafts.length + returned + skipped).toBe(rows.length);
  });
});
