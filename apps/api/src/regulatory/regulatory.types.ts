/**
 * 입법 동향(T-241~T-243, SRS LAW-31~34, ADR-0030)의 공용 값과 응답 모양.
 * 수집(T-241)·회사별 맞추기(T-242)·화면(T-243)이 함께 쓴다 — 표의 문자열 칸(source·docType·stage·kind·status·state·
 * suggestedAction)에는 여기 값만 넣는다.
 */

/** 원천 — 열린국회정보의 법률안, 법제처의 공포 법령 */
export const REGULATORY_SOURCES = ['assembly_bill', 'moleg_law'] as const;
export type RegulatorySourceCode = (typeof REGULATORY_SOURCES)[number];

export type RegulatoryDocType = 'bill' | 'law';

/** 법률안 단계 — 날짜 칸이 채워진 가장 뒤 단계로 판정한다(원천의 진행 상태 문자열을 믿지 않는다) */
export const BILL_STAGES = [
  'proposed', // 접수
  'committee', // 소관위 회부·상정(심사 중)
  'committee_passed', // 소관위 의결(가결)
  'judiciary', // 법사위 체계·자구 심사
  'plenary_passed', // 본회의 의결(가결)
  'transferred', // 정부 이송
  'promulgated', // 공포
  'discarded', // 폐기·철회·부결·대안반영폐기
] as const;
export type BillStage = (typeof BILL_STAGES)[number];

/**
 * 법령의 저장 단계는 'promulgated' 하나다. 응답의 단계는 읽을 때 시행일로 계산한다 —
 * 시행일이 오늘보다 뒤면 'promulgated'(공포, 시행 전), 아니면 'in_force'(시행 중). 날마다 단계 변경 기록이 생기지 않게 저장하지 않는다
 */
export type LawStage = 'promulgated' | 'in_force';
export type RegulatoryStage = BillStage | LawStage;

/**
 * 확정 정도(SRS LAW-32) — 법률안을 확정된 법령처럼 적지 않게 화면·알림이 이것으로 가른다.
 * proposal: 법률안(확정 아님) / passed: 국회 통과(공포 전) / enacted: 공포(확정) / dropped: 폐기·철회
 */
export type RegulatoryCertainty = 'proposal' | 'passed' | 'enacted' | 'dropped';

export const REVIEW_STATES = ['open', 'reviewing', 'done', 'dismissed'] as const;
/** 검토 항목 상태 — open 확인 전 / reviewing 검토 중 / done 검토 완료 / dismissed 해당 없음 */
export type ReviewState = (typeof REVIEW_STATES)[number];

export const SUGGESTED_ACTIONS = ['enact', 'amend', 'check'] as const;
/** 제안하는 검토 — enact 제정 검토 / amend 개정 검토 / check 내용 확인 */
export type SuggestedAction = (typeof SUGGESTED_ACTIONS)[number];

export type RegulatoryRunTrigger = 'schedule' | 'manual';
/** not_configured: 인증값이 없어 수집하지 않았다(실패와 가른다). 인증값이 있는데 견본 응답이 오면 failed 다 */
export type RegulatoryRunStatus = 'running' | 'succeeded' | 'failed' | 'not_configured';
export type RegulatoryChangeKind = 'new' | 'stage';

/** 처음 본 문서에 변경 기록(new)을 만드는 창 — 제안일·공포일이 오늘에서 이 날수 안일 때만(처음 수집의 지난 문서로 알림이 쏟아지지 않게) */
export const NEW_EVENT_WINDOW_DAYS = 30;
/** 키워드를 더했을 때 바로 맞춰 보는 문서의 범위(제안일·공포일) */
export const KEYWORD_BACKFILL_DAYS = 90;
/** 마지막 성공 수집이 이보다 오래되면 멈춘 것으로 알린다(법령 동기화 경고와 같은 값) */
export const REGULATORY_STALE_HOURS = 36;
export const MAX_WATCH_KEYWORDS = 30;
export const MIN_KEYWORD_LENGTH = 2;
export const MAX_KEYWORD_LENGTH = 30;

export interface RegulatorySourceInfo {
  code: RegulatorySourceCode;
  docType: RegulatoryDocType;
  /** 화면에 적는 원천 이름 */
  name: string;
  /** 출처 표시 문구(공공누리 제1유형 — 열린국회정보) */
  attribution: string;
  homepage: string;
}

/** 원천 표(ADR-0030) — 원천이 둘이고 원천마다 수집 코드가 따로 있어 DB 표로 두지 않는다 */
export const REGULATORY_SOURCE_INFO: Record<RegulatorySourceCode, RegulatorySourceInfo> = {
  assembly_bill: {
    code: 'assembly_bill',
    docType: 'bill',
    name: '열린국회정보',
    attribution: '출처: 열린국회정보(국회사무처), 의안정보 통합 API',
    homepage: 'https://open.assembly.go.kr',
  },
  moleg_law: {
    code: 'moleg_law',
    docType: 'law',
    name: '국가법령정보센터',
    attribution: '출처: 법제처 국가법령정보센터',
    homepage: 'https://www.law.go.kr',
  },
};

/** 문서 한 건 — 목록·검토 항목이 함께 쓰는 응답 모양. 날짜는 `YYYY-MM-DD`, 시각은 ISO 문자열 */
export interface RegulatoryDocumentDto {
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
  result: string | null;
  billNo: string | null;
  proposerKind: string | null;
  proposer: string | null;
  committee: string | null;
  ministry: string | null;
  lawType: string | null;
  promulgationNo: string | null;
  proposedDate: string | null;
  /** 본회의 의결일(법률안만) — 가결됐을 때만 '국회 통과'로 읽는다(단계·certainty 로 가른다) */
  plenaryDate: string | null;
  promulgatedDate: string | null;
  effectiveDate: string | null;
  /** 원문으로 가는 공개 주소 — 서버가 식별자로 조립한다 */
  officialUrl: string;
  firstSeenAt: string;
  lastChangedAt: string | null;
}

/** 검토 항목이 생긴 까닭 — 연결·언급한 법령, 관심 키워드, 담당자가 직접 담음 */
export type MatchReason =
  | { type: 'law'; lawId: string; lawName: string; links: number; mentions: number }
  | { type: 'keyword'; keyword: string }
  | { type: 'manual' };

export interface RegulatoryReviewItemDto {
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
  document: RegulatoryDocumentDto;
}

/** 전체 동향 목록의 한 줄 — 이 회사가 이미 담았으면 그 검토 항목 id */
export type RegulatoryDocumentListRow = RegulatoryDocumentDto & { itemId: string | null };

export interface RegulatorySourceStatusDto {
  code: RegulatorySourceCode;
  name: string;
  attribution: string;
  /** 수집할 수 있는 상태인가(인증값이 서버에 있는가) */
  configured: boolean;
  /** 마지막 성공 실행이 끝난 때 — 한 번도 없으면 null */
  lastSuccessAt: string | null;
  /** 마지막 성공이 36시간을 넘었는가. 성공한 적이 없으면 false(새 설치의 잘못된 경고를 내지 않는다) */
  stale: boolean;
  /** 저장된 문서 수 */
  documents: number;
}

export interface RegulatorySummaryDto {
  /** 최근 7일 요약 — 새 법률안(제안일), 국회 통과(본회의 의결일), 공포(공포일), 내일부터 30일 안에 시행되는 법령 */
  briefing: { days: number; newBills: number; plenaryPassed: number; promulgated: number; upcoming: number };
  sources: RegulatorySourceStatusDto[];
  /** 이 회사의 검토 항목 수 */
  items: { open: number; reviewing: number };
  keywords: number;
}

export interface RegulatoryKeywordDto {
  id: string;
  keyword: string;
  createdAt: string;
}

export interface RegulatoryRunDto {
  id: string;
  source: RegulatorySourceCode;
  trigger: RegulatoryRunTrigger;
  status: RegulatoryRunStatus;
  startedAt: string;
  finishedAt: string | null;
  fetchedCount: number;
  newCount: number;
  changedCount: number;
  eventCount: number;
  error: string | null;
}

/** 회사별 맞추기 한 번의 결과 */
export interface RegulatoryMatchResult {
  events: number;
  tenants: number;
  items: number;
  notified: number;
  failed: number;
}

/** 수집 한 번의 결과 — 원천마다 실행 한 행, 끝에 회사별 맞추기 */
export interface RegulatoryRunResultDto {
  runs: RegulatoryRunDto[];
  match: RegulatoryMatchResult | null;
}
