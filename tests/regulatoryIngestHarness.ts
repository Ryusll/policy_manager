import { vi } from 'vitest';
import { todayDateOnly, toDateOnlyString } from '../apps/api/src/common/date-only';
import { mapSearchItem } from '../apps/api/src/lawgokr/lawgokr.mapper';
import { pickBillRow } from '../apps/api/src/regulatory/regulatory-bill-rules';
import { RegulatoryIngestService } from '../apps/api/src/regulatory/regulatory-ingest.service';

/**
 * 수집 조립 시험이 함께 쓰는 가짜 (T-241) — DB 대신 메모리, 원천 대신 시험이 준 목록. 실제 DB 와 캐시는 통합 시험이 본다.
 */
const DAY = 86_400_000;
export const daysAgo = (n: number) => toDateOnlyString(new Date(todayDateOnly().getTime() - n * DAY));

export type Row = Record<string, any>;
const matches = (row: Row, where: Row = {}) =>
  Object.entries(where).every(([key, want]) => {
    if (want && typeof want === 'object' && !(want instanceof Date)) {
      if ('in' in want) return want.in.includes(row[key]);
      if ('lt' in want) return row[key] < want.lt;
    }
    return row[key] === want;
  });

export function fakePrisma() {
  const runs: Row[] = [];
  const docs: Row[] = [];
  const events: Row[] = [];
  const table = (rows: Row[]) => ({
    // 실제 DB 처럼 읽은 행은 사본이다 — 뒤의 고치기가 먼저 읽은 값을 바꾸지 않는다
    findMany: ({ where }: Row) => Promise.resolve(rows.filter((r) => matches(r, where)).map((r) => ({ ...r }))),
    findFirst: ({ where }: Row) => Promise.resolve(rows.find((r) => matches(r, where)) ?? null),
    findUniqueOrThrow: ({ where }: Row) => Promise.resolve(rows.find((r) => r.id === where.id)!),
    createMany: ({ data }: Row) => Promise.resolve((rows.push(...data), { count: data.length })),
    update: ({ where, data }: Row) => Promise.resolve(Object.assign(rows.find((r) => r.id === where.id)!, data)),
    updateMany: ({ where, data }: Row) => {
      const hit = rows.filter((r) => matches(r, where));
      for (const r of hit) Object.assign(r, data);
      return Promise.resolve({ count: hit.length });
    },
  });
  const prisma: Row = {
    $transaction: (fn: (tx: Row) => unknown) => fn(prisma),
    $executeRaw: () => Promise.resolve(1),
    regulatoryIngestionRun: {
      ...table(runs),
      create: ({ data }: Row) => {
        const row = { id: `run-${runs.length + 1}`, status: 'running', startedAt: new Date(), finishedAt: null, fetchedCount: 0, newCount: 0, changedCount: 0, eventCount: 0, error: null, detail: null, ...data };
        runs.push(row);
        return Promise.resolve(row);
      },
    },
    regulatoryDocument: table(docs),
    regulatoryChangeEvent: table(events),
  };
  return { prisma, runs, docs, events };
}

export const billRow = (id: string, over: Row = {}) => pickBillRow({ BILL_ID: id, BILL_NO: '2299001', BILL_KND: '법률안', BILL_NM: '근로기준법 일부개정법률안', PPSL_DT: daysAgo(3), ...over });
export const lawItem = (mst: string, promulgatedDaysAgo = 5) =>
  mapSearchItem({ 법령일련번호: mst, 법령ID: '001872', 법령명한글: '근로기준법', 법령구분명: '법률', 공포일자: daysAgo(promulgatedDaysAgo).replace(/-/g, ''), 시행일자: daysAgo(-10).replace(/-/g, '') });

/**
 * 가짜 DB 와 가짜 원천으로 수집 서비스를 만든다. `bills`·`laws` 에 Error 를 주면 그 원천이 그 오류로 실패한다.
 * `assembly` 를 주면 국회 쪽 클라이언트를 그것으로 바꾼다(실제 클라이언트에 메모리 캐시를 물려 쓸 때).
 */
export function setup(o: { bills?: Row[] | Error; laws?: Row[] | Error; match?: () => Promise<Row>; assembly?: Row } = {}) {
  const db = fakePrisma();
  const state = { bills: o.bills ?? [billRow('PRC_NEW'), billRow('PRC_OLD', { PPSL_DT: daysAgo(400) })], laws: o.laws ?? [lawItem('270001')] };
  const assembly = o.assembly ?? {
    listBills: vi.fn(() => {
      if (state.bills instanceof Error) return Promise.reject(state.bills);
      return Promise.resolve({ rows: state.bills, total: state.bills.length, age: '22', pages: 1, cachedPages: 0, retries: 0, restarts: 0, unreadableDates: 0 });
    }),
  };
  const lawGoKr = {
    listRecentLaws: vi.fn((range: Row) => {
      if (state.laws instanceof Error) return Promise.reject(state.laws);
      const items = range.kind === 'promulgated' ? state.laws : [];
      return Promise.resolve({ items, total: items.length, pages: 1, cachedPages: 0, retries: 0 });
    }),
  };
  const match = { processPendingEvents: vi.fn(o.match ?? (() => Promise.resolve({ events: 2, tenants: 1, items: 1, notified: 1, failed: 0 }))) };
  const service = new RegulatoryIngestService(db.prisma as any, match as any, lawGoKr as any, assembly as any);
  return { service, db, state, assembly, lawGoKr, match };
}

/** 메모리 캐시 — 수집기가 쓰는 두 함수만. 넣은 값과 보관 시간을 볼 수 있다 */
export function memoryCache() {
  const store = new Map<string, unknown>();
  const ttls = new Map<string, number>();
  const cache = {
    get: <T>(key: string) => Promise.resolve((store.get(key) as T) ?? null),
    set: (key: string, value: unknown, ttl: number) => (store.set(key, value), ttls.set(key, ttl), Promise.resolve()),
  };
  return { cache, store, ttls };
}
