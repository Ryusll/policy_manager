import { describe, it, expect } from 'vitest';
import { billToDraft, pickBillRow } from '../apps/api/src/regulatory/regulatory-bill-rules';
import { baseDateOf, changedColumns, diffDocuments, fingerprintOf, withinNewWindow, type DocumentDraft, type StoredDocument } from '../apps/api/src/regulatory/regulatory-diff';
import { mapSearchItem } from '../apps/api/src/lawgokr/lawgokr.mapper';
import { lawRowsToDrafts } from '../apps/api/src/regulatory/regulatory-law-rules';

/**
 * 받은 문서와 저장된 문서 견주기 (T-241, SRS LAW-31) — 새 문서·바뀐 문서·변경 기록을 가른다.
 *
 * 막고 싶은 사고:
 * 1. 처음 수집할 때 들어오는 지난 법률안 2만여 건마다 변경 기록이 생겨 알림이 쏟아진다
 * 2. 같은 응답을 다시 받았는데 문서나 변경 기록이 또 생긴다
 * 3. 단계가 바뀌었는데 변경 기록이 없거나, 단계가 그대로인데 변경 기록이 생긴다
 */
const today = new Date('2026-12-19T00:00:00Z');

const bill = (id: string, over: Record<string, unknown> = {}): DocumentDraft =>
  billToDraft(pickBillRow({ BILL_ID: id, BILL_NO: '2299001', BILL_KND: '법률안', BILL_NM: '근로기준법 일부개정법률안', PPSR_KND: '의원', PPSL_DT: '2026-12-01', ...over }))!;
const law = (mst: string, over: Record<string, string> = {}): DocumentDraft =>
  lawRowsToDrafts([mapSearchItem({ 법령일련번호: mst, 법령ID: '001872', 법령명한글: '근로기준법', 법령구분명: '법률', 공포일자: '20261201', 시행일자: '20261210', ...over })], []).drafts[0];

/** 저장된 모습 — 받은 문서를 그대로 저장했다고 본다 */
const storedFrom = (drafts: DocumentDraft[]): Map<string, StoredDocument> =>
  new Map(drafts.map((d, i) => [d.externalId, { id: `doc-${i + 1}`, externalId: d.externalId, fingerprint: fingerprintOf(d), stage: d.stage }]));

describe('새 문서의 변경 기록 창 withinNewWindow (T-241)', () => {
  it('제안일·공포일이 오늘에서 30일 안이면 만든다 — 30일 전 그날까지', () => {
    expect(withinNewWindow('2026-12-19', today)).toBe(true);
    expect(withinNewWindow('2026-11-19', today)).toBe(true); // 꼭 30일 전
    expect(withinNewWindow('2026-11-18', today)).toBe(false); // 31일 전
    expect(withinNewWindow('2024-06-01', today)).toBe(false);
  });

  it('날짜를 모르면 만들지 않는다', () => {
    expect(withinNewWindow(null, today)).toBe(false);
  });

  it('기준 날짜 — 법률안은 제안일, 법령은 공포일', () => {
    expect(baseDateOf(bill('PRC_A', { PPSL_DT: '2026-12-05' }))).toBe('2026-12-05');
    expect(baseDateOf(law('270001'))).toBe('2026-12-01');
  });
});

describe('문서 견주기 diffDocuments (T-241)', () => {
  it('처음 수집 — 모두 새 문서로 넣되, 변경 기록은 30일 안에 제안·공포된 문서만', () => {
    const drafts = [
      bill('PRC_OLD', { PPSL_DT: '2024-07-01' }),
      bill('PRC_EDGE_OUT', { PPSL_DT: '2026-11-18' }),
      bill('PRC_EDGE_IN', { PPSL_DT: '2026-11-19' }),
      bill('PRC_NEW', { PPSL_DT: '2026-12-18' }),
      bill('PRC_NODATE', { PPSL_DT: '' }),
      law('270001'),
      law('260555', { 공포일자: '20260601', 시행일자: '20270115' }),
    ];
    const diff = diffDocuments(new Map(), drafts, today);
    expect(diff.updates).toEqual([]);
    expect(diff.seenIds).toEqual([]);
    expect(diff.creates.map((c) => [c.draft.externalId, c.event])).toEqual([
      ['PRC_OLD', false],
      ['PRC_EDGE_OUT', false],
      ['PRC_EDGE_IN', true],
      ['PRC_NEW', true],
      ['PRC_NODATE', false],
      ['270001', true],
      ['260555', false],
    ]);
    expect(diff.creates[0].fingerprint).toBe(fingerprintOf(drafts[0]));
  });

  it('같은 응답을 다시 받으면 아무것도 만들지도 고치지도 않는다 — 본 문서로만 센다', () => {
    const drafts = [bill('PRC_A'), bill('PRC_B', { JRCMIT_CMMT_DT: '2026-12-02' }), law('270001')];
    const diff = diffDocuments(storedFrom(drafts), drafts, today);
    expect(diff.creates).toEqual([]);
    expect(diff.updates).toEqual([]);
    expect(diff.seenIds).toEqual(['doc-1', 'doc-2', 'doc-3']);
  });

  it('단계가 바뀐 문서만 앞 단계를 싣는다 — 다른 문서는 건드리지 않는다', () => {
    const before = [bill('PRC_A'), bill('PRC_B'), bill('PRC_C')];
    const after = [bill('PRC_A'), bill('PRC_B', { JRCMIT_CMMT_DT: '2026-12-02' }), bill('PRC_C')];
    const diff = diffDocuments(storedFrom(before), after, today);
    expect(diff.creates).toEqual([]);
    expect(diff.updates).toHaveLength(1);
    expect(diff.updates[0]).toMatchObject({ id: 'doc-2', fromStage: 'proposed', fingerprint: fingerprintOf(after[1]) });
    expect(diff.updates[0].draft.stage).toBe('committee');
    expect(diff.seenIds).toEqual(['doc-1', 'doc-2', 'doc-3']);
  });

  it('단계는 그대로이고 다른 칸만 바뀌면 고치되 앞 단계는 비운다(변경 기록을 만들지 않는다)', () => {
    const before = [bill('PRC_A', { JRCMIT_CMMT_DT: '2026-12-02' })];
    const after = [bill('PRC_A', { JRCMIT_CMMT_DT: '2026-12-02', JRCMIT_PRSNT_DT: '2026-12-09', JRCMIT_NM: '법제사법위원회' })];
    const diff = diffDocuments(storedFrom(before), after, today);
    expect(diff.updates).toHaveLength(1);
    expect(diff.updates[0].fromStage).toBeNull();
  });

  it('저장된 문서를 덮지 않는 표시(keepStored)가 있으면 값이 달라도 고치지 않는다 — 처음 보는 문서면 넣는다', () => {
    const first = law('260555', { 공포일자: '20260601', 시행일자: '20270115' });
    const later: DocumentDraft = { ...law('260555', { 공포일자: '20260601', 시행일자: '20270701' }), keepStored: true };
    const diff = diffDocuments(storedFrom([first]), [later], today);
    expect(diff.updates).toEqual([]);
    expect(diff.seenIds).toEqual(['doc-1']);
    expect(diffDocuments(new Map(), [later], today).creates).toHaveLength(1);
  });

  it('같은 식별자가 두 번 오면 앞의 것만 본다', () => {
    const diff = diffDocuments(new Map(), [bill('PRC_A'), bill('PRC_A', { JRCMIT_CMMT_DT: '2026-12-02' })], today);
    expect(diff.creates).toHaveLength(1);
    expect(diff.creates[0].draft.stage).toBe('proposed');
  });
});

describe('지문과 앞뒤 값 (T-241)', () => {
  it('같은 값이면 같은 지문, 저장하는 칸이나 payload 가 하나라도 다르면 다른 지문', () => {
    const base = bill('PRC_A', { JRCMIT_CMMT_DT: '2026-12-02' });
    expect(fingerprintOf(bill('PRC_A', { JRCMIT_CMMT_DT: '2026-12-02' }))).toBe(fingerprintOf(base));
    expect(fingerprintOf(base)).toMatch(/^[0-9a-f]{40}$/);
    expect(fingerprintOf({ ...base, stage: 'judiciary' })).not.toBe(fingerprintOf(base));
    expect(fingerprintOf({ ...base, result: '원안가결' })).not.toBe(fingerprintOf(base));
    expect(fingerprintOf({ ...base, title: '근로기준법 일부개정법률안(대안)' })).not.toBe(fingerprintOf(base));
    expect(fingerprintOf({ ...base, payload: { JRCMIT_CMMT_DT: '2026-12-03' } })).not.toBe(fingerprintOf(base));
    // 저장하지 않는 표시는 지문에 들지 않는다
    expect(fingerprintOf({ ...base, keepStored: true })).toBe(fingerprintOf(base));
  });

  it('변경 기록의 앞뒤 값 — 바뀐 칸만, 저장된 날짜(Date)와 받은 날짜(문자열)를 같은 꼴로 견준다', () => {
    const stored = {
      docType: 'bill',
      title: '근로기준법 일부개정법률안',
      lawName: '근로기준법',
      lawNameKey: '근로기준법',
      externalLawId: null,
      revisionType: '일부개정',
      stage: 'proposed',
      stageDate: new Date('2026-12-01T00:00:00Z'),
      result: null,
      billNo: '2299001',
      proposerKind: '의원',
      proposer: null,
      committee: null,
      ministry: null,
      lawType: null,
      promulgationNo: null,
      proposedDate: new Date('2026-12-01T00:00:00Z'),
      plenaryDate: null,
      promulgatedDate: null,
      effectiveDate: null,
    };
    const after = bill('PRC_A', { JRCMIT_NM: '기후에너지환경노동위원회', JRCMIT_CMMT_DT: '2026-12-02', JRCMIT_PROC_DT: '2026-12-09', JRCMIT_PROC_RSLT: '원안가결' });
    expect(changedColumns(stored, after)).toEqual({
      stage: ['proposed', 'committee_passed'],
      stageDate: ['2026-12-01', '2026-12-09'],
      result: [null, '원안가결'],
      committee: [null, '기후에너지환경노동위원회'],
    });
    expect(changedColumns(stored, bill('PRC_A'))).toEqual({});
  });
});
