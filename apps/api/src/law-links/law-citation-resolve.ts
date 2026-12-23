import type { FoundRelation } from './law-citation-context';
import type { CitationVia } from './law-citation-dict';
import type { FoundGroup } from './law-citation-find';
import { expandRangeIn, type RangeIndex, rangeIndexOf, refNodeKey, type RefRule } from './law-citation-refs';

/**
 * 찾은 인용을 법령조항에 잇기(T-165, SRS LAW-25) — 조 번호를 그 법령에 실제 있는 조항으로 바꾸고, 추천 연결에 적을 값
 * (관계 유형·신뢰도·`suggestDetail`)을 정한다. DB 를 모르는 순수 함수다.
 */

/** `law_links.suggest_detail` — 계약(T-166) 그대로 */
export interface SuggestDetail {
  /** 조 하나 / 범위 / 열거 */
  rule: RefRule;
  /** 제명 / 약칭 / '(이하 "법"이라 한다)' 줄임 / 같은 법·동법 */
  via: CitationVia;
  /** 제명·약칭이 조 번호 바로 앞에 적혀 있고 부정문이 아니다 — 한꺼번에 확정할 수 있다 */
  explicit: boolean;
  negated?: boolean;
  /** 같은 규정의 앞 조문에서 정한 줄임말로 이었다(T-166) — 그럴 때만 싣는다 */
  carried?: boolean;
}

export interface ResolvedCitation {
  lawId: string;
  lawArticleId: string;
  relationType: FoundRelation;
  confidence: number;
  evidenceText: string;
  detail: SuggestDetail;
}

/** 법령 id → (nodeKey → 법령조항 id). 법령에서 사라진 조항은 싣지 않는다 — 추천하지 않는다(T-124). 만든 뒤에는 바꾸지 않는다 */
export type LawArticleIndex = Map<string, Map<string, string>>;

/** 범위를 펼 때 쓰는 줄 세운 조항 — 법령의 조항 표마다 한 번만 만든다(표가 사라지면 함께 사라진다) */
const rangeIndexes = new WeakMap<Map<string, string>, RangeIndex>();
function rangeIndexFor(articles: Map<string, string>): RangeIndex {
  let index = rangeIndexes.get(articles);
  if (!index) rangeIndexes.set(articles, (index = rangeIndexOf(articles.keys())));
  return index;
}

/** 제명·약칭 바로 뒤의 조 하나 — 지금까지의 값 */
const CONFIDENCE_BASE = 0.9;
/** 같은 법·동법·줄임말 — 어느 법령인지를 앞 문맥에서 풀었다 */
const CONFIDENCE_POINTED = 0.8;
/** 열거·범위로 이어진 번호 — 회사 규정의 조 번호일 수도 있다('근로기준법 제60조와 제23조') */
const CONFIDENCE_SPREAD = 0.7;
const NEGATED_PENALTY = 0.3;
/** 앞 조문에서 넘어온 줄임말 — 정의와 인용이 다른 조문에 있어 조문 안 줄임말보다 덜 확실하다 */
const CARRIED_PENALTY = 0.1;

function confidenceOf(rule: RefRule, via: CitationVia, negated: boolean, carried: boolean): number {
  const base = rule !== 'article' ? CONFIDENCE_SPREAD : via === 'same' || via === 'alias' ? CONFIDENCE_POINTED : CONFIDENCE_BASE;
  return Math.round((base - (negated ? NEGATED_PENALTY : 0) - (carried ? CARRIED_PENALTY : 0)) * 100) / 100;
}

/**
 * 같은 법령조항을 두 번 인용했으면 남길 쪽 — 한꺼번에 확정할 수 있는 것, 그다음 신뢰도가 높은 것, 같으면 먼저 나온 것. 옛 추천의 근거
 * 채우기(T-249)도 저장된 근거 문구와 맞는 인용이 여럿이면 이 순서로 고른다
 */
export const citationRank = (c: ResolvedCitation) => (c.detail.explicit ? 10 : 0) + c.confidence;

/**
 * `citations` 는 법령조항마다 하나(새 추천에 쓴다), `all` 은 찾은 차례대로 모두 — 같은 조항을 본문과 관련 법령 메모에서 다른 꼴로 인용했을 때
 * 옛 추천의 근거 채우기(T-249)가 저장된 근거 문구와 맞는 쪽을 고른다
 */
export function resolveCitations(groups: FoundGroup[], index: LawArticleIndex): { citations: ResolvedCitation[]; all: ResolvedCitation[]; scanned: number } {
  const best = new Map<string, ResolvedCitation>();
  const all: ResolvedCitation[] = [];
  let scanned = 0;
  for (const group of groups) {
    const { relationType, negated } = group.context;
    const hits = group.target.kind === 'registered' ? group.target.hits : [];
    for (const found of group.refs) {
      // 범위는 펼친 조항 수만큼 센다. 미등록 법령·없는 조항도 본문이 인용한 것이라 한 건으로 센다
      let spread = 1;
      for (const hit of hits) {
        const articles = index.get(hit.law.id);
        if (!articles) continue;
        // 범위의 끝 번호는 시작 다음부터 끝까지를 편다(시작 번호는 따로 한 건으로 나와 있다). 펴지 못하면 끝 번호만 잇는다
        const expanded = found.rule === 'range' && found.from ? expandRangeIn(rangeIndexFor(articles), found.from, found.ref) : [];
        spread = Math.max(spread, expanded.length);
        for (const nodeKey of expanded.length ? expanded : [refNodeKey(found.ref)]) {
          const lawArticleId = articles.get(nodeKey);
          if (!lawArticleId) continue;
          const carried = !!hit.carried;
          const explicit = found.rule === 'article' && (hit.via === 'name' || hit.via === 'abbr') && !negated && !carried;
          const next: ResolvedCitation = {
            lawId: hit.law.id,
            lawArticleId,
            relationType,
            confidence: confidenceOf(found.rule, hit.via, negated, carried),
            evidenceText: found.evidenceText,
            detail: { rule: found.rule, via: hit.via, explicit, ...(negated ? { negated: true } : {}), ...(carried ? { carried: true } : {}) },
          };
          all.push(next);
          const prev = best.get(lawArticleId);
          if (!prev || citationRank(next) > citationRank(prev)) best.set(lawArticleId, next);
        }
      }
      scanned += spread;
    }
  }
  return { citations: [...best.values()], all, scanned };
}
