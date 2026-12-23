import { normalizeLawName } from '../lawgokr/lawgokr-search-rank';

/**
 * 법령 인용 찾기(T-165, SRS LAW-25)가 함께 쓰는 글자 다루기 — DB 를 모르는 순수 함수.
 *
 * 법령 이름은 공백·가운뎃점을 빼고 견준다('개인정보보호법' = '개인정보 보호법'). 견주는 꼴은 법령명 검색(T-210)의
 * `normalizeLawName` 하나다 — 본문은 글자마다 같은 함수를 거쳐, 견준 자리가 원문 어디인지(`at`)를 함께 들고 다닌다.
 * 근거 문구는 늘 원문 조각이어야 해서다(본문에 있는지 재는 `evidenceInContent` 는 공백만 무시한다).
 */

const HANGUL_FIRST = 0xac00;
const HANGUL_LAST = 0xd7a3;

/** 한글 음절인가 — 이름 바로 앞뒤 글자가 한글이면 다른 낱말의 일부다 */
export function isHangul(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= HANGUL_FIRST && code <= HANGUL_LAST;
}

/**
 * 줄을 넘지 않는 공백(정규식 조각). 이름과 조 번호 사이, 조 번호끼리는 이 공백만 넘는다 — 줄을 넘겨 이으면 앞줄 끝의 법령
 * 이름과 다음 줄 첫머리의 회사 조 번호('제3조에 따른 …')가 한 인용으로 붙는다
 */
export const INLINE_SPACE = '[ \\t\\u00a0\\u3000]*';
/** 위 정규식과 같은 글자 — 공백·탭·줄 안 바꾸는 공백(00A0)·전각 공백(3000). 눈에 보이지 않는 글자를 소스에 그대로 두지 않으려고 코드로 적는다 */
const INLINE_SPACE_CHARS = String.fromCharCode(0x20, 0x09, 0xa0, 0x3000);
export const isInlineSpace = (ch: string | undefined): boolean => !!ch && INLINE_SPACE_CHARS.includes(ch);

export const OPEN_QUOTES = '「『';
export const CLOSE_QUOTES = '」』';

export interface Squeezed {
  /** 공백·가운뎃점을 뺀 견줄 꼴 */
  key: string;
  /** key 의 글자마다 원문 위치 */
  at: number[];
}

/** 본문을 견줄 꼴로 — 글자마다 `normalizeLawName` 을 거친다(한글 음절·숫자·영문 소문자는 그대로라 바로 싣는다) */
export function squeeze(text: string): Squeezed {
  const out: string[] = [];
  const at: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const code = ch.charCodeAt(0);
    const plain = (code >= HANGUL_FIRST && code <= HANGUL_LAST) || (code >= 0x30 && code <= 0x39) || (code >= 0x61 && code <= 0x7a);
    const kept = plain ? ch : normalizeLawName(ch);
    for (const k of kept) {
      out.push(k);
      at.push(i);
    }
  }
  return { key: out.join(''), at };
}

/**
 * 이름 바로 뒤에 붙어도 되는 말 — 조사와 '상'·'등'·'및', 그리고 '령'('근로기준법령' — 그 법과 시행령을 함께 이르는 말).
 * 그 밖의 한글이 붙으면 다른 낱말이다('의료법인'·'변호사법률사무소'의 의료법·변호사법)
 */
const ATTACHED_OK = /^(?:[은는이가을를의에과와도만상등및로령]|으로|또는|보다)/;

/** 이 자리에서 이름이 끝나는가 — 한글이 아니거나, 조사가 붙었다 */
export function endsWord(text: string, pos: number): boolean {
  return !isHangul(text[pos]) || ATTACHED_OK.test(text.slice(pos, pos + 2));
}

/** 언급 근거 문구가 멈추는 글자 — 공백·구두점·괄호·낫표·가운뎃점 */
const TAIL_STOP = /[\s,，.。;:()（）「」『』"'“”‘’[\]·ㆍ‧∙]/;
const CONNECTOR = /^(?:및|또는|그리고)$/;
const PARTICLE_MAX = 10;
const WORD_MAX = 15;

/**
 * 법령 단위 언급의 근거 문구가 끝나는 자리 — 이름에 붙은 조사와 그다음 낱말 하나까지('근로기준법에 준하여').
 * 이름만으로는 무슨 문맥인지 알 수 없고, 문장 전체는 그 문장이 조금만 바뀌어도 달라진다. `limit`(문장 끝·다음 법령 이름)을 넘지 않는다
 */
export function mentionTail(text: string, pos: number, limit: number): number {
  let i = pos;
  const run = (max: number) => {
    const from = i;
    while (i < limit && i - from < max && !TAIL_STOP.test(text[i])) i += 1;
    return i - from;
  };
  run(PARTICLE_MAX);
  const afterParticle = i;
  let j = i;
  while (j < limit && isInlineSpace(text[j])) j += 1;
  if (j === i || j >= limit) return afterParticle;
  i = j;
  // 다음 낱말이 이음말이면('근로기준법 및 …') 이름에서 끝낸다 — '근로기준법 및'은 문맥이 아니다
  return run(WORD_MAX) > 0 && !CONNECTOR.test(text.slice(j, i)) ? i : afterParticle;
}

const SENTENCE_END = /[.?!。](?=\s|$)|\n/g;

/**
 * `pos` 가 든 문장이 끝나는 자리(마침표·줄바꿈의 위치, 없으면 글 끝)를 알려 주는 함수 — 문장을 자르는 규칙은 개정 초안의
 * `sentenceRanges`(amendment-text)와 같다. 인용 뒤의 서술어('준용한다'·'적용하지 아니한다')는 이 자리까지만 본다.
 *
 * 글을 한 번만 훑어 문장 끝을 모아 두고 자리마다 이분 탐색한다. 인용마다 그 자리부터 다시 찾으면, 마침표 없이 인용이 수만 번
 * 이어진 글에서 인용마다 글 끝까지 훑게 된다(인용 수 × 글 길이)
 */
export function sentenceEnds(text: string): (pos: number) => number {
  const ends: number[] = [];
  for (const m of text.matchAll(SENTENCE_END)) ends.push(m.index ?? 0);
  return (pos) => {
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ends[mid] < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo < ends.length ? ends[lo] : text.length;
  };
}
