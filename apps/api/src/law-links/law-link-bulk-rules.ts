import type { Prisma } from '@prisma/client';
import { formatArticleRowHeading } from '../common/article-label';
import { searchableEvidence } from './evidence-version';

/**
 * 규정 단위 찾기·한꺼번에 확정의 규칙(T-166, SRS LAW-26) — DB 를 모르는 순수 함수.
 *
 * 한꺼번에 확정할 수 있는 것은 '명시 인용'뿐이다 — 근거 문장에 법령 이름과 조 번호가 그대로 적힌 추천(`suggestDetail.explicit`).
 * 같은 법·줄임말·열거·범위·부정문으로 찾은 추천은 찾기가 틀렸을 수 있어 하나씩 보고 확정한다. 확정된 연결은 개정 후보의 입력이라
 * (ADR-0021) 화면이 무엇을 보내든 서버가 다시 거른다. 찾을 때 명시 인용이었어도 지금 글에서는 아니면(조문이 그 뒤 개정됐다) 명시
 * 인용으로 치지 않는다 — 근거 문구가 글에 남아 있고(`evidenceRemains`), 그 글을 다시 훑어도 같은 법령조항이 명시 인용으로 나와야
 * 한다(law-find-read 의 `stillExplicit`).
 */

/** 한 번에 확정하는 연결 수 */
export const BULK_CONFIRM_MAX = 200;
/**
 * 규정 단위 찾기가 한 요청에 훑는 조문 행 수 — 규정의 조문을 모두 훑는다(뒤쪽 조문을 훑을 다른 길이 없다). 행이 이보다 많은 규정만
 * 앞에서부터 이만큼 훑고 `truncated` 로 알린다 — 한 요청이 끝없이 길어지지 않게. 항·호 행까지 세도 이만한 규정은 드물다
 */
export const POLICY_SCAN_MAX_ARTICLES = 3_000;
/** 추천 목록에 싣는 줄 수 — 넘으면 조문 순서로 앞에서부터 이만큼만 싣고 `truncated` 로 알린다 */
export const SUGGESTION_MAX_ROWS = 500;

/** 찾기가 명시 인용이라고 적어 둔 추천인가 — 값이 없거나(이 기능 전에 만든 추천) 모양이 다르면 아니다 */
export function isExplicit(suggestDetail: unknown): boolean {
  return (
    typeof suggestDetail === 'object' && suggestDetail !== null && !Array.isArray(suggestDetail) && (suggestDetail as { explicit?: unknown }).explicit === true
  );
}

export interface BulkLinkState {
  id: string;
  confirmState: string;
  suggestDetail: unknown;
  /**
   * 지금 찾기가 읽는 글에서는 명시 인용이 아니다 — 근거 문구가 사라졌거나, 글을 다시 훑으면 같은 법령조항이 명시 인용으로 나오지
   * 않는다(`stillExplicit`). 찾을 때 명시 인용이었어도 한꺼번에 확정하지 않는다
   */
  staleNow?: boolean;
}

/**
 * 근거 문구가 지금 찾기가 읽는 글에 그대로 남아 있는가. `compactTexts` 는 그 조문에서 찾기가 읽는 글(훑는 판의 본문, 관련 법령 메모)
 * 에서 공백을 지운 것이다 — 원천 판을 고르는 기준과 같이 공백을 무시하고 포함을 잰다(evidence-version). 근거 문구가 없거나 너무 짧아
 * 잴 수 없으면 남아 있지 않은 것으로 본다(찾기가 쓴 명시 인용의 근거 문구는 법령 이름과 조 번호를 담아 늘 그보다 길다).
 *
 * 글자가 들어 있다는 것만으로는 명시 인용이 아니다 — '○○법 제4조'는 '○○법 제4조의2에 따른다'에도 들어 있다. 그 글이 지금도 같은
 * 조항을 인용하는지는 찾기를 다시 돌려 본다(`stillExplicit` 이 이 함수와 함께 잰다)
 */
export function evidenceRemains(evidenceText: string | null | undefined, compactTexts: string[]): boolean {
  const evidence = searchableEvidence(evidenceText);
  return evidence !== null && compactTexts.some((text) => text.includes(evidence));
}

/** 건너뛴 까닭별 수(계약 5절) — notFound 에는 다른 회사의 연결도 센다(있는지조차 알리지 않는다) */
export interface BulkSkipped {
  notExplicit: number;
  notSuggested: number;
  notFound: number;
}

export interface BulkClassified {
  /** 한꺼번에 확정할 연결 id — 요청에 적힌 순서, 같은 id 는 한 번만 */
  confirmable: string[];
  skippedDetail: BulkSkipped;
}

/**
 * 요청의 연결 id 를 가른다. `rows` 는 이 회사의 연결만 읽은 것이다 — 거기 없는 id 는 없는 연결이다.
 * 이미 확정·반려한 연결을 명시 인용 여부보다 먼저 본다(사람이 이미 정한 것이다). 지금 글에서는 명시 인용이 아닌 추천은 명시 인용이
 * 아닌 것과 같이 센다(`notExplicit` — 하나씩 보고 확정한다)
 */
export function classifyBulk(linkIds: string[], rows: BulkLinkState[]): BulkClassified {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const confirmable: string[] = [];
  const skippedDetail: BulkSkipped = { notExplicit: 0, notSuggested: 0, notFound: 0 };
  for (const id of new Set(linkIds)) {
    const row = byId.get(id);
    if (!row) skippedDetail.notFound += 1;
    else if (row.confirmState !== 'suggested') skippedDetail.notSuggested += 1;
    else if (!isExplicit(row.suggestDetail) || row.staleNow) skippedDetail.notExplicit += 1;
    else confirmable.push(id);
  }
  return { confirmable, skippedDetail };
}

export const skippedTotal = (d: BulkSkipped): number => d.notExplicit + d.notSuggested + d.notFound;

/** 추천 목록 한 줄(계약 3절 `SuggestedLinkRow`) */
export interface SuggestedLinkRow {
  id: string;
  articleId: string;
  /** "제12조(휴가)" — 화면에 그대로 쓴다 */
  articleLabel: string;
  /** 규정 안 순서(1부터) */
  articleOrder: number;
  lawId: string;
  lawName: string;
  lawArticleId: string;
  lawArticleLabel: string;
  evidenceText: string | null;
  relationType: string;
  scope: string | null;
  confidence: number | null;
  suggestSource: string | null;
  suggestDetail: Prisma.JsonValue | null;
  explicit: boolean;
  /** 이번 호출이 만든 연결인가 */
  isNew: boolean;
}

/** 목록 조회가 읽는 연결 한 줄 — `SUGGESTION_SELECT`(law-links-policy.service) 의 모양 */
export interface SuggestedLinkSource {
  id: string;
  articleId: string;
  lawArticleId: string;
  evidenceText: string | null;
  relationType: string;
  scope: string | null;
  confidence: number | null;
  suggestSource: string | null;
  suggestDetail: Prisma.JsonValue | null;
  article: { number: number; branchNumber: number | null; clauseNumber: number | null; itemNumber: number | null; title: string };
  lawArticle: { label: string; law: { id: string; lawName: string } };
}

export function presentSuggestion(link: SuggestedLinkSource, articleOrder: number, isNew: boolean): SuggestedLinkRow {
  return {
    id: link.id,
    articleId: link.articleId,
    articleLabel: formatArticleRowHeading(link.article),
    articleOrder,
    lawId: link.lawArticle.law.id,
    lawName: link.lawArticle.law.lawName,
    lawArticleId: link.lawArticleId,
    lawArticleLabel: link.lawArticle.label,
    evidenceText: link.evidenceText,
    relationType: link.relationType,
    scope: link.scope,
    confidence: link.confidence,
    suggestSource: link.suggestSource,
    suggestDetail: link.suggestDetail,
    explicit: isExplicit(link.suggestDetail),
    isNew,
  };
}
