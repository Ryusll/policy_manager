import type { Prisma } from '@prisma/client';
import { ourLinks } from '../law-links/our-links';
import { tenantKeyword, tenantLaw, type TenantRules } from './regulatory-match-rules';

type Db = Pick<Prisma.TransactionClient, 'lawLink' | 'lawMention' | 'law' | 'regulatoryWatchKeyword'>;

/** 맞추기에 쓰는 연결 — 확정과 추천. 반려한 연결은 그 회사가 '아니다'라고 판단한 것이라 뺀다(SRS LAW-33) */
const MATCH_LINK_STATES = ['confirmed', 'suggested'] as const;

/**
 * 회사별 맞추기 규칙을 읽는다 (T-242) — 연결·언급한 등록 법령과 관심 키워드. `only` 를 주면 그 회사만.
 *
 * 맞추기 한 번에 한 번만 부른다: 변경 기록마다 다시 읽지 않고 메모리에서 맞춘다(쿼리 수가 회사 수 × 변경 기록 수로 불지 않게).
 * `only` 없이 부르면 회사 경계를 넘는 조회다 — 사용자에게 돌려주지 않는 시스템 처리이고, 결과는 회사 id 로 나눠 그 회사의
 * 검토 항목에만 쓴다. 연결·언급은 회사마다 그 회사 조건으로 다시 읽는다: 연결의 회사와 연결이 가리키는 조문의 실제 소속이
 * 둘 다 그 회사인 것만 센다(`ourLinks`, T-148 — 잘못 들어간 행으로 다른 회사의 법령이 섞이지 않게). 언급도 같은 조건이다
 */
export async function loadTenantRules(db: Db, only?: string): Promise<Map<string, TenantRules>> {
  const scope = only ? { tenantId: only } : {};
  const linkTenants = await db.lawLink.groupBy({ by: ['tenantId'], where: { ...scope, confirmState: { in: [...MATCH_LINK_STATES] } } });
  const mentionTenants = await db.lawMention.groupBy({ by: ['tenantId'], where: scope });
  const keywords = await db.regulatoryWatchKeyword.findMany({
    where: scope,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { tenantId: true, keyword: true },
  });

  // 회사 → 법령 id → 연결 수·언급 조문 수
  const counts = new Map<string, Map<string, { links: number; mentions: number }>>();
  const lawIds = new Set<string>();
  const bump = (tenantId: string, lawId: string, key: 'links' | 'mentions') => {
    let byLaw = counts.get(tenantId);
    if (!byLaw) counts.set(tenantId, (byLaw = new Map()));
    let c = byLaw.get(lawId);
    if (!c) byLaw.set(lawId, (c = { links: 0, mentions: 0 }));
    c[key] += 1;
    lawIds.add(lawId);
  };
  for (const tenantId of new Set([...linkTenants, ...mentionTenants].map((t) => t.tenantId))) {
    const links = await db.lawLink.findMany({
      where: ourLinks(tenantId, { confirmState: { in: [...MATCH_LINK_STATES] } }),
      select: { lawArticle: { select: { lawId: true } } },
    });
    for (const l of links) bump(tenantId, l.lawArticle.lawId, 'links');
    const mentions = await db.lawMention.findMany({
      where: { tenantId, article: { chapter: { policy: { tenantId } } } },
      select: { lawId: true },
    });
    for (const m of mentions) bump(tenantId, m.lawId, 'mentions');
  }

  const laws = lawIds.size
    ? await db.law.findMany({ where: { id: { in: [...lawIds] } }, select: { id: true, lawName: true, externalLawId: true } })
    : [];
  const lawById = new Map(laws.map((l) => [l.id, l]));

  const rules = new Map<string, TenantRules>();
  const of = (tenantId: string) => {
    let r = rules.get(tenantId);
    if (!r) rules.set(tenantId, (r = { laws: [], keywords: [] }));
    return r;
  };
  for (const [tenantId, byLaw] of counts) {
    for (const [lawId, c] of byLaw) {
      const law = lawById.get(lawId);
      if (law) of(tenantId).laws.push(tenantLaw(law, c.links, c.mentions));
    }
  }
  for (const k of keywords) of(k.tenantId).keywords.push(tenantKeyword(k.keyword));
  return rules;
}
