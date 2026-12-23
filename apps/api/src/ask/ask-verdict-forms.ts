import type { Verdict } from './ask-text';
import { greenOf } from './ask-verdict-green';
import {
  ACTION, ADVICE, ALLOW, ALLOW_LAW, ALLOW_UNFAV, ALLOW_VIOL, C_DENY, DEFECT, deniedIn, DIFF, DONE_ACTION, DONE_ALLOW, FIXED_ALLOW, FOUND_DENY, FOUND_MORE, FOUND_NOUN, GREEN,
  KEEP_DENY, LAW_NOUN, M_DENY, MOSTLY, N_DENY, NEED_ACTION, NEG_DENY, NONE, NOT, NOT_DO, OK_DENY, P_DENY, PART, PARTIAL, R_DENY, RED, SEEM, UNDONE_DENY,
  UNDONE_LAW_DENY, VIOL, Z_DENY,
} from './ask-verdict-words';

/**
 * T-207 판단 칸의 마디 꼴 — `ask-verdict.ts` 가 칸을 마디로 나눈 뒤 마디마다 여기서 종류를 정한다. 꼴은 마디 끝까지 맞아야
 * 하고(낱말이 들어 있다는 것만으로 읽지 않는다), 앞의 꾸밈말이 조건·시점·정도·부정을 말하면 그 꼴로 읽지 않는다.
 * 두 종류 이상에 맞거나 어느 꼴에도 맞지 않는 마디는 null — 칸 전체가 형식 미달이 된다(T-207 마지막 검토).
 */

/**
 * 마디의 종류 — G 긍정 판단, P 일부, R 결함·고칠 일, C 확인 필요, N 해당 없음, OK 위반이 없다는 말(홀로 '부합'),
 * W 결함 낱말을 다시 부정한 말·끝난 일·현행 유지(긍정을 받칠 뿐 홀로는 짐작하지 않는다), M 규정이 없다는 말(결함을 받칠 뿐),
 * Z 법령 조 표시(판단에 보태지 않는다)
 */
export type Kind = 'G' | 'P' | 'R' | 'C' | 'N' | 'OK' | 'W' | 'M' | 'Z';
export interface Clause {
  kind: Kind;
  value?: Verdict;
  /** R 가운데 긍정을 부정하거나 다름을 말하는 마디('부합하지 않음'·'법령과 상이함') — 긍정과 함께면 짐작하지 않는다 */
  neg?: boolean;
  /** R 가운데 해야 하는 일을 하지 않았다는 마디('개정하지 않음') — 뒤에 긍정이 오면('개정하지 않고 부합') 짐작하지 않는다 */
  undone?: boolean;
  /** 여섯 값·영어 표기 그대로 쓴 마디 — 칸 맨 앞이면 모델이 고른 값이다('보완 필요(일부 누락)') */
  exact?: boolean;
  /** R 가운데 권고 말 없이 끝난 '…도록 개정' — 긍정과 함께면 이미 고쳤다는 설명일 수 있어 짐작하지 않는다 */
  bare?: boolean;
  /** W 가운데 '관련 규정 있음' — 단서('다만'·'…하나') 뒤에 오면 무엇이 예외인지 빠진 칸이다 */
  rule?: boolean;
}

/**
 * 꾸밈말(낱말 n개까지, 한글·숫자만)과 끝까지 맞는 꼴 — 꾸밈말이 막는 말에 걸리면(조사를 걷은 뒤에도) 맞지 않은 것으로 본다.
 * 받는 낱말(allow)을 주면 꾸밈말 낱말이 모두 그 안이어야 한다. rawDeny 는 조사를 걷지 않은 꾸밈말에만 댄다 — 조사가 뜻을 가르는 말
 */
function form(cores: string[], deny?: RegExp, n = 4, allow?: RegExp, rawDeny?: RegExp): (c: string) => boolean {
  const re = new RegExp(`^((?:[가-힣0-9·ㆍ]+\\s+){0,${n}}?)(?:${cores.join('|')})$`);
  return (c) => {
    const m = re.exec(c);
    if (!m) return false;
    const pre = ` ${m[1]}`;
    if ((deny && deniedIn(deny, pre)) || rawDeny?.test(pre)) return false;
    return !allow || m[1].split(/\s+/).every((t) => !t || allow.test(t));
  };
}

const VIOL_LIST = `(?:${VIOL})(?:성)?(?:\\s*(?:이나|나|및|과|와|·|ㆍ)\\s*(?:${VIOL}))*`;
const DEFECT_LIST = `(?:${DEFECT})(?:\\s*(?:이나|나|및|과|와|·|ㆍ)\\s*(?:${DEFECT}))*`;
/** 결함 낱말과 부정 사이의 짧은 말 — 조사·'사항'·'점'·'할'·'하지'(넷까지). '수'·'여부'는 넘지 않는다 */
const GAP =
  '(?:\\s*(?:이나|이|가|은|는|도|을|를|의|에|한|할|하지|해야|된|될|되지|되는|하는|함이|함|점|사항|부분|소지|요소|내용|것|등|필요|조항|항목|건|우려)){0,4}';

/** 위반이 없다는 말 — 위반한 쪽이 회사·규정일 때만 받는다(ALLOW_VIOL) */
const IS_OK = form(
  [
    `(?:법령\\s*)?${VIOL_LIST}(?:된|한|하는|되는|의)?\\s*(?:(?:${FOUND_NOUN})\\s*)?` +
      `(?:(?:이|은|는|가|도)\\s*)?(?:(?:전혀|특별히|별다른|별도로)\\s*)?(?:${NONE}|${NOT})`,
    `(?:${VIOL})(?:하|되)?지\\s*${NOT_DO}`,
    `(?:${VIOL})\\s*안\\s*(?:됨|함)`,
    `(?:${VIOL})에\\s*해당(?:하|되)지\\s*${NOT_DO}`,
  ],
  OK_DENY,
  3,
  ALLOW_VIOL,
);
/** 어긋나지 않는다는 말 — 무엇에 어긋나는지가 법령·규정일 때만 받는다(ALLOW_LAW) */
const IS_OK_AGAINST = form(
  [
    `어긋나(?:는)\\s*(?:조항|규정|내용|부분|사항|점|것)(?:이|은|는|가|도)?\\s*${NONE}`,
    `어긋남(?:이|은)?\\s*${NONE}`,
    `(?:어긋나|반하|배치되)지\\s*${NOT_DO}`,
  ],
  OK_DENY,
  3,
  ALLOW_LAW,
);
/** 불리하지 않다는 말 — 근로자에게일 때만 받는다(ALLOW_UNFAV) */
const IS_OK_UNFAV = form(
  [`불리(?:한|하는)\\s*(?:조항|규정|내용|부분|사항|점|것)(?:이|은|는|가|도)?\\s*${NONE}`, `불리하지\\s*${NOT_DO}`],
  OK_DENY,
  3,
  ALLOW_UNFAV,
);
const IS_W = form(
  [
    `${DEFECT_LIST}${GAP}\\s*(?:(?:전혀|특별히|별다른)\\s*)?(?:${NONE}|아님|안\\s*됨|(?:되|하)지\\s*않음)`,
    // '준수하지 않은 사항 확인되지 않음'도 받는다(T-207 반례 재탐침)
    `(?:${GREEN})(?:하|되)지\\s*않(?:는|은)\\s*(?:사항|부분|조항|점|것|내용|항목)(?:이|은|는|가)?\\s*${NONE}`,
    // 할 일이 없다는 말은 '필요'·'할'·'사항'까지 있어야 한다 — '명시 없음'·'반영 없음'·'확인 없음'·'반영된 사항 없음'은 하지 않았다는 말이다
    `(?:추가\\s*)?(?:${ACTION}|확인|검토)(?:이|을|를|가|은|는|도)?\\s*(?:불필요|불요|필요\\s*없음|필요하지\\s*않음|필요치\\s*않음|않아도\\s*됨|필요성\\s*없음)`,
    `(?:추가\\s*)?(?:${ACTION}|확인|검토)\\s*(?:(?:이|가)\\s*)?(?:필요한|필요|할|해야\\s*할|하여야\\s*할)\\s*(?:사항|부분|내용|점|것|조항|항목)(?:이|은|는|도)?\\s*${NONE}`,
    `(?:추가\\s*)?(?:보완|개정|수정|변경|조치|시정|정비)\\s*(?:사항|부분|항목)(?:이|은|는|도)?\\s*${NONE}`,
  ],
  OK_DENY,
  4,
  ALLOW,
);
const DONE_END = '\\s*(?:완료|완료됨|됨|되어\\s*있음|되었음|돼\\s*있음)';
/** 법령을 받는 끝난 일('법령 개정 반영됨')·확인 완료·현행 유지 — 때·까닭('2024년 개정으로 반영 완료')도 받는다 */
const IS_W_DONE = form(
  [`(?:이미\\s*)?반영(?:\\s*조치)?${DONE_END}|(?:추가\\s*)?확인\\s*완료|현행\\s*유지(?:\\s*가능)?`],
  OK_DENY,
  4,
  DONE_ALLOW,
);
/** 고친 일('보완됨'·'규정 개정 완료') — 법령이 고친 일의 앞말이면 법령이 바뀐 것이다('법령 개정됨'). 법령 개정이 까닭이면 받는다 */
const IS_W_FIXED = form(
  [`(?:${LAW_NOUN}\\s*개정(?:으로|로)\\s+)?(?:이미\\s*)?(?:${DONE_ACTION})(?:\\s*조치)?${DONE_END}`],
  OK_DENY,
  4,
  FIXED_ALLOW,
);
/** '규정 있음'은 꾸밈말을 받지 않는다 — 앞말이 결함을 말할 수 있다('법령과 다른 조항 있음'·'모호한 규정 있음') */
const IS_W_RULE = form(['(?:관련\\s*|명시적\\s*)?(?:규정|조항|근거|절차)(?:이|가)?\\s*(?:있음|존재|존재함|마련되어\\s*있음|마련됨)'], undefined, 0);
const IS_M = form(
  ['(?:관련\\s*)?(?:조항|규정|근거|내용|절차|기준|조문)(?:이|가|은|는)?\\s*(?:없음|부재|부재함|없는\\s*상태)', '(?:규정|조항|규칙)에\\s*없음'],
  M_DENY,
);
const IS_C = form(
  [
    '(?:추가\\s*|재)?(?:확인|검토|점검|재검토)(?:이|을|가)?\\s*(?:필요|필요함|필요합니다|요망|요함|요망됨|바람|권고|권장|해야\\s*함|요)',
    '확인\\s*안\\s*됨|확인\\s*불가|확인이?\\s*어려움|확인\\s*중|미확인|확인하지\\s*못함',
    '(?:확인할|알|판단할|단정할|파악할)\\s*수\\s*(?:가\\s*)?없음|(?:확인할|판단할|알)\\s*방법(?:이)?\\s*없음',
    '불분명|불명확|불확실|불명|모호함?|애매함?|(?:분명|명확|확실)하지\\s*않음',
    '(?:판단|판정|평가|검토|결론|단정)(?:이|하기가|하기)?\\s*(?:불가|보류|유보|어려움|곤란함|곤란|쉽지\\s*않음)',
    `조건부(?:\\s*(?:${GREEN})(?:함)?)?`,
    '(?:판단할?\\s*)?(?:근거|정보|자료)(?:가|이)?\\s*(?:부족함|부족|불충분)',
    '(?:추가\\s*|법률\\s*)?자문\\s*(?:필요|권장|권고|요망)|모름|모르겠음|추후\\s*확인|검토\\s*중|추가\\s*(?:확인|검토)',
  ],
  C_DENY,
  6,
);
/**
 * '확인되지 않음' — 위반·결함을 찾지 못했다는 말('위반 사항 확인되지 않음'·'법령과 상이한 부분 확인되지 않음')은 확인 필요가 아니다.
 * 꾸민 명사를 찾지 못했다는 말(FOUND_MORE)은 조사를 걷지 않고 본다 — '자료 부족으로 판단 기준'의 '으로'를 걷으면 부족한 기준을 찾지
 * 못했다는 말로 읽힌다(S11 마지막 검토)
 */
const IS_C_FOUND = form(['확인되지\\s*않음'], new RegExp(`${C_DENY.source}|${FOUND_DENY.source}`), 6, undefined, FOUND_MORE);
const IS_N = form(
  [
    `해당\\s*(?:사항\\s*)?(?:없음|없다|없습니다|무|아님|아닙니다|안\\s*됨|(?:하|되)지\\s*않음|(?:하|되)지\\s*않습니다|없는\\s*것으로\\s*${SEEM})|미해당|비해당`,
    '적용\\s*(?:대상\\s*)?(?:아님|외|제외|예외)|적용\\s*대상(?:이)?\\s*(?:아님|아닙니다)|적용되지\\s*않음|적용\\s*안\\s*됨|적용\\s*범위\\s*(?:밖|외)',
    '대상(?:이)?\\s*(?:아님|아닙니다|외)|의무\\s*(?:사항|대상)?(?:이)?\\s*아님',
    '무관|무관함|관련\\s*없음',
  ],
  N_DENY,
  4,
  ALLOW,
);
const RED_TAIL =
  `(?:함|임)?(?:\\s*(?:사항|소지|우려|가능성|요소|부분|점|문제|조항|항목))?(?:\\s*(?:이|가))?` +
  `(?:\\s*(?:있음|있다|있습니다|존재|존재함|발견|발견됨|확인됨|있는\\s*것으로\\s*${SEEM})|(?:한|된)\\s*것으로\\s*${SEEM})?`;
/** 결함·고칠 일 — 다름('상이'·'불일치')은 아래 IS_R_NEG 만 읽는다 */
const IS_R = form([`(?:(?:${MOSTLY})\\s*)?(?!${DIFF})(?:${RED})${RED_TAIL}`, `(?:${ACTION})${PART}\\s*${ADVICE}`], R_DENY);
/** 긍정을 부정한 말·다름('부합하지 않음'·'일치 아님'·'법령과 상이함') — 홀로는 결함이고, 긍정과 함께면 짐작하지 않는다 */
const IS_R_NEG = form(
  [
    `(?:(?:${MOSTLY})\\s*)?(?:${GREEN})(?:하|되)지\\s*(?:${NOT_DO}|못함|못하다|못합니다)`,
    `(?:${GREEN})(?:이)?\\s*(?:아님|아닙니다|안\\s*함|안\\s*됨|못\\s*함|아닌\\s*것으로\\s*${SEEM})`,
    `(?:${GREEN})(?:한다고|하다고|된다고|으로|이라고|라고)\\s*(?:보기\\s*어려움|볼\\s*수\\s*없음)`,
    `(?:(?:${MOSTLY})\\s*)?(?:${DIFF})${RED_TAIL}`,
  ],
  NEG_DENY,
);
/** 해야 하는 일을 하지 않았다는 말('반영되지 않음') — 개정은 꾸밈말을 더 막는다(UNDONE_LAW_DENY) */
const undoneOf = (verbs: string) =>
  `(?:${verbs})(?:되|하)지\\s*(?:않음|않았음|않은\\s*상태)|(?:${verbs})\\s*안\\s*(?:됨|함)|(?:${verbs})되어\\s*있지\\s*않음`;
const IS_R_UNDONE_ANY = form([undoneOf(NEED_ACTION)], UNDONE_DENY);
const IS_R_UNDONE_LAW = form([undoneOf('개정')], UNDONE_LAW_DENY);
const UNDONE_LAW_END = new RegExp(`(?:${undoneOf('개정')})$`);
const IS_R_UNDONE = (c: string) => (UNDONE_LAW_END.test(c) ? IS_R_UNDONE_LAW(c) : IS_R_UNDONE_ANY(c));
/** 지키라는 말('준수 필요') — 계속 지키라는 말('지속적 준수 필요')은 결함이 아니다 */
const IS_R_KEEP = form([`(?:${GREEN})(?:\\s*(?:이|을|를|가))?\\s*(?:필요|필요함|요망|요함|권고|권고함|권장|권장함|바람|해야\\s*함)`], KEEP_DENY);
/**
 * '…하도록 개정 권고'·'…하게 수정 요망'·'위반되지 않도록 보완' — 앞말이 무엇이든 고치라는 말. '…게' 뒤에는 권고의 말까지 있어야
 * 한다('법령에 맞게 개정'은 고쳤다는 말일 수 있다). 권고 말 없이 끝난 '…도록 개정'은 끝난 일을 말하는 앞말('이미'·'2023년'·
 * '작년'·'최근')이 붙으면 고치라는 말이 아니고, 긍정과 함께면 짐작하지 않는다(`bare`, T-207 반례 재탐침)
 */
const R_SO_ADVICE = new RegExp(`^.+(?:도록|게)\\s+(?:${ACTION})${PART}\\s*${ADVICE}$`);
const R_SO_BARE = new RegExp(`^(.+)도록\\s+(?:${ACTION})$`);
/**
 * 끝난 일을 말하는 앞말 — 때가 법령 개정을 꾸미면('2025년 개정 근로기준법에 맞도록'·'최근 개정된 법령에 맞도록'·'2024년 근로기준법
 * 개정에 맞도록') 고친 때가 아니다. 개정한 일을 잇는 말('최근 개정하여')은 끝난 일이다. '즉시'는 고치라는 말이다(S11 마지막 검토).
 * 법령 이름 없이 '2024년 개정으로'·'최근 개정을 통해'·'개정 시'·'개정에서'라고 쓰면 회사가 고친 일로도 읽혀 끝난 일로 본다(짐작하지
 * 않는다, S11 최종 검토). 법령 이름이 붙으면('2024년 근로기준법 개정으로'·'최근 법 개정을 통해') 법령 개정이다.
 * 다만 '법 개정 때'·'법 개정 시'·'법 개정에서'는 이름이 붙어도 짐작하지 않는다(S11 최종 검토 2차)
 */
const DONE_ACT = '(?:개정|시행|공포|변경|신설|제정)(?!하|했|되(?!는)|됐|돼|함|됨';
const DONE_PRE = new RegExp(
  `이미|벌써|완료|(?:지난해|작년|전년|최근|\\d{2,4}\\s*년)(?!(?:도|에)?\\s*(?:${LAW_NOUN}\\s*${DONE_ACT}|\\s*(?:시|때)(?:\\s|$)|에서)|${DONE_ACT}|을\\s*통|\\s*(?:시|때)(?:\\s|$)|에서|으로|로)))`,
);
function soOf(c: string): { bare: boolean } | null {
  if (R_SO_ADVICE.test(c)) return { bare: false };
  const m = R_SO_BARE.exec(c);
  return m && !DONE_PRE.test(m[1]) ? { bare: true } : null;
}
/** '보완 필요'를 띄어쓰기·어미만 바꿔 쓴 마디('보완필요'·'보완 필요함'·'보완이 필요함') — 모델이 고른 값으로 본다 */
const R_EXACT = /^보완\s*(?:이\s*)?필요(?:함|합니다|하다)?$/;
/** 일부 — '일부'·'부분적으로' 뒤에 띄어 쓴 마디나 긍정 낱말('부분부합')이 와야 한다('부분휴업'·'일부도 부합하지 않음'은 일부가 아니다) */
const P_RE = new RegExp(`^((?:[가-힣0-9·ㆍ]+\\s+){0,3}?)(?:${PARTIAL})(?:\\s+|(?=${GREEN}))(.+)$`);
const Z_RE = /^(?:([가-힣·ㆍ\s]+?(?:법|법률|령|규칙|규정))\s*)?제\d+조(?:의\d+)?(?:\s*제\d+항)?(?:\s*제\d+호)?$/;

/** 여섯 값 그대로와 영어 표기 */
const EXACT: Record<string, Clause> = {
  부합: { kind: 'G', value: '부합' },
  '대체로 부합': { kind: 'G', value: '대체로 부합' },
  '부분 부합': { kind: 'P' },
  '보완 필요': { kind: 'R' },
  '추가 확인 필요': { kind: 'C' },
  '해당 없음': { kind: 'N' },
  compliant: { kind: 'G', value: '부합' },
  ok: { kind: 'G', value: '부합' },
  'mostly compliant': { kind: 'G', value: '대체로 부합' },
  'largely compliant': { kind: 'G', value: '대체로 부합' },
  'partially compliant': { kind: 'P' },
  'partly compliant': { kind: 'P' },
  'non-compliant': { kind: 'R' },
  noncompliant: { kind: 'R' },
  'not compliant': { kind: 'R' },
  'needs review': { kind: 'C' },
  'not applicable': { kind: 'N' },
};

function partialOf(c: string): Clause | null {
  const m = P_RE.exec(c);
  const pre = ` ${m?.[1] ?? ''}`;
  if (!m || deniedIn(P_DENY, pre)) return null;
  const rest = classifyClause(m[2]);
  return rest && (rest.kind === 'R' || (rest.kind === 'G' && rest.value === '부합')) ? { kind: 'P' } : null;
}

/** 마디 하나의 종류 — 꼴 하나에만 맞아야 한다. 둘 이상에 맞거나 어느 꼴에도 맞지 않으면 null(짐작하지 않는다) */
export function classifyClause(c: string): Clause | null {
  const exact = EXACT[c] ?? EXACT[c.toLowerCase()];
  if (exact) return { ...exact, exact: true };
  if (R_EXACT.test(c)) return { kind: 'R', exact: true };
  const z = Z_RE.exec(c);
  if (z && !(z[1] && Z_DENY.test(` ${z[1]} `))) return { kind: 'Z' };
  const found: Clause[] = [];
  const g = greenOf(c);
  if (g) found.push(g);
  const p = partialOf(c);
  if (p) found.push(p);
  const neg = IS_R_NEG(c);
  const undone = IS_R_UNDONE(c);
  const r = neg || undone || IS_R(c) || IS_R_KEEP(c);
  const so = soOf(c);
  if (r || so) found.push({ kind: 'R', ...(neg ? { neg } : {}), ...(undone ? { undone } : {}), ...(!r && so?.bare ? { bare: true } : {}) });
  if (IS_C(c) || IS_C_FOUND(c)) found.push({ kind: 'C' });
  if (IS_N(c)) found.push({ kind: 'N' });
  if (IS_OK(c) || IS_OK_AGAINST(c) || IS_OK_UNFAV(c)) found.push({ kind: 'OK' });
  // '기준 이상 아님'·'60세 이상 아님'의 '이상'은 결함 낱말('이상 없음')이 아니라 '그보다 많음'이다. '관련 규정 마련됨'은 고친 일이면서
  // 규정 있음이다 — 단서 뒤에 오면 무엇이 예외인지 빠진 칸이다(S11 마지막 검토)
  const rule = IS_W_RULE(c);
  if ((IS_W(c) && !/(?:기준|\d)\s*이상/.test(c)) || IS_W_DONE(c) || IS_W_FIXED(c) || rule) found.push({ kind: 'W', ...(rule ? { rule } : {}) });
  if (IS_M(c)) found.push({ kind: 'M' });
  return found.length === 1 ? found[0] : null;
}
