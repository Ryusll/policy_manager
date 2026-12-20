import { describe, it, expect, vi } from 'vitest';
import { AmendmentCatchupService } from '../apps/api/src/amendments/amendment-catchup.service';
import type { AmendmentsService } from '../apps/api/src/amendments/amendments.service';
import { NOTICE_FAILED } from '../apps/api/src/amendments/amendment-notice-rules';
import type { PrismaService } from '../apps/api/src/common/prisma/prisma.service';
import { day, ev, seed, service, V2 } from './amendmentVersionNoticeKit';
import type { FakeData } from './lawChangeHeadsupFake';

/**
 * 판을 도는 중 읽기가 던져도 이미 만든 후보의 알림이 빠지지 않는다 (T-159 검토 반영, SRS LAW-6a ②).
 *
 * 후보는 변경마다 저장되고 알림은 판을 다 돈 뒤에 쓴다. 그 사이에서 처리가 멈추면 후보는 있는데 알림은 없고, 다음 실행은
 * 이미 후보가 있는 조문을 건너뛰어(onlyNew) 새로 만든 것이 없으니 알림을 되살리지 못한다. 막는 방법은 둘이다.
 * - 판을 멈추지 않는다: 회사 찾기 읽기가 던지면 그 변경만 실패로 세고 판의 나머지와 알림 쓰기를 잇는다.
 * - 던졌으면 남긴 것이 없다: 후보 생성(generateForEvent)이 던질 때는 그 변경의 후보가 저장되지 않아, 다음 실행이 새로 만들고 알린다.
 * 서버가 그 사이에 죽는 경우는 발송 기록이 있어야 닫힌다(알려진 한계).
 */

describe('판을 도는 중 회사 찾기 읽기가 던질 때 (T-159)', () => {
  it('판을 멈추지 않는다 — 만든 것은 그 실행에서 알리고, 실패한 변경만 처리 전으로 남겨 다음 실행이 새 후보만 한 번 더 알린다', async () => {
    const s = service(seed(V2()));
    const db = s.prisma as any;
    const find = db.lawLink.findMany;
    let lookups = 0;
    // 회사 찾기(tenantsReached)는 확정 연결의 회사 id 를 distinct 로 읽는다 — 판의 둘째 변경(제2조)에서 한 번 던진다
    db.lawLink.findMany = (a: any) =>
      a.distinct && a.where?.confirmState === 'confirmed' && ++lookups === 2 ? Promise.reject(new Error('DB 읽기 실패(시험)')) : find(a);

    expect(await s.svc.processPendingEvents()).toMatchObject({ events: 3, created: 3, failed: 1 });
    // 제1조(C·D)와 제3조(C)로 만든 후보는 이 실행에서 알린다 — 제3조의 복무규정은 지정된 편집자에게만 간다
    expect(s.titles('D-admin')).toEqual(['[법령 개정] 근로기준법 제1조']);
    expect(s.titles('C-admin')).toEqual(['[법령 개정] 근로기준법 제1조']);
    expect(s.titles('C-editor')).toEqual(['[법령 개정] 근로기준법 제1조 외 1개 조항']);
    expect(s.processed()).toEqual(['e21', 'e23']);
    // 어느 변경에서 무엇이 실패했는지 로그에 남는다 — 회사 찾기라 회사 id 는 없다
    expect(s.warn).toHaveBeenCalledTimes(1);
    expect(s.warn.mock.calls[0][0]).toContain('event e22');
    expect(s.warn.mock.calls[0][0]).toContain('DB 읽기 실패(시험)');

    expect(await s.svc.processPendingEvents()).toMatchObject({ events: 1, created: 1, failed: 0 });
    expect(s.titles('C-admin')).toEqual(['[법령 개정] 근로기준법 제1조', '[법령 개정] 근로기준법 제2조']);
    expect(s.titles('C-editor')).toEqual(['[법령 개정] 근로기준법 제1조 외 1개 조항', '[법령 개정] 근로기준법 제2조']);
    expect(s.titles('D-admin')).toHaveLength(1);
    expect(s.processed()).toEqual(['e21', 'e22', 'e23']);
    expect(await s.svc.processPendingEvents()).toMatchObject({ events: 0 });
    expect(s.notifications).toHaveLength(5);
  });

  it('판의 첫 변경에서 던져도 같다 — 뒤 변경으로 만든 후보는 알리고, 첫 변경은 다음 실행에서 마저 한다', async () => {
    const s = service(seed(V2()));
    const db = s.prisma as any;
    const find = db.lawArticle.findUnique;
    let reads = 0;
    // 회사 찾기의 첫 읽기(바뀐 조항 행) — 판의 첫 변경(제1조)에서 한 번 던진다
    db.lawArticle.findUnique = (a: any) => (++reads === 1 ? Promise.reject(new Error('DB 읽기 실패(시험)')) : find(a));

    expect(await s.svc.processPendingEvents()).toMatchObject({ events: 3, created: 2, failed: 1 });
    expect(s.titles('C-admin')).toEqual(['[법령 개정] 근로기준법 제2조']);
    expect(s.titles('D-admin')).toEqual([]);
    expect(s.processed()).toEqual(['e22', 'e23']);
    expect(await s.svc.processPendingEvents()).toMatchObject({ events: 1, created: 2, failed: 0 });
    expect(s.titles('C-admin')).toEqual(['[법령 개정] 근로기준법 제2조', '[법령 개정] 근로기준법 제1조']);
    expect(s.titles('D-admin')).toEqual(['[법령 개정] 근로기준법 제1조']);
  });
});

/**
 * 실제 generateForEvent 를 돌리는 자리 — 영향 판정(lawChanges)과 행 만들기(buildRow 등)만 가짜고, 후보를 저장하는 트랜잭션과
 * 그 앞뒤의 읽기는 실제 코드다. 가짜 DB 에 후보 표를 덧붙인다: 같은 (회사, 변경, 조문, 기준 본문)은 한 번만 들어가고
 * (ON CONFLICT DO NOTHING), 트랜잭션이 던지면 그 안에서 넣은 행만 되돌린다(다른 연결이 넣은 행은 남는다).
 */
type Candidate = { id: string; tenantId: string; changeEventId: string; articleId: string; baseVersionId: string; confidence: string; reviewFlags: string[] };

function withRealGenerate(data: FakeData) {
  const lawChanges = {
    referenceDate: () => day('2026-11-27'),
    impactedArticles: (tenantId: string, lawArticleId: string) =>
      Promise.resolve(
        data.links
          .filter((l) => l.tenantId === tenantId && l.lawArticleId === lawArticleId && l.confirmState === 'confirmed')
          .map((l) => ({ article: { id: l.articleId }, policy: { id: 'p', title: '취업규칙' }, baseVersion: { id: `v-${l.articleId}`, content: '본문' } })),
      ),
  };
  const s = service(data, lawChanges);
  s.generate.mockRestore();
  const svc = s.svc as any;
  vi.spyOn(svc, 'fingerprints').mockImplementation((ids: any) => Promise.resolve(new Map((ids as string[]).map((id) => [id, 'fp']))));
  vi.spyOn(svc, 'variableInputs').mockResolvedValue({ bindings: new Map(), values: [] });
  vi.spyOn(svc, 'buildRow').mockImplementation((tenantId: any, event: any, item: any, _asOf: any, _userId: any, baseFingerprint: any, variables: any) => ({
    tenantId,
    changeEventId: event.id,
    articleId: item.article.id,
    baseVersionId: item.baseVersion.id,
    baseFingerprint,
    plannedEffectiveDate: variables.planned,
    variableFingerprint: 'vf',
    candidateContent: '고친 본문',
    diff: {},
    rationale: {},
    confidence: 'high',
    reviewFlags: [],
  }));

  const store: Candidate[] = [];
  /** 지금 열린 트랜잭션이 넣은 행 — 던지면 이것만 되돌린다 */
  let open: Candidate[] | null = null;
  const hooks: { beforeInsert?: (rows: Candidate[]) => void; existingReadFails?: number } = {};
  const same = (a: Candidate, b: Candidate) => a.tenantId === b.tenantId && a.changeEventId === b.changeEventId && a.articleId === b.articleId && a.baseVersionId === b.baseVersionId;
  const db = s.prisma as any;
  db.lawChangeEvent.findUnique = ({ where }: any) => {
    const e = data.events.find((x) => x.id === where.id);
    if (!e) return Promise.resolve(null);
    // 본문이 실제로 달라야 후보를 만든다(연혁 표기만 바뀐 개정은 건너뛴다)
    return Promise.resolve({ ...e, changeType: 'modified', beforeContent: '직원에게 15일의 휴가를 준다.', afterContent: '직원에게 20일의 휴가를 준다.', beforeVersionKey: 'a', afterVersionKey: 'b', promulgatedDate: null, lawEffectiveDate: day('2026-11-27'), effectiveInfo: null, law: { lawName: '근로기준법' }, lawArticle: null });
  };
  db.amendmentCandidate = {
    findMany: ({ where }: any) => {
      const mine = store.filter((r) => r.tenantId === where.tenantId && r.changeEventId === where.changeEventId);
      // 이 변경으로 이미 후보가 있는 조문(articlesWithCandidates) — 조문 id 목록으로 읽는다
      if (!where.OR) return Promise.resolve(mine.filter((r) => where.articleId.in.includes(r.articleId)).map((r) => ({ articleId: r.articleId })));
      // 이번에 넣지 못한 행과 같은 후보(이미 있던 것) — 응답에 싣는 읽기다
      if (hooks.existingReadFails) {
        hooks.existingReadFails -= 1;
        return Promise.reject(new Error('DB 읽기 실패(시험)'));
      }
      return Promise.resolve(mine.filter((r) => where.OR.some((o: any) => o.articleId === r.articleId && o.baseVersionId === r.baseVersionId)));
    },
    createManyAndReturn: ({ data: rows }: { data: Candidate[] }) => {
      hooks.beforeInsert?.(rows);
      const made = rows.filter((r) => !store.some((x) => same(x, r))).map((r) => ({ ...r, id: `c-${r.changeEventId}-${r.articleId}` }));
      store.push(...made);
      open?.push(...made);
      return Promise.resolve(made.map(({ id, articleId, baseVersionId, confidence, reviewFlags }) => ({ id, articleId, baseVersionId, confidence, reviewFlags })));
    },
  };
  db.amendmentRevision = { createMany: ({ data: rows }: any) => Promise.resolve({ count: rows.length }) };
  db.auditLog = { create: () => Promise.resolve({}) };
  const transaction = db.$transaction;
  db.$transaction = async (work: any) => {
    const mine: Candidate[] = [];
    open = mine;
    try {
      return await transaction(work);
    } catch (e) {
      for (const row of mine) store.splice(store.indexOf(row), 1);
      throw e;
    } finally {
      open = null;
    }
  };
  const stored = (tenantId: string, eventId: string) => store.filter((r) => r.tenantId === tenantId && r.changeEventId === eventId).map((r) => r.articleId).sort();
  return { ...s, store, hooks, stored };
}

describe('후보 생성이 저장 뒤의 읽기에서 던질 때 (T-159)', () => {
  /** 회사 C 의 취업규칙 제4조도 법령 제2조에 확정 연결 — 제2조의 변경(e22)은 C 에서 조문 둘(aC2·aC4)의 후보를 만든다 */
  const data = () => {
    const d = seed(V2());
    d.articles.push({ id: 'aC4', owner: 'C', policy: '취업규칙', number: 4, title: '병가' });
    d.links.push({ id: 'C-aC4', tenantId: 'C', lawArticleId: 'la2', articleId: 'aC4', confirmState: 'confirmed' });
    return d;
  };
  /** 자동 생성이 넣는 순간, 사람이 법령 화면의 '개정 후보 만들기'로 같은 변경의 제4조 후보를 먼저 만들었다 — 우리 행은 건너뛰고 이미 있던 후보를 읽게 된다 */
  const raceOnce = (s: ReturnType<typeof withRealGenerate>) => {
    let raced = false;
    s.hooks.beforeInsert = (rows) => {
      if (raced || !rows.some((r) => r.tenantId === 'C' && r.changeEventId === 'e22')) return;
      raced = true;
      s.store.push({ id: 'c-manual', tenantId: 'C', changeEventId: 'e22', articleId: 'aC4', baseVersionId: 'v-aC4', confidence: 'high', reviewFlags: [] });
    };
  };

  it('가짜 없이도 판마다 한 번이다 — 실제 생성으로 만든 후보를 사람마다 1건으로 알린다(시험 자리 확인)', async () => {
    const s = withRealGenerate(data());
    expect(await s.svc.processPendingEvents()).toEqual({ events: 3, tenants: 2, created: 5, failed: 0, noticeFailed: 0, headsUps: 0 });
    expect(s.stored('C', 'e22')).toEqual(['aC2', 'aC4']);
    expect(s.titles('C-admin')).toEqual(['[법령 개정] 근로기준법 제1조 외 1개 조항']);
    expect(s.notes('C-admin')[0].body.split('\n')[0]).toBe('우리 조문 3곳에 개정 후보를 만들었습니다.');
    expect(await s.svc.processPendingEvents()).toMatchObject({ events: 0 });
  });

  it('던졌으면 그 변경의 후보는 저장되지 않았다 — 다음 실행이 새로 만들어 알린다(저장된 채 던지면 알림이 영영 빠진다)', async () => {
    const s = withRealGenerate(data());
    raceOnce(s);
    s.hooks.existingReadFails = 1;

    expect(await s.svc.processPendingEvents()).toMatchObject({ events: 3, created: 3, failed: 1 });
    // 제2조(e22)의 생성이 던졌다 — 그때 함께 넣던 제2조(aC2)의 후보는 남지 않고, 사람이 만든 제4조(aC4)의 후보만 있다
    expect(s.stored('C', 'e22')).toEqual(['aC4']);
    expect(s.processed()).toEqual(['e21', 'e23']);
    expect(s.titles('C-admin')).toEqual(['[법령 개정] 근로기준법 제1조']);
    expect(s.warn.mock.calls.map((c) => c[0] as string).filter((m) => m.includes('event e22, tenant C'))).toHaveLength(1);

    // 다음 실행 — 제2조의 후보를 새로 만들고 그것만 담아 알린다. 사람이 만든 제4조의 후보는 자동 생성의 알림에 들지 않는다
    expect(await s.svc.processPendingEvents()).toMatchObject({ events: 1, created: 1, failed: 0 });
    expect(s.stored('C', 'e22')).toEqual(['aC2', 'aC4']);
    expect(s.titles('C-admin')).toEqual(['[법령 개정] 근로기준법 제1조', '[법령 개정] 근로기준법 제2조']);
    expect(s.notes('C-admin')[1].body.split('\n')[0]).toBe('우리 조문 1곳에 개정 후보를 만들었습니다.');
    expect(s.processed()).toEqual(['e21', 'e22', 'e23']);
    expect(await s.svc.processPendingEvents()).toMatchObject({ events: 0 });
    expect(s.titles('C-admin')).toHaveLength(2);
  });

  it('읽기가 성공하면 이미 있던 후보를 건너뛰고 새로 만든 것만 알린다 — 응답에는 이미 있던 후보가 실린다', async () => {
    const s = withRealGenerate(data());
    raceOnce(s);
    const r = await s.svc.generateForEvent('C', 'e22', { userId: null, onlyNew: true });
    expect(r.created.map((c) => c.articleId)).toEqual(['aC2']);
    expect(r.existing.map((c) => c.id)).toEqual(['c-manual']);
    expect(s.stored('C', 'e22')).toEqual(['aC2', 'aC4']);
  });
});

describe('받는 사람 읽기와 알림 쓰기는 한 트랜잭션이다 (T-159 완료 정의 4)', () => {
  it('규정·사람을 읽는 일이 알림을 쓰는 트랜잭션의 손잡이(tx)로 간다 — 트랜잭션 밖에서 읽으면 드러난다', async () => {
    const s = service(seed(V2()));
    const db = s.prisma as any;
    // 실제 Prisma 처럼 트랜잭션 안에서는 다른 손잡이를 준다. 어느 손잡이로 무엇을 불렀는지 트랜잭션마다 순서대로 적는다
    const outside: string[] = [];
    const transactions: string[][] = [];
    let current: string[] | null = null;
    let viaTx = false;
    for (const model of ['article', 'user', 'userNotification']) {
      for (const method of Object.keys(db[model])) {
        const real = db[model][method];
        db[model][method] = (a: any) => {
          (viaTx && current ? current : outside).push(`${model}.${method}`);
          viaTx = false;
          return real(a);
        };
      }
    }
    const handle = (inner: any) =>
      new Proxy(inner, {
        get: (target, model: string) =>
          typeof target[model] !== 'object' || !target[model]
            ? target[model]
            : new Proxy(target[model], { get: (m, method: string) => (typeof m[method] === 'function' ? (a: any) => ((viaTx = true), m[method](a)) : m[method]) }),
      });
    const transaction = db.$transaction;
    db.$transaction = async (work: any) => {
      const mine: string[] = [];
      transactions.push(mine);
      current = mine;
      try {
        return await transaction((inner: any) => work(handle(inner)));
      } finally {
        current = null;
      }
    };

    expect(await s.svc.processPendingEvents()).toMatchObject({ created: 4, failed: 0 });
    expect(s.notifications).toHaveLength(3);
    // 회사마다 트랜잭션 하나 — 그 안에서 조문의 규정을 읽고, 받는 사람을 읽고, 쓴다
    const writing = transactions.filter((t) => t.includes('userNotification.createMany'));
    expect(writing).toHaveLength(2);
    for (const t of writing) {
      expect(t.indexOf('article.findMany')).toBeGreaterThanOrEqual(0);
      expect(t.indexOf('user.findMany')).toBeGreaterThan(t.indexOf('article.findMany'));
      expect(t.indexOf('userNotification.createMany')).toBeGreaterThan(t.lastIndexOf('user.findMany'));
    }
    // 이 자료에는 확인 알림(T-240)의 대상이 없다 — 사람·규정을 트랜잭션 밖에서 읽은 일이 한 번도 없어야 한다
    expect(outside).toEqual([]);
  });
});

describe('알림 쓰기가 실패할 때 — 동기화 끝의 판 알림과 확정·일괄 처리의 묶음 알림이 같은 방법으로 한 번 더 쓴다 (T-159)', () => {
  it('판 알림을 두 번 다 쓰지 못하면 운영자가 찾을 문구로 오류 로그를 남긴다 — 동기화 명령의 요약 줄이 이 문구를 가리킨다', async () => {
    const s = service(seed(V2()));
    s.hooks.createManyFails = 2;
    // 다시 가지 않는 알림 실패는 다시 처리되는 실패(failed)와 따로 센다 — 회사·판마다 1
    expect(await s.svc.processPendingEvents()).toMatchObject({ created: 4, failed: 0, noticeFailed: 1 });
    expect(s.error).toHaveBeenCalledTimes(1);
    expect(s.error.mock.calls[0][0]).toContain(NOTICE_FAILED);
  });

  it('후보가 생긴 변경이 많은 판 — 로그에는 변경 id 를 앞의 다섯 개와 나머지 수만 적는다', async () => {
    // 한 판에서 제1조에 걸린 변경 일곱 개(가짜 자료) — 회사 C 의 알림 쓰기가 두 번 다 실패한다
    const s = service(seed(Array.from({ length: 7 }, (_, i) => ev(`m${i + 1}`, '1//', 'V2'))));
    s.hooks.createManyFails = 2;
    expect(await s.svc.processPendingEvents()).toMatchObject({ events: 7, failed: 0, noticeFailed: 1 });
    expect(s.warn.mock.calls[0][0]).toContain('tenant C, events m1,m2,m3,m4,m5 외 2건:');
    expect(s.error.mock.calls[0][0]).toContain('tenant C, events m1,m2,m3,m4,m5 외 2건:');
    // 다섯 개까지는 그대로 다 적는다(tests/amendmentVersionNotice.test.ts 의 'events e21,e22,e23')
  });

  /** 조문 a1 은 알림 설정이 없는 규정에 있다 — 받는 사람은 관리자 한 명 */
  const bundle = () => {
    const db = {
      article: { findMany: vi.fn(({ where }: { where: { id: { in: string[] } } }) => Promise.resolve(where.id.in.map((id) => ({ id, chapter: { policy: { id: 'p1', title: '취업규칙', metadata: null } } })))) },
      user: { findMany: vi.fn(() => Promise.resolve([{ id: 'admin' }])) },
      userNotification: { createMany: vi.fn(({ data }: { data: unknown[] }) => Promise.resolve({ count: data.length })) },
      $transaction: (work: (tx: unknown) => Promise<unknown>) => work(db),
    };
    const amendments = { generateForEvent: vi.fn(() => Promise.resolve({ created: [{ id: 'c1', articleId: 'a1' }] })) };
    const svc = new AmendmentCatchupService(db as unknown as PrismaService, amendments as unknown as AmendmentsService);
    const log = (svc as unknown as { log: { warn: (m: string) => void; error: (m: string) => void } }).log;
    return { db, svc, warn: vi.spyOn(log, 'warn').mockImplementation(() => undefined), error: vi.spyOn(log, 'error').mockImplementation(() => undefined) };
  };
  const work = [{ eventId: 'e1', articleIds: ['a1'] }];

  it('묶음 알림 쓰기가 한 번 실패하면 그 자리에서 다시 써서 간다 — 알림 실패로 돌려주지 않고, 첫 실패는 경고로 남긴다', async () => {
    const { db, svc, warn, error } = bundle();
    db.userNotification.createMany.mockImplementationOnce(() => Promise.reject(new Error('notify down')));
    expect(await svc.generate('t1', work, { origin: 'link_confirm' })).toEqual({ events: 1, articles: 1, created: 1, failed: [], notifyFailed: false });
    expect(db.userNotification.createMany).toHaveBeenCalledTimes(2);
    // 받는 사람도 다시 읽는다 — 그 사이 지워진 사람 때문에 실패했다면 다시 읽어야 쓸 수 있다
    expect(db.user.findMany).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('tenant t1');
    expect(warn.mock.calls[0][0]).toContain('notify down');
    expect(error).not.toHaveBeenCalled();
  });

  it('두 번 다 실패하면 알림 실패로 돌려준다 — 세 번은 쓰지 않는다', async () => {
    const { db, svc, warn, error } = bundle();
    db.userNotification.createMany.mockImplementation(() => Promise.reject(new Error('notify down')));
    expect(await svc.generate('t1', work, { origin: 'catchup' })).toMatchObject({ created: 1, notifyFailed: true });
    expect(db.userNotification.createMany).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
