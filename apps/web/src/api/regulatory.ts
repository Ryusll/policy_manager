import type { QueryClient } from '@tanstack/react-query';
import client from './client';

/**
 * 입법 동향(T-243, SRS LAW-31~34) — 국회 법률안과 법제처 공포 법령, 회사별 검토 항목·관심 키워드.
 * 응답 모양의 원본은 서버의 `apps/api/src/regulatory/regulatory.types.ts` 다. 웹은 서버 소스를 가져다 쓸 수 없어
 * (웹 이미지는 apps/web 만 담는다) 같은 모양을 여기에 옮겨 적고, 값 목록이 어긋나지 않는지는 단위 시험이 맞춰 본다
 * (tests/trendsView.test.ts). 관리자·편집자만 부른다(열람자는 403 — 화면도 열람자에게 열리지 않는다).
 */

export const REGULATORY_SOURCES = ['assembly_bill', 'moleg_law'] as const;
/** 원천 — 열린국회정보의 법률안, 법제처의 공포 법령 */
export type RegulatorySourceCode = (typeof REGULATORY_SOURCES)[number];
export type RegulatoryDocType = 'bill' | 'law';

/** 원천이 내는 문서 종류 — 요약 칸·빈 상태가 '어느 원천이 수집 전인가'를 가를 때 쓴다 */
export const SOURCE_DOC_TYPE: Record<RegulatorySourceCode, RegulatoryDocType> = { assembly_bill: 'bill', moleg_law: 'law' };

/** 법률안 단계와 법령 단계(공포·시행 중). 폐기에는 철회·부결·대안반영폐기가 함께 든다 */
export const REGULATORY_STAGES = [
  'proposed',
  'committee',
  'committee_passed',
  'judiciary',
  'plenary_passed',
  'transferred',
  'promulgated',
  'discarded',
  'in_force',
] as const;
export type RegulatoryStage = (typeof REGULATORY_STAGES)[number];

export const REGULATORY_CERTAINTIES = ['proposal', 'passed', 'enacted', 'dropped'] as const;
/** 확정 정도(SRS LAW-32) — 법률안(확정 아님) / 국회 통과(공포 전) / 공포(확정) / 폐기 */
export type RegulatoryCertainty = (typeof REGULATORY_CERTAINTIES)[number];

export const REVIEW_STATES = ['open', 'reviewing', 'done', 'dismissed'] as const;
/** 검토 항목 상태 — 확인 전 / 검토 중 / 검토 완료 / 해당 없음 */
export type ReviewState = (typeof REVIEW_STATES)[number];

export const SUGGESTED_ACTIONS = ['enact', 'amend', 'check'] as const;
/** 제안하는 검토 — 제정 검토 / 개정 검토 / 내용 확인 */
export type SuggestedAction = (typeof SUGGESTED_ACTIONS)[number];

/** 마지막 성공 수집이 이 시간을 넘으면 서버가 멈춘 것으로 알린다 — 안내 문구에 적는 값(서버 값과 같아야 한다) */
export const REGULATORY_STALE_HOURS = 36;
/** 키워드를 더했을 때 서버가 바로 맞춰 보는 범위(일) — 안내 문구에 적는 값 */
export const KEYWORD_BACKFILL_DAYS = 90;
export const MAX_KEYWORD_LENGTH = 30;
/** 검토 항목 메모 길이 상한(서버 검증과 같다) */
export const MEMO_MAX = 2000;
/** 요약의 '최근 N일' — 요약을 받기 전이나 받지 못했을 때 조건 설명에 적는 값. 받았으면 응답의 `briefing.days` 를 쓴다 */
export const BRIEFING_DAYS = 7;

/** 문서 한 건. 날짜는 `YYYY-MM-DD`, 시각은 ISO 문자열 */
export type RegulatoryDocument = {
  id: string;
  source: RegulatorySourceCode;
  sourceName: string;
  docType: RegulatoryDocType;
  title: string;
  lawName: string | null;
  revisionType: string | null;
  stage: RegulatoryStage;
  stageDate: string | null;
  certainty: RegulatoryCertainty;
  /** 원천이 준 처리 결과(대안반영폐기·철회 등) */
  result: string | null;
  billNo: string | null;
  proposerKind: string | null;
  proposer: string | null;
  committee: string | null;
  ministry: string | null;
  lawType: string | null;
  promulgationNo: string | null;
  proposedDate: string | null;
  /** 본회의 의결일(법률안만) — 가결됐을 때만 '국회 통과'로 읽는다(certainty 로 가른다) */
  plenaryDate: string | null;
  promulgatedDate: string | null;
  effectiveDate: string | null;
  /** 원문으로 가는 공개 주소 — 서버가 문서 식별자로 조립한다 */
  officialUrl: string;
  firstSeenAt: string;
  lastChangedAt: string | null;
};

/** 검토 항목이 생긴 까닭 — 연결·언급한 법령, 관심 키워드, 담당자가 직접 담음 */
export type MatchReason =
  | { type: 'law'; lawId: string; lawName: string; links: number; mentions: number }
  | { type: 'keyword'; keyword: string }
  | { type: 'manual' };

export type ReviewItem = {
  id: string;
  state: ReviewState;
  suggestedAction: SuggestedAction;
  matchReasons: MatchReason[];
  memo: string | null;
  /** 항목을 만든 뒤 문서의 단계가 바뀐 때 — 담당자가 항목을 고치면 지워진다 */
  stageChangedAt: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: { id: string; name: string } | null;
  document: RegulatoryDocument;
};

/** 전체 동향 목록의 한 줄 — 이 회사가 이미 담았으면 그 검토 항목 id */
export type RegulatoryDocumentRow = RegulatoryDocument & { itemId: string | null };

export type RegulatorySourceStatus = {
  code: RegulatorySourceCode;
  name: string;
  /** 출처 표시 문구(공공누리 제1유형) */
  attribution: string;
  /** 수집할 수 있는 상태인가(인증값이 서버에 있는가) */
  configured: boolean;
  lastSuccessAt: string | null;
  /** 마지막 성공이 36시간을 넘었는가 — 성공한 적이 없으면 false */
  stale: boolean;
  documents: number;
};

export type RegulatoryBriefing = { days: number; newBills: number; plenaryPassed: number; promulgated: number; upcoming: number };

export type RegulatorySummary = {
  briefing: RegulatoryBriefing;
  sources: RegulatorySourceStatus[];
  items: { open: number; reviewing: number };
  keywords: number;
};

export type RegulatoryKeyword = { id: string; keyword: string; createdAt: string };

/** 검토 항목 목록의 상태 거르기 — `active` 는 확인 전과 검토 중(서버 기본값) */
export type ItemListState = 'active' | ReviewState;
export type ReviewItemList = {
  items: ReviewItem[];
  total: number;
  page: number;
  limit: number;
  /** 걸러지지 않은 전체 수 */
  counts: Record<ReviewState, number>;
};

export const DOCUMENT_PRESETS = ['newBills', 'plenaryPassed', 'promulgated', 'upcoming'] as const;
/** 요약 숫자와 같은 조건으로 거르는 이름 — 주면 서버가 종류·기간을 보지 않는다 */
export type DocumentPreset = (typeof DOCUMENT_PRESETS)[number];
export const DOCUMENT_DAYS = [7, 30, 90] as const;
export type DocumentDays = (typeof DOCUMENT_DAYS)[number];

export type DocumentListParams = {
  type?: RegulatoryDocType;
  q?: string;
  days?: DocumentDays;
  preset?: DocumentPreset;
  page: number;
  limit: number;
};
export type DocumentList = { documents: RegulatoryDocumentRow[]; total: number; page: number; limit: number };
export type KeywordList = { keywords: RegulatoryKeyword[]; max: number };

/**
 * 조회 키는 모두 'regulatory' 로 시작한다 — 담기·상태 고치기·키워드 추가 뒤에 요약(대시보드 입구도 같은 조회다)·검토 항목·
 * 전체 동향을 `invalidateRegulatory` 한 번으로 함께 다시 읽는다(숫자와 목록이 서로 다른 시점으로 엇갈리지 않게)
 */
export const REGULATORY_KEY = ['regulatory'] as const;
export const REGULATORY_SUMMARY_KEY = ['regulatory', 'summary'] as const;
export const REGULATORY_KEYWORDS_KEY = ['regulatory', 'keywords'] as const;
export const regulatoryItemsKey = (p: { state: ItemListState; page: number }) => ['regulatory', 'items', p.state, p.page] as const;
export const regulatoryDocumentsKey = (p: DocumentListParams) =>
  ['regulatory', 'documents', p.preset ?? '', p.type ?? '', p.days ?? '', p.q ?? '', p.page, p.limit] as const;

/** 목록 조회(검토 항목·전체 동향)의 키인가 — 요약·키워드·통합 관리 조회는 아니다. 목록을 받는 중인지 볼 때 쓴다 */
export const isRegulatoryListKey = (key: readonly unknown[]) => key[0] === 'regulatory' && (key[1] === 'items' || key[1] === 'documents');

export function invalidateRegulatory(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: REGULATORY_KEY });
}

/** 쓰기 요청의 이름(mutationKey) — 어느 요청이 기다리는 중인지 이름으로 가린다 */
export const REGULATORY_MUTATION = {
  saveItem: ['regulatory', 'saveItem'],
  addItem: ['regulatory', 'addItem'],
  addKeyword: ['regulatory', 'addKeyword'],
  removeKeyword: ['regulatory', 'removeKeyword'],
  run: ['regulatory', 'admin', 'run'],
  match: ['regulatory', 'admin', 'match'],
} as const;

export const regulatoryApi = {
  summary: () => client.get<RegulatorySummary>('/regulatory/summary').then((r) => r.data),
  items: (params: { state: ItemListState; page: number; limit: number }) =>
    client.get<ReviewItemList>('/regulatory/items', { params }).then((r) => r.data),
  /** 상태·메모 고치기 — 빈 메모는 지운다. 고치면 서버가 '단계 바뀜' 표시를 지운다 */
  updateItem: (id: string, body: { state?: ReviewState; memo?: string }) =>
    client.patch<ReviewItem>(`/regulatory/items/${id}`, body).then((r) => r.data),
  /** 검토 목록에 담기 — 새로 담으면 201, 이미 있으면 그 항목을 200 으로 준다 */
  addItem: (documentId: string) =>
    client.post<ReviewItem>('/regulatory/items', { documentId }).then((r) => ({ item: r.data, created: r.status === 201 })),
  documents: (params: DocumentListParams) => client.get<DocumentList>('/regulatory/documents', { params }).then((r) => r.data),
  keywords: () => client.get<KeywordList>('/regulatory/keywords').then((r) => r.data),
  /** `matched` — 최근 90일 문서 가운데 이 키워드로 새로 올린 검토 항목 수 */
  addKeyword: (keyword: string) =>
    client.post<{ keyword: RegulatoryKeyword; matched: number }>('/regulatory/keywords', { keyword }).then((r) => r.data),
  removeKeyword: (id: string) => client.delete<{ ok: true }>(`/regulatory/keywords/${id}`).then((r) => r.data),
};
