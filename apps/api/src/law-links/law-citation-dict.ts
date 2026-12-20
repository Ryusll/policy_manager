import { normalizeLawName } from '../lawgokr/lawgokr-search-rank';

/**
 * 등록 법령 사전(T-165, SRS LAW-25) — 인용 찾기는 본문에서 '법으로 끝나는 낱말'을 짐작하지 않고, 등록된 법령의 제명과 약칭을 찾는다.
 * 두 글자 제명(상법·민법), 띄어 쓴 제명('개인정보 보호법'), '…에 관한 법률', 약칭(LAW-16)이 모두 같은 길로 잡힌다.
 * 법령은 회사 공용 자료(ADR-0020)라 사전에 회사 경계가 없다. DB 를 모르는 순수 함수다.
 */

export interface LawDictEntry {
  id: string;
  lawName: string;
  /** 법제처 약칭 — 없으면 null */
  shortTitle?: string | null;
}

/** 제명 그대로 / 약칭 / '(이하 "법"이라 한다)' 같은 줄임 / 같은 법·동법 */
export type CitationVia = 'name' | 'abbr' | 'alias' | 'same';

export interface DictHit {
  law: LawDictEntry;
  via: CitationVia;
  /** 이 조문이 아니라 같은 규정의 앞 조문에서 정한 줄임말로 가리켰다(T-166) — 조문 안에서 정한 줄임말보다 한 단계 덜 확실하다 */
  carried?: boolean;
}

export interface DictName {
  /** 공백·가운뎃점을 뺀 견줄 꼴 */
  key: string;
  /** 이 이름을 쓰는 법령 — 같은 이름의 법령 행이 여럿이면 모두(지금까지처럼 전부 추천한다) */
  hits: DictHit[];
}

export interface LawDictionary {
  /** 긴 이름부터 — 시행령·시행규칙이 부모 법보다 먼저 맞는다 */
  names: DictName[];
  byKey: Map<string, DictName>;
}

export type DecreeKind = '시행령' | '시행규칙';
const DECREE_SUFFIX = /^(.*?)\s*(시행령|시행규칙)$/;

/** 견줄 꼴이 이보다 짧은 이름은 사전에 넣지 않는다 — 한 글자 약칭은 어디에나 걸린다 */
const MIN_KEY = 2;

export function compileLawDictionary(laws: LawDictEntry[]): LawDictionary {
  const byKey = new Map<string, DictName>();
  const add = (raw: string | null | undefined, law: LawDictEntry, via: CitationVia) => {
    const key = normalizeLawName(raw);
    if (key.length < MIN_KEY) return;
    let slot = byKey.get(key);
    if (!slot) {
      slot = { key, hits: [] };
      byKey.set(key, slot);
    }
    if (!slot.hits.some((h) => h.law.id === law.id)) slot.hits.push({ law, via });
  };
  // 제명을 먼저 넣는다 — 약칭이 제명과 같은 글자면 제명으로 찾은 것으로 적는다
  for (const law of laws) add(law.lawName, law, 'name');
  for (const law of laws) add(law.shortTitle, law, 'abbr');
  const names = [...byKey.values()].sort((a, b) => b.key.length - a.key.length || (a.key < b.key ? -1 : 1));
  return { names, byKey };
}

/** 본문이 가리킨 법령 — 등록된 법령(같은 이름이면 여럿)이거나, 이름만 아는 미등록 법령 */
export type LawTarget = { kind: 'registered'; hits: DictHit[] } | { kind: 'unregistered'; name: string };

/** 제명으로 등록된 법령 — 시행령·부모 법을 이름으로 찾을 때 */
function byLawName(dict: LawDictionary, lawName: string): LawDictEntry[] {
  return (dict.byKey.get(normalizeLawName(lawName))?.hits ?? []).filter((h) => h.via === 'name').map((h) => h.law);
}

/**
 * 이 법령의 시행령·시행규칙 — 제명('○○법 시행령')으로 찾는다. 등록돼 있지 않으면 부모 법에 잇지 않고 미등록 이름으로 돌려준다
 * (부모 법 제5조와 시행령 제5조는 다른 조항이다). 찾은 길(via)은 부모를 찾은 길을 그대로 물려받는다
 */
export function decreeOf(dict: LawDictionary, target: LawTarget, kind: DecreeKind): LawTarget {
  if (target.kind === 'unregistered') return { kind: 'unregistered', name: `${target.name} ${kind}` };
  const hits: DictHit[] = [];
  for (const parent of target.hits) {
    for (const law of byLawName(dict, `${parent.law.lawName}${kind}`)) {
      if (!hits.some((h) => h.law.id === law.id)) hits.push({ ...parent, law });
    }
  }
  return hits.length ? { kind: 'registered', hits } : { kind: 'unregistered', name: `${target.hits[0].law.lawName} ${kind}` };
}

/**
 * '같은 법'이 가리키는 법 — 앞 법령이 시행령·시행규칙이면 그 부모 법이다('근로기준법 시행령 제5조 및 같은 법 제60조').
 * 부모가 등록돼 있지 않으면 미등록 이름으로
 */
export function actOf(dict: LawDictionary, target: LawTarget): LawTarget {
  if (target.kind === 'unregistered') {
    const m = DECREE_SUFFIX.exec(target.name);
    return m ? { kind: 'unregistered', name: m[1] } : target;
  }
  const first = DECREE_SUFFIX.exec(target.hits[0].law.lawName);
  if (!first) return target;
  const hits: DictHit[] = [];
  for (const h of target.hits) {
    const m = DECREE_SUFFIX.exec(h.law.lawName);
    if (!m) continue;
    for (const law of byLawName(dict, m[1])) {
      if (!hits.some((x) => x.law.id === law.id)) hits.push({ ...h, law });
    }
  }
  return hits.length ? { kind: 'registered', hits } : { kind: 'unregistered', name: first[1] };
}

/** 찾은 길을 하나로 — 같은 법·줄임으로 가리킨 법령은 어떻게 등록 이름과 맞았든 그 길로 적는다(앞 조문에서 넘어온 표시는 남긴다) */
export function withVia(target: LawTarget, via: CitationVia): LawTarget {
  return target.kind === 'registered' ? { kind: 'registered', hits: target.hits.map((h) => ({ ...h, via })) } : target;
}

/** 조문을 넘어 이어 주는 줄임말(T-166) — 줄임말 → 가리키는 법령 */
export type KnownAliases = ReadonlyMap<string, LawTarget>;

/**
 * 뒤 조문으로 넘길 줄임말 — 가리키는 법령마다 '앞 조문에서 넘어왔다'고 표시한다. 정의한 조문에서는 바로 옆의 제명이 근거지만, 뒤
 * 조문에서는 그 사이 다른 뜻으로 쓰였을 수 있어 한꺼번에 확정하지 않고 신뢰도를 낮춘다(law-citation-resolve)
 */
export function carriedAliases(aliases: KnownAliases): Map<string, LawTarget> {
  const out = new Map<string, LawTarget>();
  for (const [alias, target] of aliases) {
    out.set(alias, target.kind === 'registered' ? { kind: 'registered', hits: target.hits.map((h) => ({ ...h, carried: true })) } : target);
  }
  return out;
}
