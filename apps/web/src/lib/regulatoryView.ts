/**
 * 입법 동향 화면의 판정과 문구 조립(T-243, SRS LAW-32·34) — 배지, 단계·날짜 줄, 닿은 까닭, 요약 칸, 수집 상태.
 * 화면(`pages/TrendsPage`·`components/trends/*`)과 대시보드 입구가 함께 부른다. DOM 없이 시험하려고 순수 함수로 둔다.
 *
 * 법률안을 확정된 것처럼 읽히게 하지 않는 규칙(LAW-32)이 여기에 모여 있다: 배지는 서버가 준 `certainty` 로만 가르고,
 * 본회의 의결일은 가결된 법률안(국회 통과·공포)에만 '본회의 의결'로 적는다.
 */
import {
  REGULATORY_CERTAINTIES,
  REGULATORY_STAGES,
  SOURCE_DOC_TYPE,
  type DocumentPreset,
  type MatchReason,
  type RegulatoryCertainty,
  type RegulatoryDocType,
  type RegulatoryDocument,
  type RegulatorySourceStatus,
  type RegulatorySummary,
  type ReviewItem,
  type ReviewState,
  type SuggestedAction,
} from '../api/regulatory';
import { kstDateTime } from './versionDates';

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

type Badge = { labelKey: string; className: string };

const BADGE_BASE = 'inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border whitespace-nowrap';

/**
 * 확정 정도 배지 — 법률안은 점선 테두리(아직 확정이 아니다), 폐기는 회색.
 * 색은 기존 상태 색을 따른다(주의 amber, 진행 sky, 확정 emerald, 끝난 것 gray)
 */
const CERTAINTY_BADGE: Record<RegulatoryCertainty, Badge> = {
  proposal: { labelKey: 'regulatory.certainty.proposal', className: `${BADGE_BASE} border-dashed border-amber-300 bg-amber-50 text-amber-800` },
  passed: { labelKey: 'regulatory.certainty.passed', className: `${BADGE_BASE} border-sky-300 bg-sky-50 text-sky-800` },
  enacted: { labelKey: 'regulatory.certainty.enacted', className: `${BADGE_BASE} border-emerald-200 bg-emerald-50 text-emerald-800` },
  dropped: { labelKey: 'regulatory.certainty.dropped', className: `${BADGE_BASE} border-gray-300 bg-gray-100 text-gray-500` },
};

const isCertainty = (v: string): v is RegulatoryCertainty => (REGULATORY_CERTAINTIES as readonly string[]).includes(v);

/** 모르는 값이 오면 '법률안(확정 아님)'으로 — 확정된 것처럼 보이는 쪽으로 기울지 않는다 */
export function certaintyBadge(certainty: string): Badge {
  return CERTAINTY_BADGE[isCertainty(certainty) ? certainty : 'proposal'];
}

export function stageLabelKey(stage: string): string {
  return (REGULATORY_STAGES as readonly string[]).includes(stage) ? `regulatory.stage.${stage}` : 'regulatory.stage.unknown';
}

/** 법률안의 단계·날짜 줄 — 지금 단계, 본회의 의결일(가결된 것만), 제안일, 소관위, 의안번호 */
function billFacts(doc: RegulatoryDocument, t: Translate): (string | null)[] {
  const stage = t(stageLabelKey(doc.stage));
  // 폐기에는 철회·부결·대안반영폐기가 함께 든다 — 원천이 준 처리 결과를 곁에 적는다
  const named = doc.stage === 'discarded' && doc.result ? `${stage}(${doc.result})` : stage;
  const passed = doc.certainty === 'passed' || doc.certainty === 'enacted';
  return [
    doc.stageDate ? t('regulatory.doc.stageDate', { stage: named, date: doc.stageDate }) : named,
    // 부결된 법률안에도 의결일은 있다 — 가결됐을 때만 적는다. 지금 단계가 본회의 의결이면 위 줄과 같은 날짜라 되풀이하지 않는다
    passed && doc.plenaryDate && doc.stage !== 'plenary_passed' ? t('regulatory.doc.plenary', { date: doc.plenaryDate }) : null,
    doc.proposedDate && doc.stage !== 'proposed' ? t('regulatory.doc.proposed', { date: doc.proposedDate }) : null,
    doc.committee,
    doc.billNo ? t('regulatory.doc.billNo', { no: doc.billNo }) : null,
    doc.stage === 'promulgated' && doc.promulgationNo ? t('regulatory.doc.promulgationNo', { no: doc.promulgationNo }) : null,
  ];
}

/** 공포 법령의 줄 — 공포일, 시행일(시행 전이면 '시행 예정'), 법령 종류·소관 부처·제개정 구분 */
function lawFacts(doc: RegulatoryDocument, t: Translate): (string | null)[] {
  const inForce = doc.stage === 'in_force';
  return [
    inForce ? t('regulatory.stage.in_force') : null,
    doc.promulgatedDate ? t('regulatory.doc.promulgated', { date: doc.promulgatedDate }) : null,
    doc.effectiveDate ? t(inForce ? 'regulatory.doc.effective' : 'regulatory.doc.effectivePending', { date: doc.effectiveDate }) : null,
    doc.revisionType,
    doc.lawType,
    doc.ministry,
    doc.promulgationNo ? t('regulatory.doc.promulgationNo', { no: doc.promulgationNo }) : null,
  ];
}

/** 문서 한 건의 단계·날짜·출처 사실 — 화면은 가운뎃점으로 이어 한 줄로 그린다 */
export function documentFacts(doc: RegulatoryDocument, t: Translate): string[] {
  const facts = doc.docType === 'law' ? lawFacts(doc, t) : billFacts(doc, t);
  return facts.filter((f): f is string => !!f);
}

/** 닿은 까닭 한 줄 — '연결 3건·언급 1곳: 근로기준법' / '키워드: 개인정보' / '직접 담음' */
export function reasonText(reason: MatchReason, t: Translate): string {
  if (reason.type === 'keyword') return t('regulatory.reason.keyword', { keyword: reason.keyword });
  if (reason.type === 'manual') return t('regulatory.reason.manual');
  const vars = { links: reason.links, mentions: reason.mentions, law: reason.lawName };
  if (reason.links > 0 && reason.mentions > 0) return t('regulatory.reason.lawBoth', vars);
  if (reason.links > 0) return t('regulatory.reason.lawLinks', vars);
  if (reason.mentions > 0) return t('regulatory.reason.lawMentions', vars);
  // 항목이 생긴 뒤 연결·언급이 모두 없어진 경우 — 0건이라고 적지 않고 법령만 남긴다
  return t('regulatory.reason.lawOnly', vars);
}

export const actionLabelKey = (action: SuggestedAction) => `regulatory.action.${action}`;
export const stateLabelKey = (state: ReviewState) => `regulatory.state.${state}`;

/** 수집 상태 안내 — notStarted 아직 수집 전 / stale 36시간 넘게 성공 못 함 / paused 자료는 있는데 지금은 수집할 수 없다 */
export type SourceNotice = 'notStarted' | 'stale' | 'paused';

/**
 * 고객 화면의 원천 안내. 인증키가 없든 첫 수집이 끝나지 않았든 성공 기록이 없으면 '아직 수집 전'이다 — 서버는 성공한 적이
 * 없으면 멈춤 경고(stale)를 내지 않으므로 여기서 가르지 않으면 빈 목록이 '소식 없음'처럼 보인다(SRS LAW-34)
 */
export function sourceNotice(s: Pick<RegulatorySourceStatus, 'configured' | 'lastSuccessAt' | 'stale'>): SourceNotice | null {
  if (!s.lastSuccessAt) return 'notStarted';
  if (s.stale) return 'stale';
  return s.configured ? null : 'paused';
}

/** 그 종류의 문서를 내는 원천들 — 종류를 주지 않으면 모든 원천 */
function sourcesFor(sources: RegulatorySourceStatus[], docType: RegulatoryDocType | null): RegulatorySourceStatus[] {
  return docType ? sources.filter((s) => SOURCE_DOC_TYPE[s.code] === docType) : sources;
}

/**
 * 목록이 비었을 때 그 까닭이 수집 쪽에 있는가 — notCollected: 볼 원천이 모두 수집 전(문서가 있을 수 없다),
 * partial: 일부가 수집 전이거나 멈춰 있다(빠진 문서가 있을 수 있다), null: 수집은 정상(정말 맞는 문서가 없다).
 * 수집 상태를 받지 못했으면(undefined) 판단하지 않는다 — 그때는 화면 위의 오류 줄이 알린다
 */
export function collectionGap(sources: RegulatorySourceStatus[] | undefined, docType: RegulatoryDocType | null): 'notCollected' | 'partial' | null {
  if (!sources) return null;
  const relevant = sourcesFor(sources, docType);
  if (relevant.length === 0) return null;
  const notices = relevant.map(sourceNotice);
  if (notices.every((n) => n === 'notStarted')) return 'notCollected';
  return notices.some((n) => n !== null) ? 'partial' : null;
}

export type BriefingCell = {
  preset: DocumentPreset;
  labelKey: string;
  subKey: string;
  /** 그 숫자를 내는 원천이 아직 수집 전이면 null — 0 으로 그리면 '소식 없음'으로 읽힌다 */
  value: number | null;
  /** 누르면 전체 동향 탭이 요약 숫자와 같은 조건으로 걸린다 */
  to: string;
};

const BRIEFING: readonly { preset: DocumentPreset; docType: RegulatoryDocType }[] = [
  { preset: 'newBills', docType: 'bill' },
  { preset: 'plenaryPassed', docType: 'bill' },
  { preset: 'promulgated', docType: 'law' },
  { preset: 'upcoming', docType: 'law' },
];

/** 요약 조건이 보는 문서 종류 — 새 법률안·국회 통과는 법률안, 공포·30일 안 시행은 법령 */
export function presetDocType(preset: DocumentPreset): RegulatoryDocType {
  return BRIEFING.find((b) => b.preset === preset)?.docType ?? 'bill';
}

export const presetLink = (preset: DocumentPreset) => `/trends?tab=all&preset=${preset}`;

/** 최근 7일 요약 네 칸 — 새 법률안 / 국회 통과 / 공포 / 30일 안 시행 */
export function briefingCells(summary: Pick<RegulatorySummary, 'briefing' | 'sources'>): BriefingCell[] {
  return BRIEFING.map(({ preset, docType }) => ({
    preset,
    labelKey: `regulatory.briefing.${preset}`,
    subKey: `regulatory.briefing.${preset}Sub`,
    value: collectionGap(summary.sources, docType) === 'notCollected' ? null : summary.briefing[preset],
    to: presetLink(preset),
  }));
}

/**
 * 원문 주소는 https 일 때만 링크로 건다 — 서버가 조립한 공개 주소만 온다는 전제를 화면에서도 한 번 더 본다.
 * 법제처 OPEN API 주소(쿼리에 OC 인증값이 실린다)는 공개 주소가 아니다 — 잘못 내려와도 고객 화면에 링크로 내보이지 않는다
 */
export function safeExternalUrl(url: string | null | undefined): string | null {
  if (typeof url !== 'string' || !/^https:\/\/[^\s]+$/i.test(url)) return null;
  return /[?&]oc=/i.test(url) ? null : url;
}

/**
 * 시각 표기 — 한국 시각 'YYYY-MM-DD HH:mm'(다른 화면과 같은 `kstDateTime`). 읽을 수 없는 값이면 받은 글자를 그대로 보인다
 * (시각 하나 때문에 화면이 멈추지 않게)
 */
export function timeLabel(iso: string): string {
  return Number.isNaN(new Date(iso).getTime()) ? iso : kstDateTime(iso);
}

/**
 * 검토 항목 카드 끝의 사람 한 줄 — 직접 담고 아무도 고치지 않았으면 '박관리 담음', 고쳤으면 '박관리 · 시각 수정'.
 * 서버는 사람이 고치기 전까지 updatedAt 을 createdAt 과 같게 두고(맞추기·키워드 소급은 올리지 않는다), 직접 담은 사람을
 * updatedBy 에 적는다. 사람이 손대지 않은 항목(맞추기가 만든 것, 지워진 계정)은 null
 */
export function itemByline(item: Pick<ReviewItem, 'createdAt' | 'updatedAt' | 'updatedBy'>, t: Translate): string | null {
  if (!item.updatedBy) return null;
  const untouched = new Date(item.updatedAt).getTime() === new Date(item.createdAt).getTime();
  if (untouched) return t('regulatory.items.addedBy', { name: item.updatedBy.name });
  return t('regulatory.items.updatedBy', { name: item.updatedBy.name, at: timeLabel(item.updatedAt) });
}

/** 건수 표기 — 세 자리마다 쉼표(두 언어 같다) */
export const formatCount = (n: number) => n.toLocaleString('en-US');
