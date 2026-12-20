import { describe, it, expect } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { pickBillRow } from '../apps/api/src/regulatory/regulatory-bill-rules';
import { collectAssemblyBills } from '../apps/api/src/regulatory/regulatory-collect';
import { IngestSourceError, UNEXPECTED_INGEST_ERROR } from '../apps/api/src/regulatory/regulatory-ingest.errors';
import { daysAgo, setup, type Row } from './regulatoryIngestHarness';

/**
 * 수집 실행의 방어선 (T-241, SRS LAW-31) — 검토에서 "구현 줄을 되돌려도 통과한다"고 나온 줄들과, 반복이 예외로 끊겼을 때의 뒷정리.
 *
 * 막고 싶은 사고:
 * 1. 칸 이름이 바뀌어 법률안을 하나도 읽지 못했는데 '바뀐 것 없음'으로 끝난다
 * 2. 원천에서 다시 확인한 문서의 '마지막으로 본 때'가 처음 본 때에 머문다
 * 3. 중단으로 닫힌 실행을 뒤늦은 실패가 덮거나, 닫힌 실행이 뒤늦게 원천을 부른다
 * 4. DB 오류로 반복이 끊기면 실행 기록이 '진행 중'으로 남아 그 원천의 수집을 30분 동안 막는다
 */
const closedByOther = { status: 'failed', error: '중단됨 — 시험', finishedAt: new Date(0) };

describe('받은 행을 읽지 못했을 때 (T-241)', () => {
  // 의안명 칸의 이름이 바뀌었다(BILL_NM → BILL_NAME) — 의안ID 는 그대로라 응답의 겉모양으로는 알 수 없다
  const renamed = [1, 2, 3].map((n) => pickBillRow({ BILL_ID: `PRC_RENAMED_${n}`, BILL_NO: String(2299000 + n), BILL_KND: '법률안', BILL_NAME: '근로기준법 일부개정법률안', PPSL_DT: daysAgo(3) }));
  const reason = '열린국회정보 응답에서 법률안을 읽지 못했습니다. 응답 형식이 바뀌었는지 확인하세요.';

  it('받은 행이 있는데 법률안을 하나도 읽지 못하면 실패다 — 사유와 읽지 못한 행 수를 남긴다', async () => {
    const { service, db } = setup({ bills: renamed });
    const result = await service.run({ trigger: 'schedule', sources: ['assembly_bill'] });
    expect(result.runs[0]).toMatchObject({ status: 'failed', error: reason, fetchedCount: 0, newCount: 0, eventCount: 0 });
    expect(db.runs[0].detail).toMatchObject({ total: 3, skipped: 3 });
    expect(db.docs).toEqual([]);
  });

  it('collectAssemblyBills 가 실행 기록의 상태와 사유를 정한다', async () => {
    const list = { rows: renamed, total: 3, age: '22', pages: 1, cachedPages: 0, retries: 0, restarts: 0, unreadableDates: 0 };
    const error = await collectAssemblyBills({ listBills: () => Promise.resolve(list) }).then(
      () => null,
      (e) => e,
    );
    expect(error).toBeInstanceOf(IngestSourceError);
    expect(error).toMatchObject({ status: 'failed', message: reason, detail: { age: '22', total: 3, pages: 1, returned: 0, skipped: 3 } });
  });
});

describe('마지막으로 본 때 lastSeenAt (T-241)', () => {
  it('값이 같은 문서도 다시 수집하면 마지막으로 본 때를 찍는다 — 바뀐 때는 그대로 비어 있다', async () => {
    const { service, db } = setup();
    await service.run({ trigger: 'schedule' });
    // 가짜 DB 는 기본값(now)을 채우지 않는다 — 처음 넣을 때는 비어 있다
    expect(db.docs.map((d) => d.lastSeenAt)).toEqual([undefined, undefined, undefined]);
    const before = Date.now();
    const again = await service.run({ trigger: 'schedule' });
    expect(again.runs.map((r) => [r.newCount, r.changedCount])).toEqual([[0, 0], [0, 0]]);
    expect(db.docs.map((d) => d.lastSeenAt instanceof Date && d.lastSeenAt.getTime() >= before)).toEqual([true, true, true]);
    expect(db.docs.map((d) => d.lastChangedAt)).toEqual([undefined, undefined, undefined]);
  });
});

describe('중단으로 닫힌 실행 (T-241)', () => {
  it('받다가 실패했는데 그 사이 중단으로 닫힌 실행은 닫힌 사유를 덮지 않는다', async () => {
    const { service, db, assembly } = setup();
    assembly.listBills.mockImplementation(() => {
      // 받는 사이 다른 실행이 이 실행을 중단으로 닫았다(30분 넘게 걸리면 일어난다)
      Object.assign(db.runs[0], closedByOther);
      return Promise.reject(new IngestSourceError('failed', '열린국회정보에 연결하지 못했습니다(3번 시도).', { retries: 2 }));
    });
    const result = await service.run({ trigger: 'schedule', sources: ['assembly_bill'] });
    expect(result.runs[0]).toMatchObject({ status: 'failed', error: '중단됨 — 시험', finishedAt: new Date(0).toISOString() });
    expect(db.runs[0].detail).toBeNull();

    // 인증키가 없는 원천도 같다 — '설정 필요'로 덮지 않는다
    assembly.listBills.mockImplementation(() => {
      Object.assign(db.runs[1], closedByOther);
      return Promise.reject(new IngestSourceError('not_configured', '인증키가 없어 수집하지 않았습니다.'));
    });
    const second = await service.run({ trigger: 'schedule', sources: ['assembly_bill'] });
    expect(second.runs[0]).toMatchObject({ status: 'failed', error: '중단됨 — 시험' });
  });

  it('앞 원천을 받는 사이 중단으로 닫힌 뒤 원천은 받지 않는다 — 원천을 부르지도, 닫힌 사유를 고치지도 않는다', async () => {
    const { service, db, assembly, lawGoKr } = setup();
    const listBills = assembly.listBills.getMockImplementation()!;
    assembly.listBills.mockImplementation(() => {
      Object.assign(db.runs[1], closedByOther); // 뒤 원천(법제처)의 실행이 기다리는 사이 닫혔다
      return listBills();
    });
    const result = await service.run({ trigger: 'schedule' });
    expect(result.runs.map((r) => [r.source, r.status, r.error])).toEqual([
      ['assembly_bill', 'succeeded', null],
      ['moleg_law', 'failed', '중단됨 — 시험'],
    ]);
    expect(lawGoKr.listRecentLaws).not.toHaveBeenCalled();
    expect(db.runs[1].startedAt.getTime()).toBeLessThanOrEqual(db.runs[0].finishedAt.getTime()); // 시작한 때도 고치지 않았다
    expect(db.docs.map((d) => d.source)).toEqual(['assembly_bill', 'assembly_bill']);
  });
});

describe('반복이 예외로 끊겼을 때 (T-241)', () => {
  /** 실행 기록 고치기가 `when` 에 맞는 첫 호출에서 DB 오류로 실패한다 */
  function failOnce(db: ReturnType<typeof setup>['db'], when: (args: Row) => boolean) {
    const updateMany = db.prisma.regulatoryIngestionRun.updateMany;
    let failed = false;
    db.prisma.regulatoryIngestionRun.updateMany = (args: Row) => {
      if (!failed && when(args)) {
        failed = true;
        return Promise.reject(new Error('db connection lost'));
      }
      return updateMany(args);
    };
  }
  const closed = (db: ReturnType<typeof setup>['db']) => db.runs.map((r) => [r.source, r.status, r.error, r.finishedAt instanceof Date]);

  it('시작을 적다가 DB 오류가 나도 실행 기록을 진행 중으로 남기지 않는다 — 뒤 원천의 실행까지 닫고 오류는 그대로 올린다', async () => {
    const { service, db, assembly, match } = setup();
    failOnce(db, (args) => args.data.startedAt !== undefined);
    await expect(service.run({ trigger: 'schedule' })).rejects.toThrow('db connection lost');
    expect(closed(db)).toEqual([
      ['assembly_bill', 'failed', UNEXPECTED_INGEST_ERROR, true],
      ['moleg_law', 'failed', UNEXPECTED_INGEST_ERROR, true],
    ]);
    expect(assembly.listBills).not.toHaveBeenCalled();
    expect(match.processPendingEvents).not.toHaveBeenCalled();

    // 남은 '진행 중'이 없으니 다음 수집이 409 로 막히지 않는다
    const next = await service.run({ trigger: 'schedule' }).catch((e) => e);
    expect(next).not.toBeInstanceOf(ConflictException);
    expect(next.runs.map((r: Row) => r.status)).toEqual(['succeeded', 'succeeded']);
  });

  it('받지 못한 실행을 닫다가 DB 오류가 나도 같다 — 앞에서 끝난 실행은 건드리지 않는다', async () => {
    const { service, db } = setup({ laws: new IngestSourceError('failed', '법제처 목록을 받지 못했습니다(3번 시도).') });
    failOnce(db, (args) => args.data.error === '법제처 목록을 받지 못했습니다(3번 시도).');
    await expect(service.run({ trigger: 'schedule' })).rejects.toThrow('db connection lost');
    expect(closed(db)).toEqual([
      ['assembly_bill', 'succeeded', null, true],
      ['moleg_law', 'failed', UNEXPECTED_INGEST_ERROR, true],
    ]);
  });

  it('닫은 실행을 다시 읽다가 DB 오류가 나면 그 실행의 상태와 사유는 덮지 않고, 뒤 원천의 실행만 닫는다', async () => {
    const { service, db } = setup({ bills: new IngestSourceError('not_configured', '인증키가 없어 수집하지 않았습니다.') });
    const findUniqueOrThrow = db.prisma.regulatoryIngestionRun.findUniqueOrThrow;
    let failed = false;
    db.prisma.regulatoryIngestionRun.findUniqueOrThrow = (args: Row) => {
      if (failed) return findUniqueOrThrow(args);
      failed = true;
      return Promise.reject(new Error('db connection lost'));
    };
    await expect(service.run({ trigger: 'schedule' })).rejects.toThrow('db connection lost');
    expect(closed(db)).toEqual([
      ['assembly_bill', 'not_configured', '인증키가 없어 수집하지 않았습니다.', true],
      ['moleg_law', 'failed', UNEXPECTED_INGEST_ERROR, true],
    ]);
  });
});
