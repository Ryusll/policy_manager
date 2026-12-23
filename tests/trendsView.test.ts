import { describe, expect, it } from 'vitest';
import {
  briefingCells,
  certaintyBadge,
  collectionGap,
  documentFacts,
  formatCount,
  itemByline,
  presetDocType,
  presetLink,
  reasonText,
  safeExternalUrl,
  sourceNotice,
  stageLabelKey,
  timeLabel,
} from '../apps/web/src/lib/regulatoryView';
import {
  DOCUMENT_PRESETS,
  KEYWORD_BACKFILL_DAYS,
  MAX_KEYWORD_LENGTH,
  REGULATORY_CERTAINTIES,
  REGULATORY_SOURCES,
  REGULATORY_STAGES,
  REGULATORY_STALE_HOURS,
  REVIEW_STATES,
  SOURCE_DOC_TYPE,
  SUGGESTED_ACTIONS,
} from '../apps/web/src/api/regulatory';
import * as apiTypes from '../apps/api/src/regulatory/regulatory.types';
import { certaintyOf, stageOn, toDocumentDto, type RegulatoryDocumentRow } from '../apps/api/src/regulatory/regulatory-view';
import { billDoc, en, ko, lawDoc, notStarted, source, summaryOf, t, tEn } from './trendsKit';

/*
 * 입법 동향 화면의 판정과 문구 조립(T-243, SRS LAW-32·34) — lib/regulatoryView 의 순수 함수.
 * 그리기는 tests/trendsScreen.test.ts·trendsLists.test.ts, 주소 쿼리는 tests/trendsFilter.test.ts.
 */

describe('확정 정도 배지 — 법률안과 공포 법령을 가른다 (T-243, SRS LAW-32)', () => {
  it('certainty 마다 정해진 문구로 그린다 — 법률안(확정 아님)·국회 통과(공포 전)·공포(확정)·폐기', () => {
    const label = (c: string) => ko[certaintyBadge(c).labelKey];
    expect(label('proposal')).toBe('법률안(확정 아님)');
    expect(label('passed')).toBe('국회 통과(공포 전)');
    expect(label('enacted')).toBe('공포(확정)');
    expect(label('dropped')).toBe('폐기');
    expect(REGULATORY_CERTAINTIES.map((c) => en[certaintyBadge(c).labelKey])).toEqual([
      'Bill (not final)',
      'Passed (not yet promulgated)',
      'Promulgated (final)',
      'Dropped',
    ]);
  });

  it('네 배지는 서로 다른 모양이다 — 법률안은 점선 테두리(아직 확정이 아니다), 폐기는 회색', () => {
    const classes = REGULATORY_CERTAINTIES.map((c) => certaintyBadge(c).className);
    expect(new Set(classes).size).toBe(4);
    expect(certaintyBadge('proposal').className).toContain('border-dashed');
    for (const c of ['passed', 'enacted', 'dropped']) expect(certaintyBadge(c).className, c).not.toContain('border-dashed');
    expect(certaintyBadge('dropped').className).toMatch(/bg-gray-100.*text-gray-500/);
    expect(certaintyBadge('enacted').className).toContain('emerald');
  });

  it('모르는 값은 법률안(확정 아님)으로 그린다 — 확정된 것처럼 보이는 쪽으로 기울지 않는다', () => {
    for (const odd of ['', 'final', 'ENACTED', 'undefined']) expect(certaintyBadge(odd), odd).toEqual(certaintyBadge('proposal'));
  });

  it('서버의 판정(certaintyOf)이 내는 값마다 배지가 있고, 공포 전 법률안이 공포(확정)로 그려지는 일이 없다', () => {
    for (const stage of apiTypes.BILL_STAGES) {
      const certainty = certaintyOf('bill', stage);
      expect(REGULATORY_CERTAINTIES, stage).toContain(certainty);
      const label = ko[certaintyBadge(certainty).labelKey];
      if (stage !== 'promulgated') expect(label, stage).not.toBe('공포(확정)');
    }
    expect(ko[certaintyBadge(certaintyOf('bill', 'plenary_passed')).labelKey]).toBe('국회 통과(공포 전)');
    expect(ko[certaintyBadge(certaintyOf('bill', 'transferred')).labelKey]).toBe('국회 통과(공포 전)');
    expect(ko[certaintyBadge(certaintyOf('law', 'promulgated')).labelKey]).toBe('공포(확정)');
  });
});

describe('단계·날짜 줄 (T-243)', () => {
  it('서버가 내는 단계마다 ko·en 이름이 있다, 모르는 단계는 "단계 확인 필요"', () => {
    const lawStages = [stageOn('law', 'promulgated', null, new Date('2026-12-19')), stageOn('law', 'promulgated', new Date('2026-12-01'), new Date('2026-12-19'))];
    expect(lawStages).toEqual(['promulgated', 'in_force']);
    for (const stage of [...apiTypes.BILL_STAGES, ...lawStages]) {
      expect(REGULATORY_STAGES, stage).toContain(stage);
      expect(ko[stageLabelKey(stage)], stage).toBeTruthy();
      expect(en[stageLabelKey(stage)], stage).toBeTruthy();
    }
    expect(stageLabelKey('no_such_stage')).toBe('regulatory.stage.unknown');
    expect(ko['regulatory.stage.unknown']).toBe('단계 확인 필요');
  });

  it('심사 중인 법률안 — 지금 단계와 날짜, 제안일, 소관위, 의안번호', () => {
    expect(documentFacts(billDoc(), t)).toEqual(['소관위 심사 2026-12-10', '제안 2026-12-01', '환경노동위원회', '의안번호 2215001']);
  });

  it('막 접수된 법률안은 제안일을 두 번 적지 않는다', () => {
    expect(documentFacts(billDoc({ stage: 'proposed', stageDate: '2026-12-01', committee: null }), t)).toEqual(['접수 2026-12-01', '의안번호 2215001']);
  });

  it('본회의 의결일은 가결된 법률안에만 적는다 — 정부 이송·공포 단계에서', () => {
    const transferred = billDoc({ stage: 'transferred', stageDate: '2026-12-12', certainty: 'passed', plenaryDate: '2026-12-09' });
    expect(documentFacts(transferred, t)).toEqual(['정부 이송 2026-12-12', '본회의 의결 2026-12-09', '제안 2026-12-01', '환경노동위원회', '의안번호 2215001']);
    // 지금 단계가 본회의 의결이면 같은 날짜를 되풀이하지 않는다
    const passed = billDoc({ stage: 'plenary_passed', stageDate: '2026-12-09', certainty: 'passed', plenaryDate: '2026-12-09' });
    expect(documentFacts(passed, t).filter((f) => f.includes('본회의 의결'))).toEqual(['본회의 의결 2026-12-09']);
  });

  it('부결·철회된 법률안은 의결일이 있어도 "본회의 의결"로 적지 않고, 원천의 처리 결과를 곁에 적는다', () => {
    const rejected = billDoc({ stage: 'discarded', stageDate: '2026-12-09', certainty: 'dropped', plenaryDate: '2026-12-09', result: '부결' });
    const facts = documentFacts(rejected, t);
    expect(facts[0]).toBe('폐기(부결) 2026-12-09');
    expect(facts.join(' ')).not.toContain('본회의 의결');
    expect(documentFacts(billDoc({ stage: 'discarded', certainty: 'dropped', result: null }), t)[0]).toBe('폐기 2026-12-10');
  });

  it('공포된 법률안은 공포번호까지 적는다', () => {
    const done = billDoc({ stage: 'promulgated', stageDate: '2026-12-15', certainty: 'enacted', plenaryDate: '2026-12-09', promulgationNo: '20123' });
    expect(documentFacts(done, t)).toEqual(['공포 2026-12-15', '본회의 의결 2026-12-09', '제안 2026-12-01', '환경노동위원회', '의안번호 2215001', '공포번호 20123']);
  });

  it('공포 법령 — 시행 전이면 "시행 예정", 시행 중이면 "시행 중"과 "시행"', () => {
    expect(documentFacts(lawDoc(), t)).toEqual(['공포 2026-12-15', '시행 예정 2027-03-15', '일부개정', '법률', '개인정보보호위원회', '공포번호 20123']);
    const inForce = documentFacts(lawDoc({ stage: 'in_force', effectiveDate: '2026-12-16' }), t);
    expect(inForce.slice(0, 3)).toEqual(['시행 중', '공포 2026-12-15', '시행 2026-12-16']);
    // 시행일을 모르면 적지 않는다
    expect(documentFacts(lawDoc({ effectiveDate: null }), t).join(' ')).not.toContain('시행');
  });

  it('서버가 만든 응답(toDocumentDto)을 그대로 받아 그린다 — 칸 이름이 어긋나지 않는다', () => {
    const row: RegulatoryDocumentRow = {
      id: 'd1',
      source: 'assembly_bill',
      externalId: 'PRC_T243B',
      docType: 'bill',
      title: '산업안전보건법 일부개정법률안',
      lawName: '산업안전보건법',
      revisionType: '일부개정',
      stage: 'plenary_passed',
      stageDate: new Date('2026-12-09T00:00:00.000Z'),
      result: null,
      billNo: '2215002',
      proposerKind: '정부',
      proposer: null,
      committee: '환경노동위원회',
      ministry: null,
      lawType: null,
      promulgationNo: null,
      proposedDate: new Date('2026-11-20T00:00:00.000Z'),
      plenaryDate: new Date('2026-12-09T00:00:00.000Z'),
      promulgatedDate: null,
      effectiveDate: null,
      firstSeenAt: new Date('2026-11-20T03:00:00.000Z'),
      lastChangedAt: null,
    };
    const dto = toDocumentDto(row, new Date('2026-12-19T00:00:00.000Z'));
    expect(ko[certaintyBadge(dto.certainty).labelKey]).toBe('국회 통과(공포 전)');
    expect(documentFacts(dto, t)).toEqual(['본회의 의결 2026-12-09', '제안 2026-11-20', '환경노동위원회', '의안번호 2215002']);
    expect(safeExternalUrl(dto.officialUrl)).toBe(dto.officialUrl);
  });
});

describe('닿은 까닭 문구 (T-243)', () => {
  const law = (links: number, mentions: number) => ({ type: 'law' as const, lawId: 'l1', lawName: '근로기준법', links, mentions });

  it('연결·언급한 법령 — 있는 것만 적는다', () => {
    expect(reasonText(law(3, 1), t)).toBe('연결 3건·언급 1곳: 근로기준법');
    expect(reasonText(law(2, 0), t)).toBe('연결 2건: 근로기준법');
    expect(reasonText(law(0, 4), t)).toBe('언급 4곳: 근로기준법');
  });

  it('연결·언급이 모두 없어진 항목은 0건이라고 적지 않는다', () => {
    const text = reasonText(law(0, 0), t);
    expect(text).toBe('연결했던 법령: 근로기준법');
    expect(text).not.toMatch(/0건|0곳/);
  });

  it('키워드와 직접 담음', () => {
    expect(reasonText({ type: 'keyword', keyword: '개인정보' }, t)).toBe('키워드: 개인정보');
    expect(reasonText({ type: 'manual' }, t)).toBe('직접 담음');
  });

  it("영어는 이름 뒤에 수를 둔다 — 1건이어도 '1 mentions'처럼 복수형으로 읽히지 않게", () => {
    expect(reasonText(law(1, 1), tEn)).toBe('Links 1 · mentions 1: 근로기준법');
    expect(reasonText(law(1, 0), tEn)).toBe('Links 1: 근로기준법');
    expect(reasonText(law(0, 1), tEn)).toBe('Mentions 1: 근로기준법');
    expect(reasonText(law(3, 2), tEn)).toBe('Links 3 · mentions 2: 근로기준법');
  });
});

describe('검토 항목의 마지막 손 (T-243)', () => {
  const at = '2026-12-10T03:10:00.000Z';
  const by = { id: 'u1', name: '박관리' };

  it("직접 담고 아무도 고치지 않았으면 '담음' — 서버는 사람이 고치기 전까지 updatedAt 을 createdAt 과 같게 둔다", () => {
    expect(itemByline({ createdAt: at, updatedAt: at, updatedBy: by }, t)).toBe('박관리 담음');
    expect(itemByline({ createdAt: at, updatedAt: at, updatedBy: by }, tEn)).toBe('Added by 박관리');
    // 같은 때를 다르게 적은 값(밀리초 생략)도 같은 때로 본다
    expect(itemByline({ createdAt: at, updatedAt: '2026-12-10T03:10:00Z', updatedBy: by }, t)).toBe('박관리 담음');
  });

  it("고쳤으면 '수정'과 그 시각", () => {
    expect(itemByline({ createdAt: at, updatedAt: '2026-12-18T05:00:00.000Z', updatedBy: by }, t)).toBe('박관리 · 2026-12-18 14:00 수정');
    expect(itemByline({ createdAt: at, updatedAt: '2026-12-18T05:00:00.000Z', updatedBy: by }, tEn)).toBe('Edited by 박관리 · 2026-12-18 14:00');
  });

  it('사람이 손대지 않았으면(맞추기가 만든 항목, 지워진 계정) 적지 않는다', () => {
    expect(itemByline({ createdAt: at, updatedAt: at, updatedBy: null }, t)).toBeNull();
    expect(itemByline({ createdAt: at, updatedAt: '2026-12-18T05:00:00.000Z', updatedBy: null }, t)).toBeNull();
  });
});

describe('수집 상태 — 수집 전·멈춤을 빈 목록과 가른다 (T-243, SRS LAW-34)', () => {
  it('성공 기록이 없으면 인증키가 있든 없든 "아직 수집 전"이다 — 서버는 그때 멈춤 경고(stale)를 내지 않는다', () => {
    expect(sourceNotice(notStarted('assembly_bill', false))).toBe('notStarted');
    expect(sourceNotice(notStarted('assembly_bill', true))).toBe('notStarted');
  });

  it('36시간 넘게 성공하지 못했으면 멈춤, 자료는 있는데 지금 수집할 수 없으면 따로 알린다, 정상이면 알리지 않는다', () => {
    expect(sourceNotice(source('moleg_law', { stale: true }))).toBe('stale');
    expect(sourceNotice(source('moleg_law', { stale: true, configured: false }))).toBe('stale');
    expect(sourceNotice(source('moleg_law', { configured: false }))).toBe('paused');
    expect(sourceNotice(source('moleg_law'))).toBeNull();
  });

  it('빈 목록의 까닭 — 볼 원천이 모두 수집 전이면 notCollected, 일부만 그렇거나 멈췄으면 partial, 정상이면 null', () => {
    const both = [notStarted('assembly_bill'), notStarted('moleg_law')];
    const billOnly = [source('assembly_bill'), notStarted('moleg_law')];
    expect(collectionGap(both, null)).toBe('notCollected');
    expect(collectionGap(billOnly, null)).toBe('partial');
    expect(collectionGap(billOnly, 'law')).toBe('notCollected');
    expect(collectionGap(billOnly, 'bill')).toBeNull();
    expect(collectionGap([source('assembly_bill', { stale: true }), source('moleg_law')], null)).toBe('partial');
    expect(collectionGap([source('assembly_bill'), source('moleg_law')], null)).toBeNull();
  });

  it('수집 상태를 받지 못했으면 판단하지 않는다 — 빈 목록을 수집 탓으로 돌리지 않는다', () => {
    expect(collectionGap(undefined, null)).toBeNull();
    expect(collectionGap([], 'bill')).toBeNull();
  });
});

describe('최근 7일 요약 칸 → 전체 동향의 preset (T-243)', () => {
  it('네 칸이 요약 숫자와 그 숫자의 preset 주소를 가진다 — 새 법률안·국회 통과·공포·30일 안 시행', () => {
    const cells = briefingCells(summaryOf());
    expect(cells.map((c) => c.preset)).toEqual([...DOCUMENT_PRESETS]);
    expect(cells.map((c) => c.value)).toEqual([12, 3, 5, 8]);
    expect(cells.map((c) => c.to)).toEqual([
      '/trends?tab=all&preset=newBills',
      '/trends?tab=all&preset=plenaryPassed',
      '/trends?tab=all&preset=promulgated',
      '/trends?tab=all&preset=upcoming',
    ]);
    expect(cells.map((c) => ko[c.labelKey])).toEqual(['새 법률안', '국회 통과', '공포', '30일 안 시행']);
    for (const c of cells) expect(ko[c.subKey], c.subKey).toBeTruthy();
    expect(presetLink('upcoming')).toBe('/trends?tab=all&preset=upcoming');
  });

  it('그 숫자를 내는 원천이 수집 전이면 0 이 아니라 값 없음(null)이다 — 0 은 "소식 없음"으로 읽힌다', () => {
    const lawNotStarted = summaryOf({ briefing: { days: 7, newBills: 4, plenaryPassed: 0, promulgated: 0, upcoming: 0 }, sources: [source('assembly_bill'), notStarted('moleg_law')] });
    expect(briefingCells(lawNotStarted).map((c) => c.value)).toEqual([4, 0, null, null]);
    const none = summaryOf({ sources: [notStarted('assembly_bill'), notStarted('moleg_law')] });
    expect(briefingCells(none).map((c) => c.value)).toEqual([null, null, null, null]);
    // 멈춘 원천의 숫자는 그대로 보인다(멈춤은 원천 줄이 알린다)
    const stale = summaryOf({ sources: [source('assembly_bill', { stale: true }), source('moleg_law')] });
    expect(briefingCells(stale).map((c) => c.value)).toEqual([12, 3, 5, 8]);
  });

  it('preset 이 보는 문서 종류 — 새 법률안·국회 통과는 법률안, 공포·30일 안 시행은 법령', () => {
    expect(DOCUMENT_PRESETS.map(presetDocType)).toEqual(['bill', 'bill', 'law', 'law']);
  });
});

describe('원문 주소·시각·건수 표기 (T-243)', () => {
  it('원문 주소는 https 일 때만 링크로 건다', () => {
    expect(safeExternalUrl('https://www.law.go.kr/LSW/lsInfoP.do?lsiSeq=1')).toBe('https://www.law.go.kr/LSW/lsInfoP.do?lsiSeq=1');
    for (const bad of ['http://www.law.go.kr/x', 'javascript:alert(1)', '//likms.assembly.go.kr/x', 'https://a b', '', null, undefined]) {
      expect(safeExternalUrl(bad), String(bad)).toBeNull();
    }
  });

  it('인증값(OC)이 실린 법제처 OPEN API 주소는 링크로 걸지 않는다 — 공개 주소가 아니다', () => {
    for (const leaked of [
      'https://www.law.go.kr/DRF/lawService.do?OC=sample&target=law&MST=270001',
      'https://www.law.go.kr/DRF/lawService.do?target=law&oc=sample',
    ]) {
      expect(safeExternalUrl(leaked), leaked).toBeNull();
    }
    // 이름에 oc 가 든 다른 쿼리는 막지 않는다
    for (const ok of ['https://www.law.go.kr/LSW/lsInfoP.do?doc=1&proc=2', 'https://likms.assembly.go.kr/bill/billDetail.do?billId=PRC_OC1']) {
      expect(safeExternalUrl(ok), ok).toBe(ok);
    }
  });

  it('시각은 다른 화면처럼 한국 시각으로 적고, 읽을 수 없는 값은 받은 그대로 보인다', () => {
    expect(timeLabel('2026-12-19T01:02:00.000Z')).toBe('2026-12-19 10:02');
    expect(timeLabel('2026-12-18T15:30:00.000Z')).toBe('2026-12-19 00:30');
    expect(timeLabel('not-a-date')).toBe('not-a-date');
  });

  it('건수는 세 자리마다 쉼표', () => {
    expect(formatCount(1234567)).toBe('1,234,567');
    expect(formatCount(0)).toBe('0');
  });
});

describe('웹에 옮겨 적은 값이 서버와 같다 (T-243) — 웹 이미지는 서버 소스를 가져다 쓸 수 없다', () => {
  it('원천·검토 상태·제안 검토·단계', () => {
    expect([...REGULATORY_SOURCES]).toEqual([...apiTypes.REGULATORY_SOURCES]);
    expect([...REVIEW_STATES]).toEqual([...apiTypes.REVIEW_STATES]);
    expect([...SUGGESTED_ACTIONS]).toEqual([...apiTypes.SUGGESTED_ACTIONS]);
    expect([...REGULATORY_STAGES]).toEqual([...apiTypes.BILL_STAGES, 'in_force']);
  });

  it('안내 문구에 적는 숫자 — 멈춤 36시간, 키워드 소급 90일, 키워드 30자', () => {
    expect(REGULATORY_STALE_HOURS).toBe(apiTypes.REGULATORY_STALE_HOURS);
    expect(KEYWORD_BACKFILL_DAYS).toBe(apiTypes.KEYWORD_BACKFILL_DAYS);
    expect(MAX_KEYWORD_LENGTH).toBe(apiTypes.MAX_KEYWORD_LENGTH);
  });

  it('원천이 내는 문서 종류', () => {
    for (const code of apiTypes.REGULATORY_SOURCES) expect(SOURCE_DOC_TYPE[code], code).toBe(apiTypes.REGULATORY_SOURCE_INFO[code].docType);
  });

  it('검토 상태·제안 검토마다 ko·en 이름이 있다', () => {
    for (const s of apiTypes.REVIEW_STATES) expect([ko[`regulatory.state.${s}`], en[`regulatory.state.${s}`]].every(Boolean), s).toBe(true);
    for (const a of apiTypes.SUGGESTED_ACTIONS) {
      expect([ko[`regulatory.action.${a}`], en[`regulatory.action.${a}`], ko[`regulatory.action.${a}Title`], en[`regulatory.action.${a}Title`]].every(Boolean), a).toBe(true);
    }
    expect(apiTypes.REVIEW_STATES.map((s) => ko[`regulatory.state.${s}`])).toEqual(['확인 전', '검토 중', '검토 완료', '해당 없음']);
    expect(apiTypes.SUGGESTED_ACTIONS.map((a) => ko[`regulatory.action.${a}`])).toEqual(['제정 검토', '개정 검토', '내용 확인']);
  });
});
