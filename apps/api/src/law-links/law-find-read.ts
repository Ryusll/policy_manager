import { breather } from '../common/breather';
import type { PrismaService } from '../common/prisma/prisma.service';
import { compactEvidence } from './evidence-version';
import { compileLawDictionary, type KnownAliases, type LawDictionary } from './law-citation-dict';
import { definesAlias, findLawCitations } from './law-citation-find';
import { type LawArticleIndex, resolveCitations } from './law-citation-resolve';
import { evidenceRemains } from './law-link-bulk-rules';
import { policyArticleRows } from './policy-articles';
import { scanVersionsOf } from './scan-version';

/**
 * 인용 찾기가 글을 읽는 길(T-165·T-166) — 등록 법령 사전, 같은 규정의 앞 조문이 정한 줄임말, 그리고 추천이 지금 글에서도 명시
 * 인용인지 다시 읽기. 여기 함수는 아무것도 쓰지 않는다.
 *
 * 추천을 만드는 길(`LawFindService`)과 한꺼번에 확정이 추천을 다시 재는 길이 같은 함수로 같은 글을 읽는다. 둘이 따로 읽으면 찾기는
 * 인용이 아니라고 하는 글에서 옛 추천이 명시 인용으로 확정된다(본문이 제4조에서 제4조의2 로 바뀐 경우 — 재검토에서 나온 사고).
 */

type Db = Pick<PrismaService, '$queryRaw' | 'article' | 'articleVersion' | 'law' | 'lawArticle'>;

/** 한 번에 읽는 조문 수 — 큰 규정의 본문을 한꺼번에 다 들고 있지 않게 */
const CHUNK = 100;

/** 등록 법령 사전 — 제명과 약칭. 법령은 회사 공용이라 경계가 없다. id 순으로 읽어 같은 이름의 법령이 늘 같은 순서로 나온다 */
export async function lawDictionaryOf(db: Pick<Db, 'law'>): Promise<LawDictionary> {
  const laws = await db.law.findMany({ select: { id: true, lawName: true, shortTitle: true }, orderBy: { id: 'asc' } });
  return compileLawDictionary(laws);
}

/**
 * 같은 규정의 앞 조문들이 정한 줄임말(T-166) — `stops` 의 조문마다, 그 조문을 읽기 바로 전까지 정해진 것. 사내 규정은 제2조에서
 * `근로기준법(이하 "법"이라 한다)` 로 정하고 뒤 조문에서 '법 제60조'라고 쓴다. 조문 글만 읽으면 그 인용을 놓친다.
 *
 * `order` 는 그 규정의 조문을 읽는 순서다(`policyArticleRows`). 마지막으로 멈출 조문의 앞까지만 읽고, 정의가 있는 조문만 훑는다
 * (대개 한두 개다). 다른 규정의 조문을 섞어 주지 않는다 — 규정마다 '법'이 가리키는 법령이 다르다. `order` 에 없는 조문은 결과에 없다
 */
export async function aliasesBefore(
  db: Pick<Db, '$queryRaw' | 'articleVersion'>,
  order: string[],
  stops: ReadonlySet<string>,
  dict: LawDictionary,
): Promise<Map<string, KnownAliases>> {
  const out = new Map<string, KnownAliases>();
  let last = -1;
  order.forEach((id, i) => {
    if (stops.has(id)) last = i;
  });
  if (last < 0) return out;
  let known: KnownAliases = new Map();
  const pause = breather();
  for (let i = 0; i < last; i += CHUNK) {
    const chunk = order.slice(i, Math.min(i + CHUNK, last));
    const versions = await scanVersionsOf(db, chunk);
    for (const id of chunk) {
      if (stops.has(id)) out.set(id, known);
      const content = versions.get(id)?.content;
      if (definesAlias(content)) known = findLawCitations([content], dict, known).aliases;
      await pause();
    }
  }
  out.set(order[last], known);
  return out;
}

/** 다시 잴 추천 연결 — 찾을 때 명시 인용이라고 적어 둔 것 */
export interface SuggestedCitation {
  id: string;
  articleId: string;
  lawArticleId: string;
  evidenceText: string | null;
}

/**
 * 지금 글에서도 명시 인용인 추천의 id(T-166). 추천은 찾을 때의 글로 만든 것이라, 그 뒤 조문이 개정돼도 명시 인용이라는 기록은 그대로
 * 남는다(다시 훑어도 이미 있는 연결은 고쳐 쓰지 않는다). 그런 추천이 사람 눈을 거치지 않고 확정돼 개정 후보의 입력이 되지 않게 두
 * 가지를 함께 본다.
 *
 * 1. 근거 문구가 지금 읽는 글에 그대로 있다(`evidenceRemains`) — 확정된 연결이 들고 가는 문구다.
 * 2. 그 글을 다시 훑으면 같은 법령조항이 명시 인용으로 나온다. 글자가 들어 있는지만 보면 '○○법 제4조'는 '○○법 제4조의2에 따른다'
 *    에도, 이름과 조 번호 사이에 줄이 바뀐 글에도, '…는 적용하지 아니한다'로 바뀐 글에도 들어 있다.
 *
 * 읽는 글과 읽는 법은 찾기와 같다 — 오늘 시행 중인 판(없으면 가장 최근 판)의 본문과 관련 법령 메모, 같은 사전, 같은 규정의 앞
 * 조문이 정한 줄임말. 연결은 `ourLinks` 로 읽은 것만 받는다(조문도 이 회사의 것이다). 법령조항은 연결이 가리키는 것만 읽는다 —
 * 명시 인용은 조 번호 하나라 그것으로 충분하다. 법령에서 사라진 조항(T-124)이라고 빼지 않는다 — 여기서 재는 것은 회사의 글이
 * 바뀌었는가이지 법령이 바뀌었는가가 아니다(사라진 조항을 그대로 인용하는 조문은 그 변경의 개정 후보가 필요한 조문이다)
 */
export async function stillExplicit(db: Db, tenantId: string, links: SuggestedCitation[]): Promise<Set<string>> {
  const kept = new Set<string>();
  if (!links.length) return kept;
  const byArticle = new Map<string, SuggestedCitation[]>();
  for (const l of links) byArticle.set(l.articleId, [...(byArticle.get(l.articleId) ?? []), l]);
  const articleIds = [...byArticle.keys()];
  const [versions, articles] = await Promise.all([
    scanVersionsOf(db, articleIds),
    db.article.findMany({
      where: { id: { in: articleIds }, chapter: { policy: { tenantId } } },
      select: { id: true, relatedLawNote: true, chapter: { select: { policyId: true } } },
    }),
  ]);

  // 근거 문구가 사라진 추천은 글을 다시 훑을 것도 없다 — 남은 것이 있는 조문만 읽는다
  const toRead: { id: string; texts: (string | null | undefined)[]; links: SuggestedCitation[] }[] = [];
  const stopsByPolicy = new Map<string, Set<string>>();
  for (const a of articles) {
    const texts = [versions.get(a.id)?.content, a.relatedLawNote];
    const compact = texts.flatMap((text) => (text ? [compactEvidence(text)] : []));
    const remaining = (byArticle.get(a.id) ?? []).filter((l) => evidenceRemains(l.evidenceText, compact));
    if (!remaining.length) continue;
    toRead.push({ id: a.id, texts, links: remaining });
    const policyId = a.chapter.policyId;
    stopsByPolicy.set(policyId, (stopsByPolicy.get(policyId) ?? new Set()).add(a.id));
  }
  if (!toRead.length) return kept;

  const [dict, lawArticles] = await Promise.all([
    lawDictionaryOf(db),
    db.lawArticle.findMany({
      where: { id: { in: [...new Set(toRead.flatMap((a) => a.links.map((l) => l.lawArticleId)))] } },
      select: { id: true, lawId: true, nodeKey: true },
    }),
  ]);
  const index: LawArticleIndex = new Map();
  for (const la of lawArticles) index.set(la.lawId, (index.get(la.lawId) ?? new Map<string, string>()).set(la.nodeKey, la.id));
  const known = new Map<string, KnownAliases>();
  for (const [policyId, stops] of stopsByPolicy) {
    const order = (await policyArticleRows(db, tenantId, policyId)).map((a) => a.id);
    for (const [id, aliases] of await aliasesBefore(db, order, stops, dict)) known.set(id, aliases);
  }

  const pause = breather();
  for (const a of toRead) {
    const found = findLawCitations(a.texts, dict, known.get(a.id));
    const explicit = new Set(resolveCitations(found.groups, index).citations.flatMap((c) => (c.detail.explicit ? [c.lawArticleId] : [])));
    for (const l of a.links) if (explicit.has(l.lawArticleId)) kept.add(l.id);
    await pause();
  }
  return kept;
}
