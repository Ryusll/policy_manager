import { describe, it, expect } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { IngestSourceError, UNEXPECTED_INGEST_ERROR } from '../apps/api/src/regulatory/regulatory-ingest.errors';
import { billRow, daysAgo, setup, type Row } from './regulatoryIngestHarness';

/**
 * 수집 한 번의 조립 `RegulatoryIngestService.run` (T-241, SRS LAW-31) — DB 대신 메모리 가짜를 쓴다(실제 DB 는 통합 시험).
 * 가짜는 `regulatoryIngestHarness.ts` 에 있다(실행을 닫는 방어선·목록 점검 시험이 함께 쓴다).
 *
 * 막고 싶은 사고:
 * 1. 원천 하나가 실패하면 다른 원천도 받지 않는다
 * 2. 모르는 오류의 원문(주소·인증값이 섞일 수 있다)이 실행 기록의 사유로 화면에 나간다
 * 3. 회사별 맞추기가 실패했다고 수집 기록까지 잃는다
 * 4. 겹친 실행이 같은 문서를 두 번 넣는다
 */
describe('RegulatoryIngestService.run (T-241)', () => {
  it('원천마다 실행 한 행 — 받은 행·새 문서·변경 기록 수를 적고 끝에 회사별 맞추기를 부른다', async () => {
    const { service, db, match } = setup();
    const result = await service.run({ trigger: 'manual', triggeredBy: 'user-1' });
    expect(result.runs.map((r) => [r.source, r.trigger, r.status, r.fetchedCount, r.newCount, r.changedCount, r.eventCount, r.error])).toEqual([
      ['assembly_bill', 'manual', 'succeeded', 2, 2, 0, 1, null], // 400일 전에 제안된 법률안은 넣되 변경 기록은 만들지 않는다
      ['moleg_law', 'manual', 'succeeded', 1, 1, 0, 1, null],
    ]);
    expect(result.match).toEqual({ events: 2, tenants: 1, items: 1, notified: 1, failed: 0 });
    expect(match.processPendingEvents).toHaveBeenCalledTimes(1);
    expect(db.runs.every((r) => r.triggeredBy === 'user-1' && r.finishedAt instanceof Date)).toBe(true);
    expect(db.docs.map((d) => [d.source, d.externalId, d.stage])).toEqual([
      ['assembly_bill', 'PRC_NEW', 'proposed'],
      ['assembly_bill', 'PRC_OLD', 'proposed'],
      ['moleg_law', '270001', 'promulgated'],
    ]);
    const newBill = db.docs.find((d) => d.externalId === 'PRC_NEW')!;
    expect(db.events.map((e) => [e.kind, e.toStage, e.runId])).toEqual([
      ['new', 'proposed', 'run-1'],
      ['new', 'promulgated', 'run-2'],
    ]);
    expect(db.events[0].documentId).toBe(newBill.id);
    expect(newBill.proposedDate).toBeInstanceOf(Date);
  });

  it('같은 자료를 다시 받으면 아무것도 늘지 않고, 단계가 바뀐 문서만 변경 기록(stage)이 생긴다', async () => {
    const { service, db, state } = setup();
    await service.run({ trigger: 'schedule' });
    const again = await service.run({ trigger: 'schedule' });
    expect(again.runs.map((r) => [r.status, r.newCount, r.changedCount, r.eventCount])).toEqual([
      ['succeeded', 0, 0, 0],
      ['succeeded', 0, 0, 0],
    ]);
    expect(db.docs).toHaveLength(3);
    expect(db.events).toHaveLength(2);

    state.bills = [billRow('PRC_NEW', { JRCMIT_CMMT_DT: daysAgo(1) }), billRow('PRC_OLD', { PPSL_DT: daysAgo(400) })];
    const changed = await service.run({ trigger: 'schedule' });
    expect(changed.runs[0]).toMatchObject({ newCount: 0, changedCount: 1, eventCount: 1 });
    expect(db.events[2]).toMatchObject({ kind: 'stage', fromStage: 'proposed', toStage: 'committee', changes: { stage: ['proposed', 'committee'], stageDate: [daysAgo(3), daysAgo(1)] } });
    const doc = db.docs.find((d) => d.externalId === 'PRC_NEW')!;
    expect(doc.stage).toBe('committee');
    expect(doc.lastChangedAt).toBeInstanceOf(Date);
    expect(db.docs.find((d) => d.externalId === 'PRC_OLD')!.lastChangedAt).toBeUndefined();
  });

  it('재의요구 행은 문서로 넣지 않고 원안에 합친다 — 재의에서 부결되면 원안이 정부 이송에서 폐기로 바뀌고 변경 기록이 남는다', async () => {
    const passed = { PPSL_DT: daysAgo(90), RGS_RSLN_DT: daysAgo(40), RGS_CONF_RSLT: '원안가결', GVRN_TRSF_DT: daysAgo(32) };
    const veto = (over: Row = {}) => billRow('GOV_NEW', { PPSR_KND: '정부', PPSR_NM: '대통령', JRCMIT_NM: '본회의', PPSL_DT: daysAgo(20), ...over });
    const { service, db, state } = setup({ bills: [billRow('PRC_NEW', passed), veto()] });
    const first = await service.run({ trigger: 'schedule', sources: ['assembly_bill'] });
    // 받은 행은 둘, 문서는 원안 하나 — 재의요구 행의 제안일(20일 전)로 새 문서 변경 기록이 생기지도 않는다
    expect(first.runs[0]).toMatchObject({ status: 'succeeded', fetchedCount: 2, newCount: 1, eventCount: 0 });
    expect(db.docs.map((d) => [d.externalId, d.stage])).toEqual([['PRC_NEW', 'transferred']]);
    expect(db.runs[0].detail).toMatchObject({ total: 2, returned: 1, skipped: 0 });

    state.bills = [billRow('PRC_NEW', passed), veto({ RGS_RSLN_DT: daysAgo(1), RGS_CONF_RSLT: '부결' })];
    const voted = await service.run({ trigger: 'schedule', sources: ['assembly_bill'] });
    expect(voted.runs[0]).toMatchObject({ status: 'succeeded', fetchedCount: 2, newCount: 0, changedCount: 1, eventCount: 1 });
    expect(db.docs.map((d) => [d.externalId, d.stage, d.result])).toEqual([['PRC_NEW', 'discarded', '부결']]);
    expect(db.events).toHaveLength(1);
    expect(db.events[0]).toMatchObject({ kind: 'stage', fromStage: 'transferred', toStage: 'discarded', changes: { stage: ['transferred', 'discarded'], result: ['원안가결', '부결'] } });
  });

  it('원천 하나가 실패해도 다른 원천은 받는다 — 모르는 오류의 원문은 사유에 싣지 않는다', async () => {
    const secret = 'https://open.assembly.go.kr/portal/openapi/ALLBILLV2?KEY=very-secret';
    const { service, db } = setup({ bills: new Error(`connect ECONNREFUSED ${secret}`) });
    const result = await service.run({ trigger: 'schedule' });
    expect(result.runs.map((r) => [r.source, r.status, r.error])).toEqual([
      ['assembly_bill', 'failed', UNEXPECTED_INGEST_ERROR],
      ['moleg_law', 'succeeded', null],
    ]);
    expect(JSON.stringify(db.runs)).not.toContain('very-secret');
    expect(db.docs.map((d) => d.source)).toEqual(['moleg_law']);
  });

  it('인증값이 없는 원천은 설정 필요로 닫고 다음 원천으로 간다 — 아는 사유는 그대로 적는다', async () => {
    const { service, db } = setup({ bills: new IngestSourceError('not_configured', '인증키가 없어 수집하지 않았습니다.') });
    const result = await service.run({ trigger: 'schedule' });
    expect(result.runs.map((r) => [r.source, r.status, r.error])).toEqual([
      ['assembly_bill', 'not_configured', '인증키가 없어 수집하지 않았습니다.'],
      ['moleg_law', 'succeeded', null],
    ]);
    expect(db.runs[0].finishedAt).toBeInstanceOf(Date);
  });

  it('받지 못한 원천은 아무것도 쓰지 않는다 — 실패 사유와 받다 만 자리만 남긴다', async () => {
    const { service, db } = setup({ laws: new IngestSourceError('failed', '법제처 목록을 받지 못했습니다(3번 시도).') });
    const result = await service.run({ trigger: 'schedule', sources: ['moleg_law'] });
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0]).toMatchObject({ source: 'moleg_law', status: 'failed', error: '법제처 목록을 받지 못했습니다(3번 시도).', fetchedCount: 0, newCount: 0 });
    expect(db.docs).toEqual([]);
    expect(db.events).toEqual([]);
  });

  it('source 를 주면 그 원천만 받는다', async () => {
    const { service, assembly, lawGoKr } = setup();
    const result = await service.run({ trigger: 'manual', sources: ['moleg_law'] });
    expect(result.runs.map((r) => r.source)).toEqual(['moleg_law']);
    expect(assembly.listBills).not.toHaveBeenCalled();
    expect(lawGoKr.listRecentLaws).toHaveBeenCalledTimes(2);
  });

  it('회사별 맞추기가 실패해도 수집 기록은 그대로 두고 match 를 비워 돌려준다', async () => {
    const { service, db } = setup({ match: () => Promise.reject(new Error('match boom')) });
    const result = await service.run({ trigger: 'schedule' });
    expect(result.match).toBeNull();
    expect(result.runs.map((r) => r.status)).toEqual(['succeeded', 'succeeded']);
    expect(db.events).toHaveLength(2);
  });

  it('진행 중인 실행이 있으면 409 — 아무것도 만들지도 받지도 않는다. 30분 넘게 진행 중이면 중단으로 닫고 새로 돈다', async () => {
    const { service, db, assembly } = setup();
    db.runs.push({ id: 'run-busy', source: 'moleg_law', trigger: 'schedule', status: 'running', startedAt: new Date(Date.now() - 5 * 60_000) });
    await expect(service.run({ trigger: 'manual' })).rejects.toBeInstanceOf(ConflictException);
    expect(db.runs).toHaveLength(1);
    expect(assembly.listBills).not.toHaveBeenCalled();
    // 진행 중인 원천을 빼고 청하면 돈다
    expect((await service.run({ trigger: 'manual', sources: ['assembly_bill'] })).runs[0].status).toBe('succeeded');

    db.runs[0].startedAt = new Date(Date.now() - 31 * 60_000);
    const result = await service.run({ trigger: 'manual' });
    expect(result.runs.map((r) => r.status)).toEqual(['succeeded', 'succeeded']);
    expect(db.runs[0]).toMatchObject({ id: 'run-busy', status: 'failed', error: expect.stringContaining('중단됨') });
  });
});
