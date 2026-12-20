import { Prisma } from '@prisma/client';
import { lockLawLinkRows } from '../common/row-locks';
import { searchableEvidence } from './evidence-version';
import { citationRank, type ResolvedCitation, type SuggestDetail } from './law-citation-resolve';

/**
 * 옛 추천의 근거 채우기(T-249) — 고르는 순수 함수와, 조문·판을 잡은 트랜잭션 안에서 쓰는 함수.
 *
 * 마이그레이션 `20261219231000_law_link_suggest_source` 는 반영 전 추천에 출처(`pattern`)만 적고 근거(`suggest_detail`)는 비워 두었다.
 * 근거가 비면 한꺼번에 확정이 명시 인용으로 치지 않는데, 찾기는 이미 있는 연결을 다시 만들지 않으니 근거가 영영 비어 있게 된다. 그래서
 * 찾기가 같은 (조문, 법령조항) 인용을 다시 찾으면 그 행의 근거만 채운다 — 화면의 찾기와 배포 뒤 일괄 찾기(CLI)가 같은 길로 지난다.
 * 사람이 이미 정한 것은 건드리지 않는다: 확정·반려한 연결, 사람이 만든 연결(`person`), 출처가 빈 연결, 근거가 이미 있는 연결. 채우는
 * 행도 근거 문구·관계 유형·적용 범위·신뢰도는 그대로 둔다 — 추천 상태에서 사람이 고쳤을 수 있다.
 */

/** 찾기가 읽는 이 조문의 연결 — 새로 만들지(`lawArticleId`)와 근거를 채울지를 가르는 칸 */
export const SCAN_LINK_SELECT = {
  id: true,
  articleId: true,
  lawArticleId: true,
  confirmState: true,
  suggestSource: true,
  suggestDetail: true,
  evidenceText: true,
} satisfies Prisma.LawLinkSelect;

export interface ScanLink {
  id: string;
  articleId: string;
  lawArticleId: string;
  confirmState: string;
  suggestSource: string | null;
  suggestDetail: Prisma.JsonValue | null;
  evidenceText: string | null;
}

export interface DetailFill {
  id: string;
  /** 연결의 조문 — 쓸 때 잡은 조문의 연결만 남기고 조건으로도 건다 */
  articleId: string;
  /** 고를 때 견준 근거 문구 — 쓸 때 조건으로 다시 건다 */
  evidenceText: string;
  detail: SuggestDetail;
}

/** 근거를 채울 수 있는 옛 추천 — 추천 상태이고, 글자 패턴이 만들었고, 근거가 비었다 */
const isBareSuggestion = (l: ScanLink) => l.confirmState === 'suggested' && l.suggestSource === 'pattern' && l.suggestDetail === null;

/**
 * 저장된 근거 문구와 이번에 찾은 근거 문구가 같은 인용을 가리키는가 — 공백을 지우고 한쪽이 다른 쪽을 담으면 그렇다. 옛 찾기(T-101)는
 * '법령명 제N조' 조각을, 지금 찾기는 법령 이름부터 조 번호까지를 근거 문구로 쓴다. 담지 않으면(사람이 근거 문구를 고쳐 썼다) 채우지
 * 않는다 — 명시 인용이라는 값이 저장된 근거 문구와 어긋나면 안 된다. 짧아 잴 수 없는 문구도 채우지 않는다
 */
function sameEvidence(stored: string, found: string): boolean {
  const a = searchableEvidence(stored);
  const b = searchableEvidence(found);
  return a !== null && b !== null && (a.includes(b) || b.includes(a));
}

const byId = (a: DetailFill, b: DetailFill) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * 이번 훑기의 인용으로 근거를 채울 옛 추천 — 한 조문의 연결과, 그 조문에서 찾은 인용을 모두(법령조항마다 하나로 줄이기 전) 받는다. 옛 찾기
 * (T-101)는 관련 법령 메모를 본문보다 먼저 읽어 메모의 조각을 근거 문구로 저장했고, 지금 찾기는 본문의 인용을 먼저 고른다 — 두 곳의 꼴이
 * 다르면(「」 한쪽에만) 하나로 줄인 인용과는 맞지 않는다. 그래서 같은 조항의 인용 가운데 저장된 근거 문구와 맞는 것을 고르고, 여럿이면 찾기가
 * 새 추천을 고르는 순서(`citationRank`)를 따른다. 연결 id 순(잡는 순서와 같다)
 */
export function detailFills(links: ScanLink[], citations: ResolvedCitation[]): DetailFill[] {
  const fills: DetailFill[] = [];
  for (const link of links) {
    const stored = link.evidenceText;
    if (!isBareSuggestion(link) || stored === null) continue;
    let match: ResolvedCitation | null = null;
    for (const c of citations) {
      if (c.lawArticleId !== link.lawArticleId || !sameEvidence(stored, c.evidenceText)) continue;
      if (!match || citationRank(c) > citationRank(match)) match = c;
    }
    if (match) fills.push({ id: link.id, articleId: link.articleId, evidenceText: stored, detail: { ...match.detail } });
  }
  return fills.sort(byId);
}

/**
 * 근거를 채운다 — 조문(`articleId`)과 그 판을 잡은 트랜잭션 안에서 부른다(순서는 조문 → 판 → 연결, row-locks). 잡은 조문의 연결만 남긴다 —
 * 다른 조문의 연결을 그 조문의 잠금 없이 잡으면 잠금 순서가 깨지고, 그 조문의 지금 본문에 없는 인용으로 근거를 채우게 된다(부르는 쪽이
 * 이미 거르지만 한 겹 더). 연결을 id 순으로 잡고, 잡은 뒤에도 고를 때와 같은 행(이 조문·추천·pattern·근거 빔·같은 근거 문구)만 고친다 —
 * 그 사이 사람이 확정·반려했거나 근거 문구를 고쳤거나 다른 찾기가 먼저 채웠으면 건너뛴다. 실제로 고친 행 수를 돌려준다(겹쳐 돌아도 두 번
 * 세지 않는다). 다른 회사의 행은 조건(`tenantId`)에서 빠진다
 */
export async function fillSuggestDetails(tx: Prisma.TransactionClient, tenantId: string, articleId: string, fills: DetailFill[]): Promise<number> {
  const own = fills.filter((f) => f.articleId === articleId);
  if (!own.length) return 0;
  await lockLawLinkRows(tx, own.map((f) => f.id));
  // 고른 것은 잡기 전에 읽은 값이다 — 고를 때의 조건을 다시 걸어, 잡기를 기다리는 사이 커밋된 확정·반려·근거 문구 고치기를 덮지 않는다
  let filled = 0;
  for (const f of own) {
    const { count } = await tx.lawLink.updateMany({
      where: {
        id: f.id,
        articleId,
        tenantId,
        confirmState: 'suggested',
        suggestSource: 'pattern',
        suggestDetail: { equals: Prisma.AnyNull },
        evidenceText: f.evidenceText,
      },
      data: { suggestDetail: { ...f.detail } },
    });
    filled += count;
  }
  return filled;
}
