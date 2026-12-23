import type { PrismaService } from '../apps/api/src/common/prisma/prisma.service';

/**
 * 확인 필요 알림(T-240)의 읽기·쓰기를 DB 없이 돌리는 가짜 — tests/lawChangeHeadsup.test.ts 가 쓴다.
 *
 * where 를 행에 그대로 대 본다. 아는 연산자는 같음·`in`·AND·OR·관계 타고 내려가기뿐이고, 모르는 칸이나 연산자가 오면
 * 던진다 — 가짜가 읽지 못한 조건을 '안 맞음'으로 넘기면 회사 경계 조건이 빠져도 시험이 저절로 통과한다.
 * 실제 DB(조건부 갱신이 겹칠 때의 대기, 외래 키)는 통합 시험 law-change-headsup.int.test.ts 가 본다.
 */

export type FakeEvent = {
  id: string;
  lawId: string;
  lawArticleId: string | null;
  nodeKey: string;
  lawVersionId: string | null;
  detectedAt: Date;
  amendmentsProcessedAt: Date | null;
};
export type FakeLink = { id: string; tenantId: string; lawArticleId: string; articleId: string; confirmState: 'suggested' | 'confirmed' | 'rejected' };
export type FakeMention = { tenantId: string; articleId: string; lawId: string };
/** 사내 조문 — owner 가 실제 소속 회사(chapter.policy.tenantId) */
export type FakeArticle = { id: string; owner: string; policy: string; number: number; title: string };
export type FakeUser = { id: string; tenantId: string; role: 'admin' | 'editor' | 'viewer' };
export type FakeNotification = { tenantId: string; userId: string; kind: string; title: string; body: string; link: string };

export type FakeData = {
  versions: Array<{ id: string; lawId: string; lawName: string; lawType: string | null; promulgationNo: string | null; promulgatedDate: Date | null; effectiveDate: Date | null }>;
  lawArticles: Array<{ id: string; lawId: string; nodeKey: string }>;
  events: FakeEvent[];
  links: FakeLink[];
  mentions: FakeMention[];
  articles: FakeArticle[];
  users: FakeUser[];
};

const fail = (what: string, v: unknown) => new Error(`가짜가 모르는 ${what}: ${JSON.stringify(v)}`);

function matches(row: any, where: any, path = ''): boolean {
  return Object.entries(where ?? {}).every(([k, v]: [string, any]) => {
    if (k === 'AND' || k === 'OR') {
      if (!Array.isArray(v)) throw fail('조건', { [path + k]: v });
      return k === 'AND' ? v.every((w) => matches(row, w, path)) : v.some((w) => matches(row, w, path));
    }
    if (!(k in row)) throw fail('칸', path + k);
    const cur = row[k];
    if (v === null || typeof v !== 'object') return cur === v;
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === 'in' && Array.isArray(v.in)) return v.in.includes(cur);
    if (cur === null || typeof cur !== 'object' || cur instanceof Date) throw fail('조건', { [path + k]: v });
    return matches(cur, v, `${path}${k}.`);
  });
}

/** orderBy 한 칸 — `{ a: 'asc' }`, `{ a: { sort: 'asc', nulls: 'first' } }`, 관계를 타는 `{ a: { b: 'asc' } }` */
function sortKey(spec: any): { path: string[]; nullsFirst: boolean } {
  const path: string[] = [];
  let cur = spec;
  for (;;) {
    const keys = Object.keys(cur);
    if (keys.length !== 1) throw fail('정렬', spec);
    path.push(keys[0]);
    const v = cur[keys[0]];
    if (v === 'asc') return { path, nullsFirst: false };
    if (v && typeof v === 'object' && 'sort' in v) {
      if (v.sort !== 'asc' || v.nulls !== 'first' || Object.keys(v).length !== 2) throw fail('정렬', spec);
      return { path, nullsFirst: true };
    }
    if (!v || typeof v !== 'object') throw fail('정렬', spec);
    cur = v;
  }
}

function ordered<T>(rows: T[], orderBy: any): T[] {
  if (orderBy === undefined) return rows;
  const specs = (Array.isArray(orderBy) ? orderBy : [orderBy]).map(sortKey);
  const at = (row: any, path: string[]) => path.reduce((o, k) => o?.[k], row);
  const cmp = (a: any, b: any) => {
    const [x, y] = [a instanceof Date ? a.getTime() : a, b instanceof Date ? b.getTime() : b];
    return x < y ? -1 : x > y ? 1 : 0;
  };
  return [...rows].sort((a, b) => {
    for (const s of specs) {
      const [x, y] = [at(a, s.path), at(b, s.path)];
      if (x == null || y == null) {
        if (x == null && y == null) continue;
        if (!s.nullsFirst) throw fail('정렬(빈 값)', s.path);
        return x == null ? -1 : 1;
      }
      const c = cmp(x, y);
      if (c) return c;
    }
    return 0;
  });
}

/** findMany 의 인자는 where·select·orderBy·take·distinct 만 안다 */
function known(args: any, allowed: string[]) {
  const extra = Object.keys(args ?? {}).filter((k) => !allowed.includes(k));
  if (extra.length) throw fail('인자', extra);
}

export function fakeDb(data: FakeData) {
  const notifications: FakeNotification[] = [];
  /** 시험이 끼워 넣는 일 — 트랜잭션이 시작되기 직전(다른 실행이 먼저 표시), 알림 쓰기(실패) */
  const hooks: { beforeTransaction?: () => void; createManyFails?: number } = {};
  const ok = <T>(v: T) => Promise.resolve(v);

  const joinedArticle = (id: string) => {
    const a = data.articles.find((x) => x.id === id);
    if (!a) throw new Error(`없는 조문 ${id}`);
    return { id: a.id, number: a.number, branchNumber: null, clauseNumber: null, itemNumber: null, title: a.title, chapter: { policy: { tenantId: a.owner, title: a.policy } } };
  };
  const joinedLinks = () =>
    data.links.map((l) => ({ ...l, article: joinedArticle(l.articleId), lawArticle: data.lawArticles.find((x) => x.id === l.lawArticleId) }));
  const joinedMentions = () => data.mentions.map((m) => ({ ...m, article: joinedArticle(m.articleId) }));
  const distinctTenants = (rows: Array<{ tenantId: string }>, a: any) => {
    if (JSON.stringify(a.select) !== JSON.stringify({ tenantId: true })) throw fail('select', a.select);
    const ids = rows.map((r) => r.tenantId);
    return (JSON.stringify(a.distinct) === JSON.stringify(['tenantId']) ? [...new Set(ids)] : ids).map((tenantId) => ({ tenantId }));
  };

  const db = {
    lawChangeEvent: {
      findFirst: (a: any) => (known(a, ['where', 'select', 'orderBy']), ok(ordered(data.events.filter((e) => matches(e, a.where)), a.orderBy)[0] ?? null)),
      findMany: (a: any) => {
        known(a, ['where', 'select', 'orderBy', 'take']);
        return ok(ordered(data.events.filter((e) => matches(e, a.where)), a.orderBy).slice(0, a.take ?? undefined));
      },
      updateMany: (a: any) => {
        known(a, ['where', 'data']);
        const hit = data.events.filter((e) => matches(e, a.where));
        for (const e of hit) Object.assign(e, a.data);
        return ok({ count: hit.length });
      },
    },
    lawVersion: {
      findUnique: (a: any) => {
        // 실제 Prisma 는 빈 id 로 찾으면 던진다 — 판이 없는 이벤트를 여기까지 끌고 오면 드러나게
        if (typeof a?.where?.id !== 'string') throw fail('조건', a?.where);
        const v = data.versions.find((x) => x.id === a.where.id);
        return ok(v ? { ...v, law: { lawName: v.lawName } } : null);
      },
    },
    lawArticle: {
      findUnique: (a: any) => ok(data.lawArticles.find((x) => x.id === a.where.id) ?? null),
      findMany: (a: any) => (known(a, ['where', 'select']), ok(data.lawArticles.filter((x) => matches(x, a.where)))),
    },
    lawLink: {
      findMany: (a: any) => {
        known(a, ['where', 'select', 'distinct']);
        const rows = joinedLinks().filter((l) => matches(l, a.where));
        return ok(a.distinct ? distinctTenants(rows, a) : rows);
      },
      findFirst: (a: any) => (known(a, ['where', 'select']), ok(joinedLinks().find((l) => matches(l, a.where)) ?? null)),
    },
    lawMention: {
      findMany: (a: any) => {
        known(a, ['where', 'select', 'distinct']);
        const rows = joinedMentions().filter((m) => matches(m, a.where));
        return ok(a.distinct ? distinctTenants(rows, a) : rows);
      },
    },
    article: {
      findMany: (a: any) => {
        known(a, ['where', 'select', 'orderBy', 'take']);
        return ok(ordered(data.articles.map((x) => joinedArticle(x.id)).filter((x) => matches(x, a.where)), a.orderBy).slice(0, a.take ?? undefined));
      },
    },
    user: {
      findMany: (a: any) => (known(a, ['where', 'select']), ok(data.users.filter((u) => matches(u, a.where)).map((u) => ({ id: u.id })))),
    },
    userNotification: {
      createMany: (a: any) => {
        if (hooks.createManyFails) {
          hooks.createManyFails -= 1;
          return Promise.reject(new Error('알림 쓰기 실패(시험)'));
        }
        notifications.push(...a.data);
        return ok({ count: a.data.length });
      },
    },
    /** 실패하면 이벤트의 처리 표시와 알림을 트랜잭션 시작 때로 되돌린다 */
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      hooks.beforeTransaction?.();
      const before = { marks: data.events.map((e) => e.amendmentsProcessedAt), sent: notifications.length };
      try {
        return await work(db);
      } catch (e) {
        data.events.forEach((ev, i) => (ev.amendmentsProcessedAt = before.marks[i]));
        notifications.length = before.sent;
        throw e;
      }
    },
  };
  return { prisma: db as unknown as PrismaService, notifications, hooks };
}
