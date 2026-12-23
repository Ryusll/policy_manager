import { normalizeLawName } from '../lawgokr/lawgokr-search-rank';
import { ALIAS_MAX, aliasDefinedAt, aliasesDefinedIn, aliasSpots, refsAhead } from './law-citation-alias';
import { type CitationContext, isLinkOnly, readContext } from './law-citation-context';
import { actOf, carriedAliases, decreeOf, type DecreeKind, type KnownAliases, type LawDictEntry, type LawDictionary, type LawTarget, withVia } from './law-citation-dict';
import { type LawRef, type ParsedRef, parseRefs, type RefRule } from './law-citation-refs';
import { CLOSE_QUOTES, endsWord, INLINE_SPACE, isHangul, mentionTail, OPEN_QUOTES, sentenceEnds, squeeze } from './law-citation-text';
import { bareLawNames, mergeUnregistered, quotedLawNames, type UnregisteredLaw } from './law-citation-unregistered';

export { definesAlias } from './law-citation-alias';

/**
 * 조문 글에서 법령 인용 찾기(T-165, SRS LAW-25) — DB 를 모르는 순수 함수.
 *
 * 예전 정규식(T-101)은 '[가-힣]{2,20}법 제N조' 꼴만 잡아 두 글자 제명('상법 제363조')과 조 번호 없는 언급('근로기준법에
 * 준하여')을 놓쳤고, 등록 법령과 이름이 글자 하나까지 같아야 이어졌다. 여기서는 등록 법령의 제명·약칭을 본문에서 찾는다:
 *  ① 낫표 안의 미등록 이름 → ② 등록된 이름(긴 것부터 — 시행령이 부모 법보다 먼저) → ③ 같은 법·동법 → ④ '(이하 "법"이라 한다)' 줄임
 *  → ⑤ 낫표 없는 미등록 이름. 먼저 잡힌 자리는 다시 보지 않는다. 그 뒤 글 순서대로 걸으며 가리키는 법령을 풀고 조 번호를 읽는다.
 *
 * 근거 문구는 늘 원문 조각이다 — 견줄 때만 공백·가운뎃점을 뺀다(law-citation-text).
 */

export interface FoundRef {
  ref: LawRef;
  rule: RefRule;
  /** 범위의 끝일 때 그 범위가 시작한 번호 */
  from?: LawRef;
  /** 이름부터 이 번호까지의 원문 조각 */
  evidenceText: string;
}

/** 법령 하나와 그 뒤의 조 번호들 */
export interface FoundGroup {
  target: LawTarget;
  refs: FoundRef[];
  context: CitationContext;
}

/** 조 번호 없이 법령 이름만 나온 곳 */
export interface FoundMention {
  law: LawDictEntry;
  evidenceText: string;
}

export interface FoundCitations {
  groups: FoundGroup[];
  /** 법령마다 하나 — 글에서 처음 나온 곳 */
  mentions: FoundMention[];
  unregistered: UnregisteredLaw[];
  /** 같은 규정의 뒤 조문으로 넘길 줄임말(T-166) — 넘어온 것에 이 조문 본문에서 정한 것을 덮어쓴 것 */
  aliases: Map<string, LawTarget>;
}

const S = INLINE_SPACE;
const DECREE = new RegExp(`^${S}(시행령|시행규칙)`);
const DECREE_END = /(?:시행령|시행규칙)$/;
/** 이름에 바로 붙여 쓴 시행령·조 번호('근로기준법시행령'·'근로기준법제60조') — 조사가 아니어도 이름은 거기서 끝난다 */
const GLUED_FOLLOW = /^(?:시행령|시행규칙|제\d{1,4}조)/;
const SAME_LAW = new RegExp(`(?<![가-힣])(?:같은|동)${S}(?:법률|법)`, 'g');
/** 등록된 이름에 붙여 쓴 꾸밈말('현행근로기준법') — 다른 법령이 아니다 */
const ATTACHED_PREFIX = /^(?:구|신|현행|개정|종전)$/;
/** 이보다 짧은 이름은 붙여 쓴 것만 맞춘다 — '상 법'처럼 사이가 뜬 두 글자를 제명으로 읽지 않는다 */
const SHORT_KEY = 3;

interface Tail {
  /** 닫는 낫표·시행령까지 읽고 난 자리 */
  pos: number;
  /** 이름을 감싼 낫표가 닫혔는가 — 그러면 근거 문구가 여는 낫표부터 시작한다 */
  closed: boolean;
  decree: DecreeKind | null;
}

/** 이름 뒤에 붙는 것 — 닫는 낫표와 시행령·시행규칙(`「근로기준법」 시행령`·`「근로기준법 시행령」`) */
function tailOf(text: string, start: number, end: number): Tail {
  const quoted = OPEN_QUOTES.includes(text[start - 1] ?? ' ');
  let pos = end;
  let closed = false;
  const close = () => {
    if (quoted && !closed && CLOSE_QUOTES.includes(text[pos] ?? ' ')) {
      pos += 1;
      closed = true;
    }
  };
  close();
  const m = DECREE.exec(text.slice(pos, pos + 12));
  if (m) {
    pos += m[0].length;
    close();
  }
  return { pos, closed, decree: m ? (m[1] as DecreeKind) : null };
}

interface Occurrence {
  start: number;
  tail: Tail;
  /** 이름으로 찾은 법령. 줄임말이면 `alias`, 둘 다 없으면 같은 법·동법 */
  target?: LawTarget;
  alias?: string;
}

function prefixedRegistered(name: string, dict: LawDictionary): boolean {
  const key = normalizeLawName(name);
  return [1, 2].some((i) => i < key.length && ATTACHED_PREFIX.test(key.slice(0, i)) && dict.byKey.has(key.slice(i)));
}

/** 법령을 가리키는 자리들 — 글 순서대로 */
function occurrencesOf(text: string, dict: LawDictionary, knownAliases: Iterable<string>): Occurrence[] {
  const used = new Uint8Array(text.length);
  const taken = (s: number, e: number) => used.subarray(Math.max(s, 0), e).some((u) => u === 1);
  const occs: Occurrence[] = [];
  const add = (start: number, end: number, who: Pick<Occurrence, 'target' | 'alias'>, from = start) => {
    const tail = tailOf(text, start, end);
    used.fill(1, Math.max(from, 0), tail.pos);
    occs.push({ start, tail, ...who });
  };

  // ① 낫표 안의 미등록 이름. 등록된 이름(과 그 시행령)이면 ②가 읽는다. 낫표째 자리를 잡아, 등록된 이름이 긴 이름의 끝부분으로 맞지 않게 한다
  for (const q of quotedLawNames(text)) {
    const key = normalizeLawName(q.name);
    if (dict.byKey.has(key) || dict.byKey.has(key.replace(DECREE_END, ''))) continue;
    add(q.start, q.end, { target: { kind: 'unregistered', name: q.name } }, q.start - 1);
  }

  // ② 등록된 이름 — 바로 앞 글자가 한글이면 다른 낱말의 일부다('통상법'의 상법). 공백은 건너뛰지 않는다('구 근로기준법'은 잡는다)
  const sq = squeeze(text);
  const chars = new Set(sq.key);
  for (const name of dict.names) {
    const len = name.key.length;
    if (!chars.has(name.key[0]) || !chars.has(name.key[len - 1])) continue;
    for (let k = sq.key.indexOf(name.key); k >= 0; k = sq.key.indexOf(name.key, k + 1)) {
      const start = sq.at[k];
      const end = sq.at[k + len - 1] + 1;
      if (isHangul(text[start - 1]) || taken(start, end)) continue;
      if (len <= SHORT_KEY && end - start !== len) continue;
      if (!endsWord(text, end) && !GLUED_FOLLOW.test(text.slice(end, end + 8))) continue;
      add(start, end, { target: { kind: 'registered', hits: name.hits } });
    }
  }

  // ③ 같은 법·동법
  for (const m of text.matchAll(SAME_LAW)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (!taken(start, end) && refsAhead(text, end)) add(start, end, {});
  }

  // ④ 줄임말 — 이 글에서 정의한 것과 앞 글(본문 → 메모)에서 넘어온 것. 어느 법령의 줄임인지는 걸으면서 정해진다
  for (const spot of aliasSpots(text, [...knownAliases, ...aliasesDefinedIn(text)])) {
    if (!isHangul(text[spot.start - 1]) && !taken(spot.start, spot.end)) add(spot.start, spot.end, { alias: spot.alias });
  }

  // ⑤ 낫표 없는 미등록 이름
  for (const b of bareLawNames(text, taken)) {
    if (prefixedRegistered(b.name, dict)) continue;
    const known = dict.byKey.get(normalizeLawName(b.name));
    add(b.start, b.end, { target: known ? { kind: 'registered', hits: known.hits } : { kind: 'unregistered', name: b.name } });
  }
  return occs.sort((a, b) => a.start - b.start);
}

interface ScanState {
  /** 바로 앞에 나온 법령 — 같은 법·동법이 가리킨다 */
  last: LawTarget | null;
  aliases: Map<string, LawTarget>;
}

interface Collected {
  groups: FoundGroup[];
  mentions: Map<string, FoundMention>;
  unregistered: UnregisteredLaw[];
}

interface Item {
  /** 근거 문구가 시작하는 자리 */
  start: number;
  /** 이름(낫표·시행령·줄임 정의까지)이 끝난 자리 */
  nameEnd: number;
  /** 조 번호까지 끝난 자리 */
  end: number;
  target: LawTarget;
  refs: ParsedRef[];
  /** 이름을 적어 가리켰는가(같은 법·줄임말이 아니다) */
  named: boolean;
}

function scanPart(text: string, dict: LawDictionary, state: ScanState, out: Collected): void {
  const items: Item[] = [];
  for (const occ of occurrencesOf(text, dict, state.aliases.keys())) {
    // 이름이 아니면 가리키는 말이다 — 줄임말은 정의해 둔 법령, 같은 법·동법은 바로 앞 법령(시행령이면 그 부모 법)
    const pointed = () => (occ.alias ? state.aliases.get(occ.alias) : state.last ? withVia(actOf(dict, state.last), 'same') : undefined);
    let target = occ.target ?? pointed();
    // 가리킬 법령이 아직 없다 — 앞에 법령이 없는 '같은 법', 법령에 붙지 않은 '(이하 "회사"라 한다)'
    if (!target) continue;
    if (occ.tail.decree) target = decreeOf(dict, target, occ.tail.decree);
    let pos = occ.tail.pos;
    const def = occ.target ? aliasDefinedAt(text, pos) : null;
    if (def) {
      // 이어 주는 줄임말 수에는 상한이 있다 — 넘으면 새 말은 받지 않는다(이미 있는 말의 뜻은 바꾼다)
      if (def.alias && (state.aliases.has(def.alias) || state.aliases.size < ALIAS_MAX)) state.aliases.set(def.alias, withVia(target, 'alias'));
      pos += def.length;
    }
    state.last = target;
    const parsed = parseRefs(text, pos);
    const start = occ.tail.closed ? occ.start - 1 : occ.start;
    items.push({ start, nameEnd: pos, end: parsed?.end ?? pos, target, refs: parsed?.refs ?? [], named: !!occ.target });
  }

  if (!items.length) return;

  // 서술어는 뒤에 온다 — 뒤에서부터 읽어, 이음말로만 이어진 인용('상법 제5조와 민법 제3조는 적용하지 아니한다')은 뒤 인용의 문맥을 함께 쓴다
  // 조 번호 없는 언급의 문맥도 읽어 둔다 — 앞 인용이 물려받을 수 있다('상법 제5조와 근로기준법은 적용하지 아니한다')
  const sentenceEnd = sentenceEnds(text);
  const contexts: CitationContext[] = [];
  const limits: number[] = [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const it = items[i];
    const next = items[i + 1];
    const stop = sentenceEnd(it.end);
    const together = !!next && next.start < stop;
    limits[i] = together ? next.start : stop;
    const window = text.slice(it.end, limits[i]);
    contexts[i] = together && isLinkOnly(window) ? contexts[i + 1] : readContext(window);
  }

  items.forEach((it, i) => {
    if (it.target.kind === 'unregistered') out.unregistered.push({ name: it.target.name, count: 1 });
    if (it.refs.length) {
      const refs = it.refs.map((r) => ({ ref: r.ref, rule: r.rule, from: r.from, evidenceText: text.slice(it.start, r.end) }));
      out.groups.push({ target: it.target, refs, context: contexts[i] });
    } else if (it.named && it.target.kind === 'registered') {
      const evidenceText = text.slice(it.start, mentionTail(text, it.nameEnd, limits[i]));
      for (const hit of it.target.hits) {
        if (!out.mentions.has(hit.law.id)) out.mentions.set(hit.law.id, { law: hit.law, evidenceText });
      }
    }
  });
}

/**
 * 글 여럿(본문, 관련 법령 메모)에서 인용을 찾는다. 글마다 따로 읽되(글의 경계를 넘는 이름은 없다) 같은 법·줄임말이 가리키는 법령은
 * 앞 글에서 이어받는다.
 *
 * `known` 은 같은 규정의 앞 조문에서 정한 줄임말이다(T-166) — 사내 규정은 제2조에서 `근로기준법(이하 "법"이라 한다)` 로 정해 두고
 * 뒤 조문에서 '법 제60조'라고 쓴다. 이 조문이 같은 줄임말을 다시 정하면 그 뒤로는 새 뜻이 이긴다. 뒤 조문으로 넘기는 것(`aliases`)은
 * 첫 글(본문)까지 읽은 줄임말이다 — 메모는 규정의 글이 아니라 담당자가 적어 둔 것이라 다른 조문의 뜻을 바꾸지 않는다.
 * '같은 법'은 넘기지 않는다(바로 앞 법령을 가리키는 말이라 조문을 넘으면 뜻이 없다)
 */
export function findLawCitations(texts: (string | null | undefined)[], dict: LawDictionary, known?: KnownAliases): FoundCitations {
  const state: ScanState = { last: null, aliases: new Map(known ?? []) };
  const out: Collected = { groups: [], mentions: new Map(), unregistered: [] };
  let aliases = carriedAliases(state.aliases);
  texts.forEach((text, i) => {
    if (text) scanPart(text, dict, state, out);
    if (i === 0) aliases = carriedAliases(state.aliases);
  });
  return { groups: out.groups, mentions: [...out.mentions.values()], unregistered: mergeUnregistered([out.unregistered]), aliases };
}
