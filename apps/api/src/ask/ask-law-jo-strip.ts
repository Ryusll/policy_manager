import { BRANCH, balanceBold, DOTS, joKeysOf, otherJoKey } from './ask-report-clean';

/**
 * T-207·T-209 글 칸의 '법령 이름 + 조 번호' 거르기(SEARCH-4) — 직답·표의 영역·현재 상태·권고·종합 의견·근거 요약과 법령 칸에서
 * 준 법령 조문 밖의 조 번호를 지운다. 법령 칸에 남은 맨 조 번호는 `ask-report-clean.ts` 의 `stripUngroundedJo` 가 본다.
 * DB·AI 를 부르지 않는 순수 함수다.
 */

/**
 * 조 표기 — '제60조'·'제60조의2'·'제60조제1항제2호'·'제60조항', '제'가 빠진 '60조'도. '60조원'·'1조 원'·'1조 2천억 원'은 금액,
 * '4조 2교대'·'3조 교대'·'2조 맞교대'는 교대 근무라 보지 않는다(T-209 마지막 검토). '제'가 붙은 '제53조 2교대'는 조 번호다(되돌려 보기)
 */
const JO = String.raw`(?:제\s*\d+\s*조|\d+\s*조(?!\s*(?:\d+\s*(?:교대|조|천|백|억|만)|맞교대|교대|격일)))(?!원)(?!\s+원(?![가-힣]))(?:항(?!목))?${BRANCH}(?:\s*제\s*\d+\s*항)?(?:\s*제\s*\d+\s*호)?`;
/** 한 조 표기 안의 범위 — '제60~62조'·'제60-62조'. 양 끝을 함께 판정한다 */
const JO_SPAN = String.raw`(?:제\s*)?\d+\s*(?:~|∼|～|-|–)\s*(?:제\s*)?\d+\s*조(?!원)`;
const ITEM = `(?:${JO_SPAN}|${JO})`;
const ITEM_ALL = new RegExp(ITEM, 'g');
/**
 * 이어 쓴 조 번호 — 나열('및'·쉼표·'또는'·'혹은'·'및/또는'·쉼표 뒤 '및'·'또는'·'그리고'·가운뎃점·빗금)과 범위('부터'·'내지'·'~').
 * 사이의 굵게도 넘는다('**제60조** 및 **제61조**'). '와'·'과'·'-'는 넘지 않는다 — '근로기준법 제60조와 제23조(연차휴가)'의
 * 제23조는 회사 규정의 조일 수 있다(T-209 검토)
 */
const JOIN = String.raw`(?:\*\*)?\s*(?:[,，](?:\s*(?:및\s*/\s*또는|및|또는|혹은|그리고))?|및\s*/\s*또는|및|또는|혹은|그리고|[${DOTS}]|[/／;；]|부터|내지|~|∼|～|에서)\s*(?:\*\*)?`;
/** 범위 — 나열 사이의 '부터'·'내지'·'~'와 한 조 안의 범위. 범위는 한 덩어리로 판정한다 */
const RANGE = /부터|내지|~|∼|～|에서|-|–/;
/** 법령 이름 뒤 닫는 낫표·따옴표·홑화살괄호('<근로기준법>'·'〈근로기준법〉') */
const QUOTE_CLOSE = `」』"'”’>〉》`;

/**
 * 법령 이름(법·법률·법령·시행령·시행규칙으로 끝남) 뒤의 조 번호 — 「」·『』·따옴표·굵게로 감싼 이름, 이름 뒤 '상'·'의'(굵게 안팎),
 * 괄호 안의 조 번호('근로기준법(제60조)'), 조 번호만 굵게로 감싼 꼴, 이어 쓴 번호('제60조 및 제61조')와 범위('제60조부터 제62조까지')도
 * 본다. 이름은 낱말 첫 글자에서만 시작하고, 이름 뒤 공백·괄호·굵게 사이의 공백은 한 번씩만 센다 — 긴 공백·긴 낱말에서 오래 돌지
 * 않게(T-209 마지막 검토)
 */
const LAW_JO_IN_TEXT = new RegExp(
  String.raw`(?<![가-힣A-Za-z${DOTS}])(?<name>[가-힣A-Za-z${DOTS}]*(?:법률|법령|법|시행령|시행규칙))(?<quote>[${QUOTE_CLOSE}]?)(?<nameBold>\*\*)?(?<particle>상|의)?(?<nameBold2>\*\*)?` +
    String.raw`(?<sp>\s*)(?<po>[(（]\s*)?(?<open>\*\*\s*)?(?<list>${ITEM}(?:${JOIN}${ITEM})*)(?<until>\s*까지)?(?<close>\*\*)?` +
    String.raw`(?<tail>\s*)(?<pc>[)）]?)(?<tail2>\s*)`,
  'g',
);
type JoMatch = Record<'name' | 'quote' | 'sp' | 'list' | 'tail' | 'pc' | 'tail2', string> &
  Partial<Record<'nameBold' | 'particle' | 'nameBold2' | 'po' | 'open' | 'until' | 'close', string>>;

/**
 * '법'으로 끝나도 법령 이름이 아닌 낱말 — '평가방법 제4조'는 회사 문서의 조다. '중대재해법'·'근기법'·'고령자고용법' 같은 약칭은
 * 빼고, '위법'·'불법' 같은 낱말은 넣는다('위법 소지가 있고 시행령 제30조'의 시행령을 '위법 시행령'으로 보지 않게, T-209 마지막 검토)
 */
const NOT_LAW_NAME = /(?:방법|(?<!근)기법|요법|(?<!고)용법|수법|문법|어법|화법|(?<!재)해법|비법|편법|작법)$|^(?:위법|불법|적법|합법|탈법)$/;
/** 회사 문서의 시행규칙('여비규정시행규칙 제5조') — 띄어 쓰지 않은 꼴. 띄어 쓴 꼴은 앞 낱말로 본다 */
const COMPANY_RULES = /(?:규정|규칙|지침|세칙|내규|요령|기준)(?:시행령|시행규칙)$/;
/** 따로 쓴 '시행령'·'시행규칙' 앞의 법 — '근로기준법 시행령'·'근로기준법 및 시행령'·'근로기준법과 같은 법 시행령'·'근로기준법 시행령 및 시행규칙' */
const DECREE_OF = new RegExp(String.raw`(?:법|법률|시행령)[${QUOTE_CLOSE}]?(?:\*\*)?\s*(?:(?:및|과|와|,|，|[${DOTS}])\s*)?(?:(?:같은|동|이)\s*법\s*)?$`);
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
function genericLaw(name: string, before: string): boolean {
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
function decreeLaw(before: string): string {
  let end = 0;
  for (const m of before.matchAll(new RegExp(`[가-힣A-Za-z${DOTS}]+(?:법률|법)(?![가-힣A-Za-z])`, 'g'))) {
    if (!NOT_LAW_NAME.test(m[0]) && !GENERIC_LAW.test(m[0])) end = (m.index ?? 0) + m[0].length;
  }
  return before.slice(0, end);
}
/**
 * 견줄 이름 — 띄어쓰기·낫표·따옴표·굵게·가운뎃점을 빼고 끝의 '법률'을 '법'으로 맞춘다('남녀고용평등과 일∙가정 …'·'일가정'·
 * '…에 관한 법'도 같은 법령, T-209 마지막 검토)
 */
export const lawNameKey = (s: string) => s.replace(new RegExp(`[\\s「『<〈《${QUOTE_CLOSE}*${DOTS}]`, 'g'), '').replace(/법률$/, '법');

/**
 * 줄임말이 준 법령 이름의 줄임인가 — 첫 글자와 끝 글자('법률'은 '법')가 같고 글자가 차례대로 들어 있다('근기법'·'중처법'·
 * '개인정보법'). 법제처 약칭이 아닌 줄임말 뒤의 준 조 번호를 지우지 않게(T-209 마지막 검토). 두 글자 이름('민법'·'상법'·'형법')은
 * 그 자체가 법령 이름이라 줄임말로 보지 않는다
 */
function abbreviates(token: string, name: string): boolean {
  const full = name.replace(/법률$/, '법');
  if (token.length < 3 || token.length >= full.length || token[0] !== full[0] || token.at(-1) !== full.at(-1)) return false;
  let i = 0;
  for (const ch of full) if (ch === token[i]) i += 1;
  return i === token.length;
}

/** 받침 — 지운 조 번호 뒤 조사를 법령 이름에 맞춘다('근로기준법 제60조를' → '근로기준법을'). 1 받침, 2 ㄹ 받침, 0 없음 */
function finalOf(name: string): 0 | 1 | 2 {
  const c = name.charCodeAt(name.length - 1) - 0xac00;
  if (c < 0 || c > 11171 || c % 28 === 0) return 0;
  return c % 28 === 8 ? 2 : 1;
}
/**
 * 받침 표시(없음·있음·ㄹ)와 '여는 굵게만 걸림' 표시 — 지운 자리 뒤를 고칠 때만 잠시 넣는다. 글에 쓰이지 않는 사용자 영역
 * 글자(U+E000~E003)이고, 원문에 있으면 먼저 걷는다(원문 글자를 표시로 읽지 않게)
 */
const MARK = ['\uE000', '\uE001', '\uE002'] as const;
const OPEN_LEFT = '\uE003';
/** 괄호 안 조 번호를 지운 뒤 조사가 오면('근로기준법(제99조에 따른 휴가)') 여는 괄호를 걷고 짝인 닫는 괄호도 걷는다 */
const DROP_CLOSE = '\uE004';
/** 지운 마지막 번호 뒤의 조 제목 괄호를 걷는 표시 — '제60조 및 제99조(벌칙)'에서 제99조를 지우면 '(벌칙)'도 그 번호의 것이다 */
const DROP_TITLE = String.fromCharCode(0xe005);
/** 괄호 첫 번호를 지우고 남긴 여는 괄호 — 그 뒤의 이음('(및 시행령 제30조)')만 걷는다. 원문의 '(또는 노동조합)'은 그대로 둔다 */
const OPEN_KEPT = String.fromCharCode(0xe006);
const MARKS = MARK.join('');
const MARK_ANY = new RegExp(`[${MARKS}${OPEN_LEFT}${DROP_CLOSE}${DROP_TITLE}${OPEN_KEPT}]`, 'g');
const AFTER_FINAL: Record<string, string> = { 를: '을', 는: '은', 가: '이', 와: '과', 로: '으로' };
/** 받침 뒤에 '이'가 붙는 말 — '제60조라는' → '근로기준법이라는', '제60조다' → '근로기준법이다', '제99조고' → '근로기준법이고' */
const COPULA = /[\uE001\uE002](라든가|라든지|라면서|라는|라고|라면|라서|라도|라야|란|랑|라|든지|든가|든|거나|나마|다|며|나|야말로|야|고|요)(?![가-힣])/g;
/** 받침 뒤에서 모양이 바뀌는 말 — '제60조였습니다' → '근로기준법이었습니다', '제60조여야' → '근로기준법이어야' */
const COPULA_MORE = /[\uE001\uE002](였|여서|여야|여도|예요|면(?:서)?(?![가-힣])|지만(?![가-힣]))/g;
const COPULA_FORM: Record<string, string> = { 였: '이었', 여서: '이어서', 여야: '이어야', 여도: '이어도', 예요: '이에요' };
/** ㄹ 받침 뒤 '으로'는 '로'다 — 지운 '제1항으로'의 조사가 '…법률' 뒤에 남은 자리('…법률로 정한') */
const RIEUL_EURO = new RegExp(`${MARK[2]}으로`, 'g');
/** 받침 없는 말 뒤로 옮겨 붙은 받침 있는 꼴 — 걷은 괄호 뒤 조사('(제99조에 따른 연차휴가)를' 꼴의 '휴가)을' → '휴가를') */
const NONE_AFTER = new RegExp(`${MARK[0]}(?:(을|은|이|과)(?![가-힣])|으로)`, 'g');
const BEFORE_NONE: Record<string, string> = { 을: '를', 은: '는', 이: '가', 과: '와' };
/** 받침 표시를 닫는 낫표·따옴표·괄호 묶음 뒤로 옮긴다 — 조사는 그 뒤에 온다('「근로기준법 제99조」를'·'제99조(연차 유급휴가)를') */
const MARK_PAST = /([\uE000-\uE002])([」』"'”’>〉》]+|\([^()]{0,40}\)|（[^（）]{0,40}）)/g;
function fixParticles(s: string): string {
  return s
    .replace(MARK_PAST, '$2$1')
    .replace(RIEUL_EURO, '로')
    .replace(NONE_AFTER, (_m, p?: string) => (p ? BEFORE_NONE[p] : '로'))
    .replace(/([\uE001\uE002])(를|는|가(?![가-힣])|와|로)/g, (_m, mark: string, p: string) => (p === '로' && mark === MARK[2] ? p : AFTER_FINAL[p]))
    .replace(COPULA, '이$1')
    .replace(COPULA_MORE, (_m, p: string) => COPULA_FORM[p] ?? `이${p}`)
    .replace(MARK_ANY, '');
}
/**
 * 여는 굵게만 걸린 자리 — 뒤가 조사로 시작해 닫는 굵게까지 짧으면('근로기준법 **제60조를** 보면'·'**제99조에 따른** 연차') 굵게를
 * 걷어 조사를 이름에 맞추고, 닫는 굵게가 멀면 조사만 이름에 붙이고 굵게는 그 뒤로 옮기며('근로기준법에 **따라 … 합니다**'),
 * 조사가 아니면 굵게가 뒤로 이어진다('근로기준법 **기준**으로', T-209 반례 재탐침)
 */
const OPEN_PARTICLE = new RegExp(`${OPEN_LEFT}((?:을|를|은|는|이|가|와|과|으로|로|에서는|에서|에는|에도|에|의|도|만)(?![가-힣]))\\s*`, 'g');
const resolveOpenLeft = (s: string) =>
  s
    .replace(/\uE003((?:을|를|은|는|이|가|와|과|으로|로|에서는|에서|에는|에도|에|의|도|만)(?![가-힣])[^*\n]{0,40}?)\*\*/g, '$1')
    .replace(OPEN_PARTICLE, '$1 **')
    .replace(/\uE003/g, ' **');
/** 조사로 시작하는 뒤 글 — 괄호 안 조 번호를 지운 자리 뒤('…(제99조에 따른 연차)') */
const PARTICLE_NEXT = /^(?:에서는|에서|에는|에도|에|의|을|를|은|는|이|가|와|과|으로|로|도)(?![가-힣])/;
/** 끝 글자의 받침 표시 — 끝이 한글이 아니면(숫자·기호) 뒤 조사를 고치지 않는다 */
const markOf = (s: string) => (/[가-힣]$/.test(s) ? MARK[finalOf(s)] : '');
/** 조 번호 바로 뒤의 조 제목 괄호('제99조(벌칙)') */
const TITLE_NEXT = /^[(（][^()（）\n]{1,40}[)）]/;
/**
 * 지운 번호의 조 제목으로 볼 괄호('제99조(벌칙)'·'제99조 (벌칙)') — 법령 조 번호·참고가 든 괄호('(근로자퇴직급여 보장법 제8조 참고)'·
 * '(및 같은 법 시행령 제30조)')는 덧붙인 말이다(S11 마지막 검토). 숫자·'법'·'령' 글자만으로는 막지 않는다 — '(3개월 이내의 탄력적
 * 근로시간제)'·'(법령 요지 등의 게시)'·'(최저 연령과 취직인허증)'은 제목이다(S11 최종 검토)
 */
const TITLE = /^[(（](?![^()（）\n]*(?:(?:법|법률|령|규칙)\s*(?:제\s*)?\d+\s*조|참고|참조))[^()（）\n]{1,40}[)）]/;
const DROP_TITLE_RE = new RegExp(`${DROP_TITLE}([${MARKS}]?)[(（][^()（）\\n]{1,40}[)）]`, 'g');
/** 법령 이름에 붙여 쓴 때의 말('현행근로기준법'·'개정근로기준법') */
const NAME_PREFIX = /^(?:현행|개정)$/;
const LAST_WORD = /[가-힣A-Za-z]+$/;
/** 걷고 남은 괄호 머리의 이음('(및 시행령 제30조)'·'(, 제61조)')과 괄호 끝의 이음 */
const OPEN_JOIN = new RegExp(`${OPEN_KEPT}\\s*(?:[,，${DOTS}]\\s*|(?:및|또는|혹은|그리고)\\s+)?`, 'g');
const CLOSE_JOIN = new RegExp(`(?<!\\s)\\s*[,，${DOTS}]\\s*([)）])`, 'g');

/**
 * 법령 칸 밖의 문장(직답·표의 영역·현재 상태·권고·종합 의견·근거 요약)과 법령 칸에서 '법령 이름 + 조 번호' 꼴의 조 번호도 준
 * 법령 조문 밖이면 지운다(SEARCH-4). 회사 규정의 조('제2조', '취업규칙 제5조')는 건드리지 않는다 — 이름이 법·법률·시행령·
 * 시행규칙으로 끝날 때만 보고, '…방법'·'…규정시행규칙'과 이번 질문에 준 회사 규정 이름(`companyNames` — 이름이 그 자리에서
 * 끝날 때만)은 빼고 본다. 준 법령의 이름(`lawNames`: 이름·약칭 → 준 조 번호)을 주면 이름까지 맞춘다 — 근로기준법 제60조를 줬어도
 * '산업안전보건법 제60조'는 지운다. 이름을 모르는 '같은 법'은 조 번호로만 본다. 이어 쓴 번호는 하나씩, 범위는 한 덩어리로
 * 판정한다. 지운 뒤에는 조사('를'→'을', '라는'→'이라는')와 굵게 짝, 빈 괄호를 맞춘다.
 */
export function stripLawJoInText(
  raw: string,
  lawJo: Set<string>,
  companyNames: ReadonlySet<string> = new Set(),
  lawNames?: ReadonlyMap<string, ReadonlySet<string>>,
): string {
  const company = [...companyNames].map(lawNameKey).filter(Boolean);
  const text = raw.replace(MARK_ANY, '');
  const out = text.replace(LAW_JO_IN_TEXT, (m: string, ...args: unknown[]) => {
    const g = args.at(-1) as JoMatch;
    const at = args.at(-3) as number;
    // 앞 글은 60자쯤 — 낱말 가운데서 자르면 이름이 어긋난다('근로기준법'이 '기준법'으로). 띄어 쓰지 않은 긴 글에서는 100자에서
    // 멈춘다 — 앞 글을 이름마다 다시 훑어 오래 돌지 않게(T-209 마지막 검토)
    let from = Math.max(0, at - 60);
    while (from > 0 && from > at - 100 && !/\s/.test(text[from - 1])) from -= 1;
    // 가운뎃점으로 이은 이름('산업안전보건법·중대재해처벌법'·'근로기준법·시행령')은 마지막 이름이 번호의 법령이다 — 앞 이름은 앞 글로 본다
    const cut = Math.max(...[...DOTS].map((d) => g.name.lastIndexOf(d)));
    const name = g.name.slice(cut + 1);
    // 앞 글은 200자까지만 본다 — 띄어 쓰지 않은 긴 이름 앞부분을 이름 찾기 정규식이 글자마다 다시 훑지 않게(T-209 반례 재탐침)
    const before = (text.slice(from, at) + g.name.slice(0, cut + 1)).slice(-200);
    const decree = /^(?:시행령|시행규칙)$/.test(name);
    // 떨어진 '시행규칙'은 앞 낱말이 법일 때만 법령이다 — '여비규정 시행규칙 제5조' 같은 회사 문서는 그대로 둔다. 떨어진 '시행령'은
    // 회사 문서에 드물어 법령으로 본다(앞 글의 마지막 법령 이름으로 맞추고, 없으면 번호만, T-209 검토)
    if (name === '시행규칙' && !DECREE_OF.test(before)) return m;
    if (NOT_LAW_NAME.test(name) || COMPANY_RULES.test(name)) return m;
    const token = lawNameKey(name);
    const law = decree ? decreeLaw(before) : before;
    const full = lawNameKey(`${law}${name}`);
    if (company.some((c) => full.endsWith(c))) return m;
    const generic = genericLaw(name, before) || (decree && !law) || !lawNames;
    // 준 이름이 이름 낱말보다 짧으면 다른 법령이다 — '난민법'은 '민법'으로 끝나도 민법이 아니다. 이름이 맞는 준 법령이 없을 때만
    // 줄임말('근기법')로 본다 — 준 법령 이름이면 그 법령의 번호만 본다('고용보험법 제13조'를 보험료징수법의 번호로 남기지 않는다)
    const entries = generic || !lawNames ? [] : [...lawNames.entries()];
    // 붙여 쓴 '현행'·'개정'('현행근로기준법')은 이름 낱말에서 뺀다(T-209 반례 재탐침)
    const exact = entries.filter(([key]) => full.endsWith(key) && (key.length >= token.length || NAME_PREFIX.test(token.slice(0, -key.length))));
    // 가운뎃점이 든 법령 이름의 줄임말('저출산·고령사회법')은 이은 이름 전체로도 맞춰 본다. 따로 쓴 시행령·시행규칙은 앞 법 낱말을
    // 붙여 맞춘다('근기법 시행령' — 근로기준법 시행령, T-209 반례 재탐침)
    const whole = lawNameKey(g.name);
    const decreeKey = decree ? lawNameKey(`${LAST_WORD.exec(law)?.[0] ?? ''}${name}`) : token;
    const pool = exact.length
      ? exact
      : entries.filter(([key]) => abbreviates(token, key) || abbreviates(whole, key) || (decreeKey !== token && abbreviates(decreeKey, key)));
    const given = (jo: string) => (generic ? lawJo.has(jo) : pool.some(([, jos]) => jos.has(jo)));
    const next = text.slice(at + m.length);
    const items = g.list.match(ITEM_ALL) ?? [];
    const last = items[items.length - 1];
    const after = `${g.until ?? ''}${g.close ?? ''}${g.tail}${g.pc}${g.tail2}${next}`;
    const ok = (item: string) => {
      const keys = joKeysOf(item);
      if (keys.length > 0 && keys.every(given)) return true;
      // 두 가지로 읽히는 마지막 번호('제50조의 1 주의'·'제76조의 2 명의')는 다른 읽기가 준 번호여도 남긴다(S11 최종 검토)
      const other = item === last ? otherJoKey(item, after) : null;
      return other !== null && given(other);
    };
    const range = RANGE.test(g.list);
    const kept = range ? (items.every(ok) ? items : []) : items.filter(ok);
    if (kept.length === items.length) return m;
    if (kept.length) {
      // 지운 마지막 번호 바로 뒤의 조 제목 괄호는 그 번호의 것이다 — 남긴 번호에 붙이지 않는다('제60조 및 제99조(벌칙)', T-209 반례 재탐침).
      // 덧붙인 말 괄호도 지운 번호로 시작하면('(제99조 단서 참고)') 그 번호의 것이다(S11 최종 검토)
      const left = m.replace(g.list, kept.join(', '));
      const parenKey = joKeysOf(TITLE_NEXT.exec(next)?.[0] ?? '')[0];
      const titled = !g.pc && !ok(last) && (TITLE.test(next) || (parenKey !== undefined && parenKey === joKeysOf(last)[0]));
      // 번호와 제목 사이 공백도 걷는다 — 정규식이 긴 공백을 자리마다 다시 읽지 않게 여기서 자른다
      return titled ? `${left.trimEnd()}${DROP_TITLE}${markOf(kept[kept.length - 1])}` : left;
    }
    const head = `${g.name}${g.quote}${g.nameBold ?? ''}${g.nameBold2 ?? ''}`;
    const until = range ? '' : (g.until ?? '');
    // 이름 바로 뒤에 조사가 붙는 자리면(사이에 굵게 표시만) 받침 표시를 남긴다 — 뒤에서 조사를 고친다
    const end = (rest: string) => `${head}${rest}${rest.replace(/\*/g, '') ? '' : MARK[finalOf(g.name)]}`;
    if (g.po && g.pc) return end(g.tail2);
    // 괄호가 조 번호 뒤로 이어진다 — 번호에 붙여 쓴 조사가 오면('근로기준법(제99조에 따른 휴가)') 괄호를 걷어 조사를 이름에 붙이고,
    // 아니면('근로기준법(제60조 등)'·'근로기준법(제99조 이 규정의 적용 제외)'·'(제99조까지 적용)') 여는 괄호를 남긴다. 띄어 쓴 '이'·'도'는
    // 조사가 아니다(T-209 반례 재탐침)
    if (g.po) return !g.tail && PARTICLE_NEXT.test(next) ? `${head}${MARK[finalOf(g.name)]}${DROP_CLOSE}` : `${head}${g.sp}${g.po.trim()}${OPEN_KEPT}`;
    if (g.open && g.close) return end(`${until}${g.tail}${g.pc}${g.tail2}`);
    // 여는 별표만 걸렸다 — 번호 뒤가 띄어 쓴 낱말이면 굵게를 이름 뒤로 옮기고('근로기준법 **만 15세 …**'), 붙여 쓴 조사면 표시를
    // 남겨 뒤에서 조사를 이름에 맞춘다(T-209 반례 재탐침)
    if (g.open) return g.tail ? `${head} **` : `${head}${MARK[finalOf(g.name)]}${OPEN_LEFT}`;
    return end(`${until}${g.close ?? ''}${g.tail}${g.pc}${g.tail2}`);
  });
  if (out === text) return raw;
  // 걷은 괄호의 짝을 걷고 그 뒤 조사를 괄호 안 끝 낱말에 맞춘다('(제99조에 따른 휴가)을' → '…에 따른 휴가를'). 닫는 괄호가 없으면
  // (칸 길이로 잘린 글) 여는 괄호도 걷는다(T-209 반례 재탐침)
  const dropped = out
    .replace(OPEN_JOIN, '')
    .replace(DROP_TITLE_RE, '$1')
    .replace(new RegExp(`${DROP_CLOSE}([^()（）]{0,200})[)）]`, 'g'), (_m, inner: string) => `${inner}${markOf(inner)}`)
    .replace(new RegExp(`${DROP_CLOSE}(?![\\s\\S]*[)）])`, 'g'), '')
    .replace(new RegExp(DROP_CLOSE, 'g'), '(');
  return balanceBold(fixParticles(resolveOpenLeft(dropped)))
    .replace(CLOSE_JOIN, '$1')
    .replace(/[(（]\s*[)）]/g, '')
    .replace(/\s{2,}/g, ' ');
}
