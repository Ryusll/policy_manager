import { vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../apps/api/src/common/prisma/prisma.service';
import { LawFindService } from '../apps/api/src/law-links/law-find.service';

/**
 * 인용 찾기 서비스의 가짜 DB — lawFindService·lawFindServiceFill 시험이 함께 쓴다. 찾기 규칙(사전·인용 찾기·조항 잇기)은 진짜다.
 * 등록 법령은 근로기준법 하나, 그 조항은 `lawArticles`(nodeKey). 조문마다 시행 중인 판 하나 — 본문은 `contents`, 관련 법령 메모는 `notes`.
 * 저장·연결 잡기·근거 채우기는 `order` 에 차례대로 남는다.
 */

export type Row = Record<string, unknown>;

export interface FakeLink {
  articleId: string;
  lawArticleId: string;
  lawArticle: { lawId: string };
  // 근거 채우기(T-249)가 읽는 칸 — 없으면 채울 대상이 아니다
  id?: string;
  confirmState?: string;
  suggestSource?: string | null;
  suggestDetail?: unknown;
  evidenceText?: string | null;
}

export interface FakeOptions {
  /** 덩어리의 모든 조문 연결 — 조문을 가리지 않고 돌려준다(가르는 것은 서비스다) */
  links?: FakeLink[];
  lawArticles?: string[];
  /** 조문 id → 관련 법령 메모 */
  notes?: Record<string, string>;
  onWrite?: (articleId: string) => void;
  /** 언급 넣기가 실제로 넣은 행 수 — 없으면 넣으려던 행 수. 겹쳐 돈 찾기가 먼저 넣어 유일 색인에서 건너뛴 경우를 흉내 낸다 */
  mentionCount?: (rows: Row[]) => number;
}

export function setup(contents: Record<string, string>, o: FakeOptions = {}) {
  const order: string[] = [];
  const tx = {
    // 조문·판을 잡는 문장(holdArticleVersions)과 기다림 한도를 거는 문장 — 문장으로 가른다
    $queryRaw: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?');
      const articleId = String(values[0]);
      if (text.includes('FROM article_versions')) {
        return Promise.resolve([{ id: `v:${articleId}`, versionNum: 1, status: 'published', effectiveDate: null, repealedOn: null, content: contents[articleId] }]);
      }
      if (text.includes('FROM articles')) return Promise.resolve([{ id: articleId }]);
      // 연결 잡기(T-249 근거 채우기) — 조문·판을 잡은 뒤에 와야 한다
      if (text.includes('FROM law_links')) {
        const ids = (values[0] as Prisma.Sql).values as string[];
        order.push(`연결 잡기 ${ids.join(',')}`);
        return Promise.resolve(ids.map((id) => ({ id, confirmState: 'suggested' })));
      }
      return Promise.resolve([{ prev: '0' }]);
    }),
    $executeRaw: vi.fn(() => Promise.resolve(1)),
    lawLink: {
      createManyAndReturn: vi.fn(({ data }: { data: Row[] }) => {
        order.push(`저장 ${String(data[0].articleId)}`);
        o.onWrite?.(String(data[0].articleId));
        return Promise.resolve(data.map((d, i) => ({ id: `new-${String(d.articleId)}-${i}`, ...d })));
      }),
      updateMany: vi.fn((args: { where: Row; data: Row }) => {
        order.push(`채움 ${String(args.where.id)}`);
        return Promise.resolve({ count: 1 });
      }),
    },
    lawMention: {
      deleteMany: vi.fn((_args: { where: Row }) => Promise.resolve({ count: 0 })),
      createMany: vi.fn(({ data }: { data: Row[] }) => Promise.resolve({ count: o.mentionCount ? o.mentionCount(data) : data.length })),
    },
  };
  const prisma = {
    law: { findMany: vi.fn(() => Promise.resolve([{ id: 'labor', lawName: '근로기준법', shortTitle: null }])) },
    article: {
      findMany: vi.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(where.id.in.filter((id) => id in contents).map((id) => ({ id, relatedLawNote: o.notes?.[id] ?? null }))),
      ),
      // 조문 하나 찾기가 앞 조문의 줄임말을 읽을 규정 — 없으면 줄임말 없이 훑는다
      findFirst: vi.fn((_args: { where: Row }) => Promise.resolve(null)),
    },
    // 오늘 시행 중인 판의 id(scan-version) — 조문마다 판 하나
    $queryRaw: vi.fn((sql: Prisma.Sql) => Promise.resolve(sql.values.filter((v): v is string => typeof v === 'string' && v in contents).map((id) => ({ id: `v:${id}` })))),
    articleVersion: {
      findMany: vi.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(where.id.in.map((id) => ({ id, articleId: id.slice(2), versionNum: 1, content: contents[id.slice(2)], repealedOn: null }))),
      ),
    },
    lawLink: { findMany: vi.fn((_args: { where: Row }) => Promise.resolve(o.links ?? [])) },
    lawMention: { findMany: vi.fn((_args: { where: Row }) => Promise.resolve([] as Row[])) },
    lawArticle: {
      findMany: vi.fn((_args: { where: { OR: Row[] } }) =>
        Promise.resolve((o.lawArticles ?? ['60//']).map((nodeKey) => ({ id: `labor:${nodeKey}`, lawId: 'labor', nodeKey }))),
      ),
    },
    // 두 번째 인자(트랜잭션 제한)는 호출 기록으로 본다
    $transaction: vi.fn((fn: (t: typeof tx) => Promise<unknown>, _opts?: { timeout?: number }) => fn(tx)),
  };
  const svc = new LawFindService(prisma as unknown as PrismaService);
  return { svc, prisma, tx, order };
}
