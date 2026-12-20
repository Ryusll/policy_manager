import type { QueryClient } from '@tanstack/react-query';
import { invalidateAmendmentCounts } from './amendmentSummary';
import client from './client';
import type { LawLink, LawRelationType } from './lawLinks';

/**
 * 법령 인용 찾기·한꺼번에 확정 (T-166, SRS LAW-26)과 찾기 응답에 더해진 값(T-165·T-156).
 * 모든 경로는 관리자·편집자 전용이다(열람자 403) — 화면도 관리자·편집자에게만 연다.
 *
 * 한꺼번에 확정할 수 있는지는 서버가 찾을 때 적어 둔 `explicit` 만 본다. 화면은 근거 문구를 다시 읽어 판정하지 않는다
 * (자동 확정을 하지 않는다는 결정 ADR-0021 — 명시 인용만 사람이 한 번에 확정한다).
 */

/** 추천 출처 — 자동 찾기(글자 패턴) · 사람이 직접 만든 연결 · AI(아직 쓰지 않는다) */
export type SuggestSource = 'pattern' | 'person' | 'ai';
/** 확정 방식 — 하나씩 · 한꺼번에 */
export type ConfirmMethod = 'single' | 'bulk';

/** 자동 찾기가 인용을 어떻게 찾았는가 */
export type SuggestDetail = {
  /** 조 하나 · 범위(제10조부터 제12조까지) · 열거(제3조, 제5조 및 제7조) */
  rule: 'article' | 'range' | 'list';
  /** 제명 그대로 · 약칭 · '(이하 "법"이라 한다)' 같은 줄임 · 같은 법·동법 */
  via: 'name' | 'abbr' | 'alias' | 'same';
  /** 제명이나 약칭이 조 번호 바로 앞에 적혀 있고 부정문이 아니다 — 한꺼번에 확정할 수 있다 */
  explicit: boolean;
  /** '적용하지 아니한다'·'…에도 불구하고' 같은 부정·배제 문맥 */
  negated?: boolean;
};

/** 자동 찾기가 읽은 사내 조문 버전 — current: 시행 중인 버전, latest: 시행 중인 버전이 없어 가장 최근 버전 */
export type ScannedVersion = { id: string; versionNum: number; basis: 'current' | 'latest' };

/** 조 번호 없이 법령만 언급한 문장('근로기준법에 준하여') — 연결이 아니다. 그 법령이 개정되면 확인 알림의 대상이 된다 */
export type LawMention = { lawId: string; lawName: string; evidenceText: string | null };

/** 본문이 인용했지만 등록되지 않은 법령 */
export type UnregisteredLaw = { name: string; count: number };

/** 조문 하나 찾기(`POST /law-links/suggest`)의 응답 — 뒤 세 값은 T-165·T-156 이 더했다(그 전 서버는 싣지 않는다) */
export type ArticleSuggestResult = {
  created: LawLink[];
  /** 찾은 조 단위 인용 수 */
  scanned: number;
  /** 읽을 버전이 없으면 null */
  scannedVersion?: ScannedVersion | null;
  mentions?: LawMention[];
  unregistered?: UnregisteredLaw[];
};

/** 확정 전(추천) 연결 한 줄 — 규정 전체 찾기 창의 목록 */
export type SuggestedLinkRow = {
  id: string;
  articleId: string;
  /** 조 번호와 제목 — 서버가 만든 표기를 그대로 쓴다 */
  articleLabel: string;
  /** 규정 안 순서 */
  articleOrder: number;
  lawId: string;
  lawName: string;
  lawArticleId: string;
  lawArticleLabel: string;
  evidenceText: string | null;
  relationType: LawRelationType;
  scope: string | null;
  confidence: number | null;
  suggestSource: SuggestSource | null;
  suggestDetail: SuggestDetail | null;
  /** suggestDetail.explicit 을 꺼낸 값(없으면 false) */
  explicit: boolean;
  /** 이번 찾기가 만든 연결인가 */
  isNew: boolean;
};

/** 규정 전체 찾기(`POST /law-links/suggest-policy`)의 응답 */
export type PolicySuggestResult = {
  policyId: string;
  /** 읽은 조문 수 */
  articles: number;
  /** 새로 만든 추천 연결 수 */
  created: number;
  /** 찾은 조 단위 인용 수 */
  scanned: number;
  /** 법령 단위 언급이 있는 조문·법령 쌍의 수 */
  mentions: number;
  unregistered: UnregisteredLaw[];
  /** 이 규정의 확정 전 연결 — 방금 만든 것과 전부터 있던 것(반려는 뺀다). 많으면 조문 순서로 앞부분만 온다 */
  suggestions: SuggestedLinkRow[];
  /** 추천이 많아 목록을 앞부분만 실었거나, 조문이 아주 많은 규정이라 끝까지 읽지 못했다 */
  truncated: boolean;
};

/**
 * 확정 전 목록만 받은 응답(`GET /law-links/suggested`). truncated 는 목록을 앞부분만 실었다는 뜻이다 — 이 칸을 싣기 전의 서버와
 * 찾기가 넣어 준 목록(`scanPolicyLinks`)에는 없다. 없으면 찾기 응답의 값을 따른다(`findView`)
 */
export type SuggestedList = { suggestions: SuggestedLinkRow[]; truncated?: boolean };

/**
 * 건너뛴 까닭별 수 — 명시 인용이 아님(추천을 만든 뒤 본문에서 그 인용이 사라진 것도 여기에 센다) · 이미 확정·반려 ·
 * 없는 id(다른 회사의 것도 여기에 센다)
 */
export type SkippedDetail = { notExplicit: number; notSuggested: number; notFound: number };

/** 한꺼번에 확정 미리 보기 — 아무것도 쓰지 않는다 */
export type BulkPreview = {
  confirmable: number;
  skipped: number;
  skippedDetail?: SkippedDetail;
  /** 확정하면 생길 개정 후보 수 */
  candidates: number;
};

export type BulkConfirmResult = {
  confirmed: number;
  skipped: number;
  skippedDetail?: SkippedDetail;
  /** 실제로 만든 개정 후보 수 */
  candidates: number;
  /** 연결은 확정했지만 개정 후보를 만들지 못했다 */
  failed: boolean;
};

/** 한 번에 확정을 청할 수 있는 연결 수 — 서버 상한과 같은 값 */
export const BULK_CONFIRM_MAX = 200;

/** 법령 연결 조회 전부(조문별·법령조항별·확정 전 목록)의 앞머리 — 확정 뒤 한 번에 다시 받는다 */
export const LAW_LINKS_KEY = ['law-links'] as const;
/** 조문 패널의 연결 목록(`LawLinksPanel`) 앞머리 */
export const LAW_LINKS_BY_ARTICLE_KEY = ['law-links', 'by-article'] as const;
/** 규정의 확정 전 연결 목록 */
export const suggestedLinksKey = (policyId: string) => ['law-links', 'suggested', policyId] as const;
/**
 * 규정 전체 찾기 조회의 키 — 'law-links' 밖에 둔다(확정 뒤의 무효화가 규정을 다시 훑지 않고 목록만 다시 받게).
 * openId 는 창을 연 차례다 — 창을 다시 열면 앞서 열었을 때의 결과를 쓰지 않고 다시 찾는다
 */
export const policyFindKey = (policyId: string, openId: number) => ['law-link-find', policyId, openId] as const;

export const lawLinkFindApi = {
  /** 규정 전체를 읽어 추천 연결을 만든다 — 확정하지 않는다 */
  suggestPolicy: (policyId: string): Promise<PolicySuggestResult> =>
    client.post('/law-links/suggest-policy', { policyId }).then((r) => r.data),
  /** 확정 전 목록만 — 다시 읽지 않는다(isNew 는 늘 false) */
  suggested: (policyId: string): Promise<SuggestedList> => client.get('/law-links/suggested', { params: { policyId } }).then((r) => r.data),
  previewBulk: (linkIds: string[]): Promise<BulkPreview> =>
    client.post('/law-links/confirm-bulk/preview', { linkIds }).then((r) => r.data),
  confirmBulk: (linkIds: string[]): Promise<BulkConfirmResult> =>
    client.post('/law-links/confirm-bulk', { linkIds }).then((r) => r.data),
};

/** 규정마다 가장 최근에 건 찾기의 차례 — 조회 저장소별로 둔다. 늦게 온 앞 찾기의 답을 가려낸다 */
const scanTurns = new WeakMap<QueryClient, Map<string, number>>();
let scanSeq = 0;

/** 이 규정의 찾기 차례를 잡는다. 돌려준 함수는 '아직 내가 가장 최근 찾기인가'를 답한다 */
function takeScanTurn(qc: QueryClient, policyId: string): () => boolean {
  const turn = ++scanSeq;
  const turns = scanTurns.get(qc) ?? new Map<string, number>();
  scanTurns.set(qc, turns.set(policyId, turn));
  return () => turns.get(policyId) === turn;
}

/**
 * 규정 전체를 찾고, 받은 확정 전 목록을 목록 조회(`suggestedLinksKey`)에 넣는다 — 목록은 그 뒤 확정했을 때만 다시 받는다(다시 훑지 않는다).
 * 새 추천이 생겼을 수 있으므로 뒤에 보이는 조문 패널의 연결 목록도 다시 받게 한다.
 *
 * 답을 기다리는 사이 같은 규정을 다시 찾기 시작했으면(찾는 도중에 창을 닫았다 다시 열었다) 이 답은 낡았다 — 목록에 넣지 않는다.
 * 넣으면 뒤 창에서 그사이 확정한 줄이 확정 전 추천으로, 선택된 채 되살아나 보인다. 요청을 끊는 방식(조회의 signal)은 쓰지 않는다 —
 * 개발 모드는 창을 붙였다 떼었다 다시 붙이므로 찾기가 두 번 나가 '새 추천' 수가 0으로 덮인다(`policyScanQuery`)
 */
export async function scanPolicyLinks(qc: QueryClient, policyId: string): Promise<PolicySuggestResult> {
  const isLatest = takeScanTurn(qc, policyId);
  const result = await lawLinkFindApi.suggestPolicy(policyId);
  // 낡은 답이어도 추천은 서버에 생겼다 — 조문 패널은 늘 다시 받게 한다
  void qc.invalidateQueries({ queryKey: LAW_LINKS_BY_ARTICLE_KEY });
  if (!isLatest()) return result;
  const listKey = suggestedLinksKey(policyId);
  // 확정 뒤 받던 목록이 늦게 와서 방금 찾은 목록을 덮지 않게 끊고 나서 넣는다
  await qc.cancelQueries({ queryKey: listKey });
  qc.setQueryData<SuggestedList>(listKey, { suggestions: Array.isArray(result.suggestions) ? result.suggestions : [] });
  return result;
}

/**
 * 한꺼번에 확정이 끝난 뒤 — 실패했어도 일부는 확정됐을 수 있어 늘 부른다. 이 창의 확정 전 목록, 조문 패널·법령 화면의 연결,
 * 개정 후보 숫자(메뉴 배지·대시보드)를 다시 받는다. 찾기 조회는 건드리지 않는다(규정을 다시 훑지 않는다)
 */
export function refreshAfterBulkConfirm(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: LAW_LINKS_KEY });
  void invalidateAmendmentCounts(qc);
}
