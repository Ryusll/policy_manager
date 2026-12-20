import { describe, it, expect } from 'vitest';
import { billToDraft, pickBillRow, unreadableDateCells } from '../apps/api/src/regulatory/regulatory-bill-rules';
import type { DocumentDiff, DocumentDraft } from '../apps/api/src/regulatory/regulatory-diff';
import { SUSPECT_MIN, SUSPECT_RATIO, regressedCount, stageRegressed, suspectDiff, suspectList, undatedCount } from '../apps/api/src/regulatory/regulatory-plausibility';
import { BILL_STAGES } from '../apps/api/src/regulatory/regulatory.types';

/**
 * 받은 목록을 저장해도 되는가 (T-241, SRS LAW-31·32) — 순수 함수. 수집 한 번으로 본 것은 `regulatoryIngestSuspectList.test.ts`.
 *
 * 막고 싶은 사고:
 * 1. 날짜 칸을 읽지 못해 비운 것을 아무도 세지 않아, 형식이 바뀐 날을 알아채지 못한다
 * 2. 문턱이 비율뿐이라 문서가 몇 건뿐일 때 정정 한 건으로 수집이 멈추거나, 건수뿐이라 2만 건 가운데 몇 건으로 멈춘다
 * 3. 폐기로 가는 정상 변화(임기 만료)를 되돌아간 것으로 센다
 */
describe('날짜로 읽지 못한 칸 세기 unreadableDateCells (T-241)', () => {
  const row = (over: Record<string, unknown> = {}) => ({ BILL_ID: 'PRC_X', BILL_NM: '근로기준법 일부개정법률안', PPSL_DT: '2026-11-25', ...over });

  it('값이 있는데 YYYY-MM-DD 날짜가 아닌 날짜 칸을 센다 — 다른 형식, 없는 날짜, 숫자, 글자가 아닌 값', () => {
    expect(unreadableDateCells(row())).toBe(0);
    expect(unreadableDateCells(row({ PPSL_DT: '20261125' }))).toBe(1);
    expect(unreadableDateCells(row({ PPSL_DT: '2026.11.25', JRCMIT_CMMT_DT: '2026-11-26 00:00:00', PROM_DT: '2026-13-45' }))).toBe(3);
    expect(unreadableDateCells(row({ RGS_RSLN_DT: 20261210 }))).toBe(1);
    expect(unreadableDateCells(row({ RGS_RSLN_DT: { value: '2026-12-10' } }))).toBe(1);
    // pickBillRow 는 같은 칸을 말없이 비운다 — 그래서 따로 센다
    expect(pickBillRow(row({ PPSL_DT: '20261125' })).PPSL_DT).toBeNull();
  });

  it('빈 값·공백뿐인 값·없는 칸은 세지 않는다. 날짜가 아닌 칸과 우리가 읽지 않는 칸도', () => {
    expect(unreadableDateCells(row({ PPSL_DT: null, JRCMIT_CMMT_DT: '', LAW_CMMT_DT: '   ', PROM_DT: undefined }))).toBe(0);
    expect(unreadableDateCells(row({ BILL_NM: '20261125', RGS_CONF_RSLT: 'x', CONF_DT: '20261210        ' }))).toBe(0);
    expect(unreadableDateCells(row({ PPSL_DT: ' 2026-11-25 ' }))).toBe(0); // 앞뒤 공백은 떼고 읽는다
    expect(unreadableDateCells(null)).toBe(0);
    expect(unreadableDateCells('x')).toBe(0);
  });
});

describe('단계가 되돌아갔는가 stageRegressed (T-241)', () => {
  it('접수에서 공포까지는 앞으로만 간다 — 앞 단계로 읽히면 되돌아간 것', () => {
    const forward = BILL_STAGES.filter((s) => s !== 'discarded');
    for (let from = 0; from < forward.length; from += 1) {
      for (let to = 0; to < forward.length; to += 1) {
        expect(stageRegressed(forward[from], forward[to]), `${forward[from]} → ${forward[to]}`).toBe(to < from);
      }
    }
  });

  it('폐기로 가는 것은 어느 단계에서든 정상이고, 폐기된 법률안이 되살아나는 것은 되돌아간 것', () => {
    for (const stage of BILL_STAGES) {
      expect(stageRegressed(stage, 'discarded'), stage).toBe(false);
      expect(stageRegressed('discarded', stage), stage).toBe(stage !== 'discarded');
    }
  });

  it('모르는 단계 값은 판단하지 않는다', () => {
    expect(stageRegressed('promulgated', 'in_force')).toBe(false);
    expect(stageRegressed('unknown', 'proposed')).toBe(false);
  });
});

describe('목록 점검의 문턱 suspectList · suspectDiff (T-241)', () => {
  const bill = (n: number, over: Record<string, unknown> = {}): DocumentDraft =>
    billToDraft(pickBillRow({ BILL_ID: `PRC_${n}`, BILL_NO: String(2299000 + n), BILL_KND: '법률안', BILL_NM: '근로기준법 일부개정법률안', PPSL_DT: '2026-12-01', ...over }))!;
  const bills = (count: number, undated = 0) => Array.from({ length: count }, (_, i) => bill(i + 1, i < undated ? { PPSL_DT: '' } : {}));
  /** 저장된 `seen` 건 가운데 `regressed` 건이 소관위 심사에서 접수로, `forward` 건이 접수에서 소관위 심사로 */
  const diffOf = (seen: number, regressed: number, forward = 0): DocumentDiff => ({
    creates: [],
    updates: [
      ...Array.from({ length: regressed }, (_, i) => ({ id: `doc-${i}`, draft: bill(i), fingerprint: 'f', fromStage: 'committee' })),
      ...Array.from({ length: forward }, (_, i) => ({ id: `doc-f${i}`, draft: bill(1000 + i, { JRCMIT_CMMT_DT: '2026-12-02' }), fingerprint: 'f', fromStage: 'proposed' })),
      // 단계는 그대로이고 다른 칸만 바뀐 문서는 세지 않는다
      { id: 'doc-same', draft: bill(9999), fingerprint: 'f', fromStage: null },
    ],
    seenIds: Array.from({ length: seen }, (_, i) => `doc-${i}`),
  });

  it('문턱은 5% 이고 5건부터 본다', () => {
    expect([SUSPECT_RATIO, SUSPECT_MIN]).toEqual([0.05, 5]);
  });

  it('날짜로 읽지 못한 칸이 받은 행의 5% 를 넘으면 사유를 낸다 — 5건 아래는 보지 않는다', () => {
    expect(suspectList('열린국회정보', bills(100), 100, 5)).toBeNull(); // 꼭 5% 는 넘지 않은 것
    expect(suspectList('열린국회정보', bills(100), 100, 6)).toBe('열린국회정보 응답의 날짜를 읽지 못했습니다(읽지 못한 날짜 칸 6개 / 받은 100행). 응답 형식이 바뀌었는지 확인하세요.');
    expect(suspectList('열린국회정보', bills(10), 10, 4)).toBeNull(); // 40% 여도 4건이면 정정으로 본다
    expect(suspectList('열린국회정보', bills(10), 10, 5)).toContain('읽지 못한 날짜 칸 5개 / 받은 10행');
    expect(suspectList('열린국회정보', bills(23550), 23550, 1177)).toBeNull();
    expect(suspectList('열린국회정보', bills(23550), 23550, 1178)).not.toBeNull();
  });

  it('기준 날짜(법률안은 제안일)가 빈 문서가 5% 를 넘으면 사유를 낸다', () => {
    expect(undatedCount(bills(40, 3))).toBe(3);
    expect(suspectList('열린국회정보', bills(100, 5), 100, 0)).toBeNull();
    expect(suspectList('열린국회정보', bills(100, 6), 100, 0)).toBe('열린국회정보 응답에 제안일이 없는 문서가 너무 많습니다(6건 / 100건). 응답 형식이 바뀌었는지 확인하세요.');
    expect(suspectList('열린국회정보', bills(10, 4), 10, 0)).toBeNull();
    expect(suspectList('열린국회정보', bills(10, 5), 10, 0)).not.toBeNull();
    expect(suspectList('열린국회정보', [], 0, 0)).toBeNull();
  });

  it('저장된 단계보다 뒤로 간 문서가 다시 본 문서의 5% 를 넘으면 사유를 낸다 — 앞으로 간 문서는 세지 않는다', () => {
    expect(regressedCount(diffOf(100, 6, 30))).toBe(6);
    expect(suspectDiff('열린국회정보', diffOf(100, 5, 90))).toBeNull();
    expect(suspectDiff('열린국회정보', diffOf(100, 6))).toBe('열린국회정보 응답대로면 저장된 문서 6건의 단계가 되돌아갑니다(다시 본 100건 가운데). 저장하지 않았습니다 — 응답 형식이 바뀌었는지 확인하세요.');
    expect(suspectDiff('열린국회정보', diffOf(10, 4))).toBeNull();
    expect(suspectDiff('열린국회정보', diffOf(10, 5))).not.toBeNull();
    expect(suspectDiff('열린국회정보', diffOf(23550, 1177, 500))).toBeNull();
    expect(suspectDiff('열린국회정보', diffOf(23550, 1178))).not.toBeNull();
  });
});
