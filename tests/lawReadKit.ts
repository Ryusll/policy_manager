import { vi } from 'vitest';
import type { Prisma } from '@prisma/client';

/**
 * 인용 찾기가 글을 읽는 길(law-find-read)의 가짜 DB — 한꺼번에 확정(T-166) 단위 시험이 함께 쓴다.
 * 법령조항 id 는 '법령 id:nodeKey' 꼴로 적는다(`labor:60//`) — 가짜 DB 가 그 id 에서 법령과 조 번호를 읽는다.
 */

/** 조문이 지금 가진 글 — 시행 중인 판의 본문(`current`), 시행 중인 판이 없을 때의 가장 최근 판(`latest`), 관련 법령 메모(`note`) */
export type ArticleTexts = Record<string, { current?: string; latest?: string; note?: string | null }>;

export interface ReadWorld {
  texts: ArticleTexts;
  /** 규정 id → 조문 id(읽는 순서). 주지 않으면 `texts` 의 조문이 적힌 순서대로 규정 `p1` 하나에 든다 */
  policies?: Record<string, string[]>;
  laws?: { id: string; lawName: string; shortTitle?: string | null }[];
}

export const READ_LAWS = [
  { id: 'labor', lawName: '근로기준법', shortTitle: null },
  { id: 'commerce', lawName: '상법', shortTitle: null },
  { id: 'civil', lawName: '민법', shortTitle: null },
];

interface ArticleQuery {
  where: { id?: { in: string[] }; chapter?: { policyId?: string; policy?: { tenantId?: string } } };
}

export function fakeReadDb(world: ReadWorld) {
  const { texts } = world;
  const policies = world.policies ?? { p1: Object.keys(texts) };
  const policyOf = (articleId: string) => Object.keys(policies).find((p) => policies[p].includes(articleId)) ?? 'p1';
  const versionId = (articleId: string, basis: 'current' | 'latest') => `${basis}:${articleId}`;
  return {
    law: { findMany: vi.fn((_args: unknown) => Promise.resolve(world.laws ?? READ_LAWS)) },
    lawArticle: {
      findMany: vi.fn((args: { where: { id: { in: string[] } } }) =>
        Promise.resolve(
          args.where.id.in.map((id) => {
            const [lawId, nodeKey] = id.split(':');
            return { id, lawId, nodeKey };
          }),
        ),
      ),
    },
    article: {
      // 조문 id 로 묻는 것은 다시 잴 조문(메모·규정), 규정 id 로 묻는 것은 그 규정의 조문 순서(policyArticleRows)
      findMany: vi.fn((args: ArticleQuery) => {
        if (args.where.id) {
          return Promise.resolve(args.where.id.in.map((id) => ({ id, relatedLawNote: texts[id]?.note ?? null, chapter: { policyId: policyOf(id) } })));
        }
        const ids = policies[args.where.chapter?.policyId ?? ''] ?? [];
        return Promise.resolve(ids.map((id, i) => ({ id, number: i + 1, branchNumber: null, clauseNumber: null, itemNumber: null, title: '' })));
      }),
    },
    // 훑는 판(scan-version) — 시행 중인 판을 먼저 묻고(status IN …), 없는 조문만 가장 최근 판을 묻는다
    $queryRaw: vi.fn((sql: Prisma.Sql) => {
      const basis = sql.sql.includes('status IN') ? 'current' : 'latest';
      const asked = sql.values.filter((v): v is string => typeof v === 'string');
      return Promise.resolve(asked.filter((id) => texts[id]?.[basis] !== undefined).map((id) => ({ id: versionId(id, basis) })));
    }),
    articleVersion: {
      findMany: vi.fn((args: { where: { id: { in: string[] } } }) =>
        Promise.resolve(
          args.where.id.in.map((id) => {
            const [basis, articleId] = id.split(':') as ['current' | 'latest', string];
            return { id, articleId, versionNum: basis === 'current' ? 1 : 2, content: texts[articleId]?.[basis] ?? '', repealedOn: null };
          }),
        ),
      ),
    },
  };
}
