import { DOTS, joKeysOf } from './ask-report-clean';

/**
 * T-209 글 칸 조 번호 거르기(`ask-law-jo-strip.ts`)의 법령 이름 판정 — 이름 맞추기, 줄임말, 이름을 모르는 법, 괄호 안 번호의 주인.
 * DB·AI 를 부르지 않는 순수 함수다(S11 최종 검토 2차에서 거르기 본체의 줄 수 기준으로 떼어 냈다)
 */

/** 법령 이름 뒤 닫는 낫표·따옴표·홑화살괄호('<근로기준법>'·'〈근로기준법〉') */
export const QUOTE_CLOSE = `」』"'”’>〉》`;
export const LAST_WORD = /[가-힣A-Za-z]+$/;

/**
 * '법'으로 끝나도 법령 이름이 아닌 낱말 — '평가방법 제4조'는 회사 문서의 조다. '중대재해법'·'근기법'·'고령자고용법' 같은 약칭은
 * 빼고, '위법'·'불법' 같은 낱말은 넣는다('위법 소지가 있고 시행령 제30조'의 시행령을 '위법 시행령'으로 보지 않게, T-209 마지막 검토)
 */
export const NOT_LAW_NAME = /(?:방법|(?<!근)기법|요법|(?<!고)용법|수법|문법|어법|화법|(?<!재)해법|비법|편법|작법)$|^(?:위법|불법|적법|합법|탈법)$/;
/** 이름을 모르는 '법' — '동법'·'본법'·붙여 쓴 '같은법'·'모법'·'상위법'·'관련법'. 띄어 쓴 '법'·'법률'·'법령'은 앞 낱말로 가른다(`genericLaw`) */
const GENERIC_LAW = /^(?:동|본|같은|해당|당해|이|그|상기|모|상위|하위|관련|관계)(?:법|법률|법령)$/;
const BARE_LAW = /^(?:법|법률|법령)$/;
/** 앞 법령을 가리키는 말 — '같은 법'·'이 법'·'해당 법률'·'관련 법령'·'위의 법률'·'앞서 언급한 법률' */
const POINTING = new Set(['같은', '이', '그', '해당', '당해', '위', '위의', '상기', '상기한', '앞의', '언급한', '동', '본', '관련', '관계', '상위', '하위']);
const PREV_WORD = new RegExp(`([가-힣A-Za-z]+)[${QUOTE_CLOSE}*\\s]*$`);
/**
 * 이름을 모르는 법인가 — '동법'·'본법', 가리키는 말 뒤나 맨 앞의 '법'·'법률'. 띄어 쓴 긴 이름('파견근로자 보호 등에 관한 법률')은
 * 앞 글까지 이름으로 맞춘다(번호만 보면 다른 법의 같은 번호가 남는다, T-209 검토)
 */
export function genericLaw(name: string, before: string): boolean {
  if (GENERIC_LAW.test(name)) return true;
  if (!BARE_LAW.test(name)) return false;
  const prev = PREV_WORD.exec(before)?.[1];
  // 띄어 쓴 긴 이름은 거의 '…에 관한 법률'이다 — 따로 쓴 '법'은 앞 낱말이 '관한'이 아니면 앞 법령을 가리킨다('이 경우 법 제17조')
  if (name === '법') return !prev || !/관한$/.test(prev);
  return !prev || POINTING.has(prev);
}
/**
 * 따로 쓴 시행령의 법 — 앞 글에서 마지막 법령 이름까지('근로기준법 제60조와 같은 법 시행령'의 근로기준법). '동법'·'본법'은 이름이
 * 아니라 그 앞 법령을 가리킨다('근로기준법 제60조 및 동법 시행령'). 없으면 ''
 */
export function decreeLaw(before: string): string {
  let end = 0;
  for (const m of before.matchAll(new RegExp(`[가-힣A-Za-z${DOTS}]+(?:법률|법)(?![가-힣A-Za-z])`, 'g'))) {
    if (!NOT_LAW_NAME.test(m[0]) && !GENERIC_LAW.test(m[0])) end = (m.index ?? 0) + m[0].length;
  }
  return before.slice(0, end);
}
/**
 * 견줄 이름 — 띄어쓰기·낫표·따옴표·굵게·가운뎃점을 빼고 끝의 '법률'을 '법'으로 맞춘다 — '…법률 시행령'도(5차 재검토, '남녀고용평등과 일∙가정 …'·'일가정'·
 * '…에 관한 법'도 같은 법령, T-209 마지막 검토)
 */
export const lawNameKey = (s: string) => s.replace(new RegExp(`[\\s「『<〈《${QUOTE_CLOSE}*${DOTS}]`, 'g'), '').replace(/법률(?=(?:시행령)?$)/, '법');

/**
 * 줄임말이 준 법령 이름의 줄임인가 — 첫 글자와 끝 글자('법률'은 '법')가 같고 글자가 차례대로 들어 있다('근기법'·'중처법'·
 * '개인정보법'). 법제처 약칭이 아닌 줄임말 뒤의 준 조 번호를 지우지 않게(T-209 마지막 검토). 두 글자 이름('민법'·'상법'·'형법')은
 * 그 자체가 법령 이름이라 줄임말로 보지 않는다
 */
export function abbreviates(token: string, name: string): boolean {
  // name 은 준 법령 키다 — lawNameKey 로 맞춰 끝의 '법률'은 이미 '법'이다(6차 재검토)
  const full = name;
  if (token.length < 3 || token.length >= full.length || token[0] !== full[0] || token.at(-1) !== full.at(-1)) return false;
  let i = 0;
  for (const ch of full) if (ch === token[i]) i += 1;
  return i === token.length;
}

/**
 * 괄호가 지운 번호의 것인지 — 괄호 첫 번호가 지운 번호와 같으면 그 번호의 것이다('(제99조 단서 참고)'·'(단, 제99조는 …)'·
 * '(같은 법 제99조 …)'·'(영 제99조)'). 다만 그 번호 앞 이름이 바깥과 다른 준 법령이면('(근로자퇴직급여 보장법 제8조 참고)'·
 * '(…에 관한 법률 제8조)') 그 법령의 번호다(`otherLaw`, S11 최종 검토 2차). 첫 번호가 다르면('(…보장법 제4조 및 제8조)'·
 * '(인사규정 제5조 및 제99조)') 지운 번호의 것이 아니다
 */
export function parenOwns(paren: string, key: string | undefined, otherLaw: (before: string) => boolean): boolean {
  if (key === undefined || joKeysOf(paren)[0] !== key) return false;
  const at = paren.search(/(?:제\s*)?\d/);
  return !otherLaw(paren.slice(1, Math.max(at, 1)));
}
