import { compareKey } from './regulatory-view';
import {
  MAX_KEYWORD_LENGTH,
  MIN_KEYWORD_LENGTH,
  type MatchReason,
  type SuggestedAction,
} from './regulatory.types';

/**
 * 입법 동향 회사별 맞추기의 규칙 (T-242, SRS LAW-33) — DB 를 읽지 않는 순수 함수만 둔다.
 * 수집 끝 맞추기·키워드 소급·직접 담기가 모두 이 파일의 판정을 부른다(까닭·제안 검토·키워드 검증이 경로마다 갈리지 않게).
 * 비교는 `compareKey` 하나만 쓴다 — 회사 수 × 문서 수만큼 불리므로 키는 미리 만들어 둔다(`toMatchDocument`·`tenantLaw`·`tenantKeyword`).
 */

/** 회사가 연결(확정·추천)했거나 법령 단위로 언급한 등록 법령 하나 */
export interface TenantLaw {
  lawId: string;
  lawName: string;
  /** `compareKey(lawName)` */
  nameKey: string;
  /** 법제처 법령ID — 옛 등록 행은 비어 있다 */
  externalLawId: string;
  /** 이 법령에 걸린 이 회사의 연결 수(확정·추천, 반려 제외) */
  links: number;
  /** 이 법령을 조 번호 없이 언급한 이 회사의 조문 수 */
  mentions: number;
}

export interface TenantKeyword {
  keyword: string;
  /** `compareKey(keyword)` */
  keywordKey: string;
}

/** 한 회사의 맞추기 규칙 — 회사마다 한 번만 읽어 메모리에서 맞춘다 */
export interface TenantRules {
  laws: TenantLaw[];
  keywords: TenantKeyword[];
}

/** 맞추기가 읽는 문서 — 비교 키를 미리 만들어 둔 모양 */
export interface MatchDocument {
  docType: string;
  /** `compareKey(title)` */
  titleKey: string;
  /** 대상 법령명의 비교 키 — 법률명을 못 뽑았으면 빈 문자열 */
  lawKey: string;
  /** 법제처 법령ID(법령 문서만) */
  externalLawId: string;
  revisionType: string | null;
  stage: string;
}

const chars = (s: string) => Array.from(s).length;

export function toMatchDocument(row: {
  docType: string;
  title: string;
  lawNameKey: string | null;
  externalLawId: string | null;
  revisionType: string | null;
  stage: string;
}): MatchDocument {
  return {
    docType: row.docType,
    titleKey: compareKey(row.title),
    // 저장된 키를 한 번 더 같은 함수에 넣는다 — 수집 쪽이 다른 규칙으로 만든 키가 섞여도 여기서 맞춰진다
    lawKey: compareKey(row.lawNameKey),
    externalLawId: row.docType === 'law' ? (row.externalLawId ?? '').trim() : '',
    revisionType: row.revisionType,
    stage: row.stage,
  };
}

export function tenantLaw(law: { id: string; lawName: string; externalLawId: string | null }, links: number, mentions: number): TenantLaw {
  return { lawId: law.id, lawName: law.lawName, nameKey: compareKey(law.lawName), externalLawId: (law.externalLawId ?? '').trim(), links, mentions };
}

export function tenantKeyword(keyword: string): TenantKeyword {
  return { keyword, keywordKey: compareKey(keyword) };
}

/**
 * 법령 까닭 — 법률안은 제목에서 뽑은 법률명의 비교 키가 등록 법령 제명의 비교 키와 같을 때,
 * 법제처 문서는 법령ID 가 같을 때. 법령ID 가 어느 한쪽에 없으면(옛 등록 행) 제명 키로 견준다.
 * 빈 키끼리는 같다고 보지 않는다 — 법률명을 못 뽑은 문서가 제명이 빈 행에 닿지 않게
 */
export function lawReasons(doc: MatchDocument, laws: TenantLaw[]): MatchReason[] {
  const out: MatchReason[] = [];
  for (const law of laws) {
    const hit = doc.externalLawId && law.externalLawId ? doc.externalLawId === law.externalLawId : doc.lawKey !== '' && doc.lawKey === law.nameKey;
    if (hit) out.push({ type: 'law', lawId: law.lawId, lawName: law.lawName, links: law.links, mentions: law.mentions });
  }
  return out;
}

/**
 * 키워드 까닭 — 제목의 비교 키에 키워드의 비교 키가 들어 있을 때.
 * 키가 2자에 못 미치는 키워드는 건너뛴다: 빈 문자열은 `includes('')` 로 모든 제목에 맞는다(등록 때도 막지만 여기서 한 번 더 본다)
 */
export function keywordReasons(doc: MatchDocument, keywords: TenantKeyword[]): MatchReason[] {
  const out: MatchReason[] = [];
  const seen = new Set<string>();
  for (const k of keywords) {
    if (chars(k.keywordKey) < MIN_KEYWORD_LENGTH || seen.has(k.keywordKey)) continue;
    if (doc.titleKey.includes(k.keywordKey)) {
      seen.add(k.keywordKey);
      out.push({ type: 'keyword', keyword: k.keyword });
    }
  }
  return out;
}

/** 이 문서가 이 회사에 닿는 까닭 — 법령 까닭 먼저, 그다음 키워드 */
export function reasonsFor(doc: MatchDocument, rules: TenantRules): MatchReason[] {
  return [...lawReasons(doc, rules.laws), ...keywordReasons(doc, rules.keywords)];
}

/** 폐기·철회·부결된 법률안 — 새 검토 항목을 만들지 않는다(이미 있는 항목의 단계 변경은 알린다) */
export function isDiscardedBill(doc: { docType: string; stage: string }): boolean {
  return doc.docType === 'bill' && doc.stage === 'discarded';
}

/**
 * 제안하는 검토 — 법령 까닭이 있으면 개정 검토, 법령 까닭이 없고 제정이면 제정 검토(키워드로 닿았든 직접 담았든), 나머지는 내용 확인.
 * 여기서 정하는 것은 '무엇을 검토할지'뿐이다 — 검토 항목은 규정을 바꾸지 않는다(ADR-0030)
 */
export function suggestedActionFor(reasons: MatchReason[], revisionType: string | null): SuggestedAction {
  if (reasons.some((r) => r.type === 'law')) return 'amend';
  if ((revisionType ?? '').trim() === '제정') return 'enact';
  return 'check';
}

const reasonKey = (r: MatchReason): string => {
  if (r.type === 'law') return `law:${r.lawId}`;
  if (r.type === 'keyword') return `keyword:${compareKey(r.keyword)}`;
  return 'manual';
};

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);

/** 저장된 까닭(JSON)을 읽는다 — 모양이 어긋난 원소는 버린다(응답에 모르는 모양을 싣지 않는다) */
export function parseReasons(json: unknown): MatchReason[] {
  if (!Array.isArray(json)) return [];
  const out: MatchReason[] = [];
  for (const raw of json) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    if (r.type === 'law' && typeof r.lawId === 'string' && typeof r.lawName === 'string') {
      out.push({ type: 'law', lawId: r.lawId, lawName: r.lawName, links: count(r.links), mentions: count(r.mentions) });
    } else if (r.type === 'keyword' && typeof r.keyword === 'string' && r.keyword !== '') {
      out.push({ type: 'keyword', keyword: r.keyword });
    } else if (r.type === 'manual') {
      out.push({ type: 'manual' });
    }
  }
  return out;
}

/**
 * 까닭 합치기 — 같은 법령·같은 키워드·직접 담음은 하나로 두고(새 값으로 바꾼다 — 연결 수가 달라졌을 수 있다) 새 까닭은 뒤에 붙인다.
 * 이미 있는 까닭은 빼지 않는다. 같은 입력을 다시 합쳐도 결과가 같다(다시 돌려도 항목이 바뀌지 않는다)
 */
export function mergeReasons(existing: unknown, incoming: MatchReason[]): { reasons: MatchReason[]; changed: boolean } {
  const before = parseReasons(existing);
  const reasons = [...before];
  const index = new Map(reasons.map((r, i) => [reasonKey(r), i]));
  for (const r of incoming) {
    const key = reasonKey(r);
    const at = index.get(key);
    if (at === undefined) {
      index.set(key, reasons.length);
      reasons.push(r);
    } else {
      reasons[at] = r;
    }
  }
  // 읽은 모양끼리 견준다 — DB(JSONB)는 키 순서를 바꿔 돌려주므로 저장된 값을 그대로 견주면 늘 '바뀜'이 된다
  return { reasons, changed: JSON.stringify(reasons) !== JSON.stringify(before) };
}

/**
 * 단계 변경을 이 항목에 새로 찍을 때 — 변경 기록의 감지 시각이 항목의 기준 시각보다 뒤인 것 가운데 가장 늦은 때. 없으면 null.
 *
 * 기준 시각은 만든 때와, 맞추기가 이 항목에서 이미 다룬 단계 변경의 감지 시각(`stageSeenAt`) 가운데 늦은 쪽이다.
 * - 이미 다룬 때를 넘지 못한 기록은 다시 세지 않는다 — 한 회사가 실패해 변경 기록을 다음 실행이 다시 볼 때 알림이 두 번 가지 않게.
 * - `stageSeenAt` 은 담당자가 항목을 고쳐도 남는다(지워지는 것은 화면 표시 `stageChangedAt` 뿐이다). 그래서 표시를 지운 뒤 같은 기록을
 *   다시 봐도 또 찍지 않는다. 거꾸로 사람이 고친 때는 기준이 아니다 — 고치기 전에 감지됐어도 맞추기가 아직 다루지 않은 변경은
 *   표시하고 알린다(그 회사의 맞추기가 실패해 다음 실행을 기다리는 사이 메모를 고쳤다고 변경이 사라지지 않는다).
 * - 항목을 만들기 전에 감지된 기록은 '만든 뒤의 변화'가 아니다.
 * `stageChangedAt` 도 함께 본다 — 표시는 있는데 `stageSeenAt` 이 빈 행이 있어도 같은 변경을 다시 세지 않는다.
 */
export function newStageChangeAt(
  item: { createdAt: Date; stageChangedAt: Date | null; stageSeenAt: Date | null },
  stageEventTimes: Date[],
): Date | null {
  const mark = Math.max(item.createdAt.getTime(), item.stageSeenAt?.getTime() ?? 0, item.stageChangedAt?.getTime() ?? 0);
  let latest = 0;
  for (const t of stageEventTimes) {
    const ms = t.getTime();
    if (ms > mark && ms > latest) latest = ms;
  }
  return latest ? new Date(latest) : null;
}

/**
 * DB 에 저장할 수 없는 글자 — 널 문자와 짝 없는 서러게이트. 쿼리에 실리면 DB 오류(500)로 끝나므로 입력에서 400 으로 거른다.
 * 짝이 맞는 서러게이트(확장 한자·이모지)는 한 글자라 걸리지 않는다
 */
export const UNSTORABLE = /[\0\p{Cs}]/u;

/**
 * 눈에 보이지 않는 글자 — 제어 문자, 서식 문자(폭 없는 공백·방향 표시·부드러운 하이픈 등), 한글 채움 문자처럼 그릴 것이 없는 글자,
 * 점자 빈칸(U+2800). 탭·줄 바꿈은 제어 문자지만 공백이라 떼지 않는다(빈칸 하나로 줄인다)
 */
const INVISIBLE = /(?![\t\n\v\f\r])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;

export type KeywordCheck = { ok: true; keyword: string; keywordKey: string } | { ok: false; message: string };

/**
 * 관심 키워드 검증 — 보이지 않는 글자와 앞뒤 공백을 떼고 2~30자, 비교 키(공백·기호를 뺀 것)도 2자 이상이어야 한다.
 * - 기호뿐인 키워드는 키가 비어 모든 제목에 맞는다 — 등록하지 않는다.
 * - 보이지 않는 글자는 뗀 뒤에 센다: 폭 없는 공백뿐인 키워드는 어떤 제목에도 맞지 않으면서 30개 가운데 한 자리를 차지하고
 *   화면에는 빈 칩으로 보인다. 복사해 붙이다 글자 사이에 묻어 온 것은 떼고 등록한다.
 * - 저장할 수 없는 글자(널 문자·짝 없는 서러게이트)는 떼지 않고 거부한다 — 깨진 입력이다
 */
export function checkKeyword(raw: unknown): KeywordCheck {
  if (typeof raw !== 'string') return { ok: false, message: '관심 키워드를 입력해 주세요.' };
  if (UNSTORABLE.test(raw)) return { ok: false, message: '관심 키워드에 쓸 수 없는 글자가 들어 있습니다.' };
  const keyword = raw.replace(INVISIBLE, '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const length = chars(keyword);
  if (length < MIN_KEYWORD_LENGTH || length > MAX_KEYWORD_LENGTH) {
    return { ok: false, message: `관심 키워드는 ${MIN_KEYWORD_LENGTH}자 이상 ${MAX_KEYWORD_LENGTH}자 이하로 입력해 주세요.` };
  }
  const keywordKey = compareKey(keyword);
  if (chars(keywordKey) < MIN_KEYWORD_LENGTH) {
    return { ok: false, message: `관심 키워드는 공백과 기호를 빼고 ${MIN_KEYWORD_LENGTH}자 이상이어야 합니다.` };
  }
  return { ok: true, keyword, keywordKey };
}
