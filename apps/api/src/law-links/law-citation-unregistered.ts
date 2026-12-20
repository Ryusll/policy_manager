import { normalizeLawName } from '../lawgokr/lawgokr-search-rank';
import { INLINE_SPACE, isInlineSpace } from './law-citation-text';

/**
 * 등록되지 않은 법령 이름 찾기(T-165, SRS LAW-25) — 낫표(「」) 안의 제명, 또는 '…법'·'…법률' 뒤에 조 번호가 오는 것.
 * 사전에 없는 이름이라 짐작이다. 그래서 연결은 만들지 않고 이름과 건수만 돌려준다(화면이 '등록되지 않은 법령'으로 보여 주고
 * 등록을 권한다 — T-166). DB 를 모르는 순수 함수다.
 *
 * 이름을 덜 읽는 쪽이 넘치게 읽는 쪽보다 낫다 — 법제처 검색은 이름의 일부로도 찾지만, 문장의 다른 낱말이 섞인 이름으로는 아무것도
 * 찾지 못한다. 그래서 앞으로 넓혀 읽는 것은 확실한 경우('…에 관한 법률', '개인정보 보호법' 같은 갈래 낱말)뿐이다.
 */

export interface UnregisteredLaw {
  name: string;
  /** 본문에 나온 횟수 */
  count: number;
}

export interface NameSpan {
  /** 이름이 시작하는 원문 위치(낫표 안쪽) */
  start: number;
  /** 이름이 끝난 바로 다음 위치(시행령·시행규칙은 넣지 않는다 — 부르는 쪽이 읽는다) */
  end: number;
  /** 보여 줄 이름 — 공백을 한 칸으로 */
  name: string;
}

const S = INLINE_SPACE;
const QUOTED = /[「『]([^「」『』\n]{2,80})[」』]/g;
/** 법령 이름의 끝 — '…법'·'…법률' 과 그 시행령·시행규칙 */
const LAW_END = /(?:법|법률)(\s*(?:시행령|시행규칙))?$/;
/** 낫표 없이 쓴 이름 — 한글로만 이어진 낱말이 '법'·'법률'로 끝나고 바로 뒤에 (시행령·시행규칙) 조 번호가 온다 */
const BARE = new RegExp(`(?<![가-힣])([가-힣]{0,30}(?:법률|법))(?=(?:${S}(?:시행령|시행규칙))?${S}제\\d{1,4}조)`, 'g');

/** 두 글자 제명은 이것뿐이다 — '방법'·'용법'·'위법' 같은 두 글자 낱말을 법령으로 읽지 않으려고 이름을 적어 둔다 */
const SHORT_LAWS = new Set(['민법', '상법', '형법', '헌법']);
/** 이름을 모르는 법을 가리키는 말('동법'·'관계법'·'해당 법률') — 혼자서는 법령 이름이 아니다 */
const GENERIC_WORD =
  /^(?:동|본|같은|해당|당해|이|그|위|상기|모|상위|하위|관련|관계|근거|현행|개별|일반|특별|기본|국내|국제|외국|실정|소관|다른|각)(?:법|법률)$/;
/** '…방법'(사용방법·처리방법) — '감염병예방법'·'소방법' 은 법령이다 */
const GENERIC_TAIL = /(?<![예소])방법$/;

/** 법령 이름으로 볼 수 없는 말인가 — 공백을 뺀 이름으로 잰다 */
function isGeneric(squeezed: string): boolean {
  if (squeezed.length <= 2) return !SHORT_LAWS.has(squeezed);
  return GENERIC_WORD.test(squeezed) || GENERIC_TAIL.test(squeezed);
}

const display = (raw: string) => raw.replace(/\s+/g, ' ').trim();

/** 낫표 안의 법령 이름 — 등록된 이름인지는 부르는 쪽이 사전으로 가린다 */
export function quotedLawNames(text: string): NameSpan[] {
  const out: NameSpan[] = [];
  for (const m of text.matchAll(QUOTED)) {
    const name = display(m[1]);
    const end = LAW_END.exec(name);
    if (!end || isGeneric(name.slice(0, name.length - (end[1]?.length ?? 0)).replace(/\s+/g, ''))) continue;
    const lead = m[1].length - m[1].trimStart().length;
    const start = (m.index ?? 0) + 1 + lead;
    out.push({ start, end: start + m[1].trim().length, name });
  }
  return out;
}

/** 이름 안에 들 수 있는 글자 — 한글·숫자·가운뎃점('5ㆍ18민주화운동') */
const NAME_CHAR = /[가-힣0-9ㆍ·]/;
/**
 * 낱말 하나로 읽는 글자 수의 상한 — 띄어쓰기 없이 이보다 길게 이어진 글은 이름의 낱말이 아니다(가장 긴 제명도 낱말 하나는 스무
 * 자를 넘지 않는다). 상한이 없으면 띄어쓰기 없는 글('1법제1조1법제1조…')에서 이름마다 글 첫머리까지 거꾸로 읽는다(이름 수 × 글 길이)
 */
const WORD_MAX = 40;

/**
 * `pos` 바로 앞의 낱말 — 줄 안의 공백만 건너뛴다. 구두점·괄호·줄바꿈 너머는 보지 않는다. 낱말이 상한보다 길면 없는 것으로 본다
 * (이름을 덜 읽는 쪽으로)
 */
function wordBefore(text: string, pos: number): { start: number; word: string } | null {
  let end = pos;
  while (end > 0 && isInlineSpace(text[end - 1])) end -= 1;
  let start = end;
  while (start > 0 && end - start <= WORD_MAX && NAME_CHAR.test(text[start - 1])) start -= 1;
  return start === end || end - start > WORD_MAX ? null : { start, word: text.slice(start, end) };
}

/** '…에 관한 법률'·'…을 위한 특별법' 의 뒷부분 — 이 낱말들은 앞말 없이는 이름이 되지 않는다 */
const FORMAL_BASE = /^(?:법|법률|특별법|특례법|기본법|특별조치법|임시조치법|임시특례법)$/;
const FORMAL_LINK = /^(?:관한|위한|대한)$/;
const GLUED_FORMAL = /^(관한|위한|대한)(법|법률|특별법|특례법|기본법)$/;
/** 앞말과 띄어 쓰는 갈래 낱말('개인정보 보호법'·'청년고용촉진 특별법') — 앞 낱말 하나까지 이름으로 읽는다 */
const TYPE_WORD =
  /^(?:보호|기본|특별|특례|진흥|촉진|지원|육성|관리|사업|이용|처벌|방지|금지|규제|안전|보장|보상|구제|조정|정비|개발|증진|예방|평가|설치|운영|조직|절차|처리|거래)법$/;

const LAWISH_END = /(?:법|법률|령|규칙|규정)$/;
/** 이름 앞에 놓여 이름을 꾸미거나 잇는 말 — 이름의 일부가 아니다 */
const NOT_NAME_WORD = new Set(['및', '또는', '그리고', '다만', '단', '또한', '관련', '관계', '해당', '당해', '현행', '개정', '종전', '상기', '같은', '다른']);
/** 문장의 조사로 끝나는 낱말('회사는'·'직원이') — 그 앞은 이름이 아니다. '…의'·'… 등'은 이름 안에서 잇는 말이라 남긴다 */
const PARTICLE_END = /[은는이가을를에로와과도만며고서여]$/;

/** 이름 안의 낱말로 볼 수 있는가 — 확실하지 않으면 아니라고 한다(이름을 덜 읽는 쪽으로) */
function isNameWord(word: string): boolean {
  // 조 번호('제5조')는 앞 인용의 끝이다
  if (word.length < 2 || NOT_NAME_WORD.has(word) || LAWISH_END.test(word) || /^제\d/.test(word)) return false;
  if (/(?:의|등|등의|등에)$/.test(word)) return true;
  return !PARTICLE_END.test(word);
}

const MAX_NAME_WORDS = 8;
type Taken = (start: number, end: number) => boolean;

/**
 * '…에 관한 법률' 꼴 이름이 시작하는 자리. '관한' 바로 앞 낱말('…에')은 늘 이름이다 — 없으면 -1.
 * 그 앞으로는 이름 낱말이 이어지는 동안만 넓힌다. '및'은 그 앞이 이름 낱말일 때만 넘는다('독점규제 및 공정거래에 관한 법률')
 */
function formalNameStart(text: string, linkStart: number, taken: Taken): number {
  const first = wordBefore(text, linkStart);
  if (!first || taken(first.start, linkStart)) return -1;
  let start = first.start;
  for (let n = 1; n < MAX_NAME_WORDS; n += 1) {
    const prev = wordBefore(text, start);
    if (!prev || taken(prev.start, start)) break;
    if (prev.word === '및') {
      const before = wordBefore(text, prev.start);
      if (!before || taken(before.start, prev.start) || !isNameWord(before.word)) break;
      start = before.start;
      n += 1;
    } else if (isNameWord(prev.word)) {
      start = prev.start;
    } else {
      break;
    }
  }
  return start;
}

/**
 * 낫표 없이 쓴 미등록 법령 이름 — 바로 뒤에 조 번호가 오는 것만. `taken` 은 이미 다른 이름이 차지한 자리인지 알려 준다
 * (등록된 이름·같은 법·줄임말이 먼저다)
 */
export function bareLawNames(text: string, taken: Taken): NameSpan[] {
  const out: NameSpan[] = [];
  for (const m of text.matchAll(BARE)) {
    const baseStart = m.index ?? 0;
    const end = baseStart + m[1].length;
    if (taken(baseStart, end)) continue;
    const glued = GLUED_FORMAL.exec(m[1]);
    const before = glued ? null : wordBefore(text, baseStart);
    let start = baseStart;
    if (glued || (before && FORMAL_LINK.test(before.word) && FORMAL_BASE.test(m[1]))) {
      start = formalNameStart(text, glued ? baseStart : before.start, taken);
      if (start < 0) continue;
    } else if (TYPE_WORD.test(m[1]) && before && isNameWord(before.word) && !taken(before.start, baseStart)) {
      start = before.start;
    } else if (isGeneric(m[1])) {
      continue;
    }
    out.push({ start, end, name: display(text.slice(start, end)) });
  }
  return out;
}

/** 조문 여럿의 미등록 법령을 하나로 — 공백·가운뎃점을 빼고 같은 이름이면 건수를 더한다. 많이 나온 것부터(같으면 이름 순) */
export function mergeUnregistered(lists: UnregisteredLaw[][]): UnregisteredLaw[] {
  const byKey = new Map<string, UnregisteredLaw>();
  for (const list of lists) {
    for (const u of list) {
      const key = normalizeLawName(u.name);
      const slot = byKey.get(key);
      if (slot) slot.count += u.count;
      else byKey.set(key, { name: u.name, count: u.count });
    }
  }
  return [...byKey.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ko'));
}
