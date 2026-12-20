import { INLINE_SPACE } from './law-citation-text';

/**
 * 줄임말(T-165·T-166, SRS LAW-25) — '(이하 "법"이라 한다)' 로 정한 말과 그 말이 쓰인 자리. DB 를 모르는 순수 함수다.
 *
 * 여기 정규식은 글 길이에 비례하는 시간 안에 끝나야 한다 — 찾기는 요청을 받는 줄기에서 돌고 본문은 20만 자까지 들어온다. 그래서
 * 길이 제한 없는 공백(`S`)과 맞닿은 묶음은 공백으로 시작하거나 끝나지 못하게 적는다. 둘이 같은 공백을 나눠 가질 수 있으면 안 맞는
 * 글에서 나누는 길을 모두 해 본다(공백 수의 제곱 — 시험 lawCitationFindPerf 가 잰다).
 */

const S = INLINE_SPACE;
/** `S` 가 넘는 글자 — 글자 묶음 안에 적을 꼴 */
const SPACE_CHARS = ' \\t\\u00a0\\u3000';
const QUOTE_ANY = `"“”'‘’「」『』`;
/** '(이하 "법"이라 한다)' — 따옴표 없이 쓴 것('(이하 법이라 한다)')과 따옴표만 쓴 것('(이하 "법")')도 읽는다 */
const CALLED = `${S}(?:이라|라)${S}(?:고${S})?(?:한다|함|칭한다|약칭한다|부른다)`;
/** 따옴표 안의 줄임말 — 1~20자. 첫 글자와 끝 글자는 공백이 아니다(앞뒤 공백은 `S` 가 넘는다) */
const QUOTED_ALIAS = `[^${QUOTE_ANY}\\n${SPACE_CHARS}](?:[^${QUOTE_ANY}\\n]{0,18}[^${QUOTE_ANY}\\n${SPACE_CHARS}])?`;
const ALIAS_BODY = `[(（]${S}이하${S}(?:[${QUOTE_ANY}]${S}(${QUOTED_ALIAS})${S}[${QUOTE_ANY}](?:${CALLED})?|([가-힣A-Za-z0-9]{1,12}?)${CALLED})[^()（）\\n]{0,12}[)）]`;
const ALIAS_DEF = new RegExp(`^${S}${ALIAS_BODY}`);
const ALIAS_ANYWHERE = new RegExp(ALIAS_BODY, 'g');
const ALIAS_ONCE = new RegExp(ALIAS_BODY);
/** 이름 뒤에서 정의를 찾는 창 — 정의는 이름 바로 뒤에 붙는다 */
const DEF_WINDOW = 60;

const aliasOf = (m: RegExpMatchArray): string => (m[1] ?? m[2]).trim();

/** 글에 줄임말 정의가 있는가 — 앞 조문들에서 정의만 모을 때(조문 하나 찾기) 정의가 없는 조문은 훑지 않는다 */
export const definesAlias = (text: string | null | undefined): boolean => !!text && ALIAS_ONCE.test(text);

/** `pos` 에서 바로 시작하는 정의 — 정한 말과 정의가 차지한 글자 수 */
export function aliasDefinedAt(text: string, pos: number): { alias: string; length: number } | null {
  const m = ALIAS_DEF.exec(text.slice(pos, pos + DEF_WINDOW));
  return m ? { alias: aliasOf(m), length: m[0].length } : null;
}

/** 글에서 정한 말 모두, 글 순서대로 — 법령 이름에 붙지 않은 것('(이하 "회사"라 한다)')도 든다 */
export function aliasesDefinedIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(ALIAS_ANYWHERE)) out.push(aliasOf(m));
  return out;
}

/**
 * 한 규정에서 뒤로 이어 주는 줄임말 수의 상한 — 줄임말은 조문마다 통째로 넘겨받고 넘겨준다. 법령 이름에 붙여 정한 말이 한 규정에
 * 이만큼 있을 일은 없다(큰 법률도 수십 개다). 넘으면 먼저 정한 것만 잇는다(이미 있는 말의 뜻은 바꿀 수 있다)
 */
export const ALIAS_MAX = 200;

/** (시행령·시행규칙과) 조 번호가 바로 뒤따르는가 — 같은 법·줄임말은 조 번호가 올 때만 읽는다('법'은 어디에나 있는 낱말이다) */
const REFS_AHEAD = new RegExp(`^(?:${S}(?:시행령|시행규칙))?${S}제\\d{1,4}조`);
/** 조 번호를 찾는 창 — 이름 끝에서 이 글자 수 안에 조 번호가 끝나야 한다 */
const AHEAD_WINDOW = 24;
const ARTICLE_NO = /제\d{1,4}조/g;

export const refsAhead = (text: string, pos: number): boolean => REFS_AHEAD.test(text.slice(pos, pos + AHEAD_WINDOW));

/**
 * `refsAhead` 가 참인 자리 모두(값 1). 글의 모든 자리에서 재지 않는다 — 조 번호('제N조')마다 그 번호가 창 안에 드는 앞자리만 잰다
 * (그 밖의 자리에서는 참일 수 없다). 한 자리는 한 번만 잰다
 */
export function refsAheadSpots(text: string): Uint8Array {
  const spots = new Uint8Array(text.length + 1);
  for (const m of text.matchAll(ARTICLE_NO)) {
    const at = m.index ?? 0;
    for (let pos = Math.max(at + m[0].length - AHEAD_WINDOW, 0); pos <= at; pos += 1) {
      if (spots[pos] === 0) spots[pos] = refsAhead(text, pos) ? 1 : 2;
    }
  }
  return spots;
}

export interface AliasSpot {
  start: number;
  end: number;
  alias: string;
}

/**
 * 줄임말이 쓰인 자리 — 바로 뒤에 조 번호가 오는 곳만. 긴 줄임말부터(길이가 같으면 준 순서대로), 같은 줄임말은 글 순서대로 준다.
 * 부르는 쪽이 이 순서로 자리를 잡는다(긴 말이 먼저 차지한다).
 *
 * 줄임말마다 글을 처음부터 찾지 않는다 — 조 번호 앞자리마다 거기서 끝나는 줄임말이 있는지를 길이별로 본다. 줄임말마다 찾으면
 * 정의가 수천 개인 글이나 한 글자 줄임말이 글 전체에 깔린 글에서 줄임말 수 × 글 길이만큼 걸린다
 */
export function aliasSpots(text: string, aliases: Iterable<string>): AliasSpot[] {
  const ordered = [...new Set(aliases)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!ordered.length) return [];
  const rank = new Map(ordered.map((alias, i) => [alias, i]));
  const lengths = [...new Set(ordered.map((a) => a.length))];
  const lastChars = new Set(ordered.map((a) => a[a.length - 1]));
  const ahead = refsAheadSpots(text);
  const found: (AliasSpot & { rank: number })[] = [];
  for (let end = 1; end <= text.length; end += 1) {
    if (ahead[end] !== 1 || !lastChars.has(text[end - 1])) continue;
    for (const length of lengths) {
      if (length > end) continue;
      const alias = text.slice(end - length, end);
      const at = rank.get(alias);
      if (at !== undefined) found.push({ start: end - length, end, alias, rank: at });
    }
  }
  return found.sort((a, b) => a.rank - b.rank || a.start - b.start).map(({ start, end, alias }) => ({ start, end, alias }));
}
