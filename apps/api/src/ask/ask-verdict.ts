import { VERDICTS, type Verdict } from './ask-text';
import { classifyClause, type Clause, type Kind } from './ask-verdict-forms';

/**
 * T-207 검토 표의 판단 칸을 여섯 값으로 맞춘다 — 구조화 출력(enum)을 받지 않는 모델(JSON 모드)이 쓰는 흔한 변형을 읽는다.
 * 뜻을 뒤집지 않는 것이 먼저다. 칸을 괄호·쉼표·줄표·'…으나' 같은 이음에서 마디로 나누고, 마디마다 아는 꼴인지
 * (`ask-verdict-forms.ts`) 본 뒤 마디들을 합친다. 아는 꼴이 아닌 마디가 하나라도 있거나 마디끼리 어긋나면 null(형식 미달 —
 * 제공사가 다음 허용 모델로 다시 받는다). 낱말이 들어 있다는 것만으로는 읽지 않는다 — '법령 대비 적합'의 '비', '이미 반영됨'의
 * '미', '불리하지 않음'의 '불'을 부정으로 읽어 빨강이 되던 것과 '대체로 취약'·'근로자 동의 시 부합'이 초록이 되던 것(T-207
 * 마지막 검토). DB·AI 를 부르지 않는 순수 함수다.
 */

/**
 * 판단 칸은 짧다 — 표기를 고른 뒤 60자를 넘으면 읽지 않고 형식 미달로 본다(잘라 읽으면 뒤에 오는 결함 말을 놓쳐 초록으로 읽는다).
 * 고르기 전 글이 200자를 넘으면 정규식을 돌리지 않는다 — 긴 글이 이벤트 루프를 막지 않게(T-207 검토)
 */
const VERDICT_MAX = 60;
const VERDICT_RAW_MAX = 200;
/** 마디는 넷까지 — 그보다 길면 판단 칸이 아니라 설명이다 */
const MAX_CLAUSES = 4;
/** 단서 뒤가 비면 읽지 않는 값 — 초록과 해당 없음 */
const LOOSE: ReadonlySet<Verdict> = new Set<Verdict>(['부합', '대체로 부합', '해당 없음']);

/** 앞에 붙은 제목('판단: 부합'·'확인 결과 부합') — 걷고 본다 */
const LABEL =
  /^(?:(?:판단|판정|결론|평가|종합\s*의견|종합|결과|검토\s*결과|확인\s*결과|판단\s*결과|판정\s*결과)\s*[:：]\s*|(?:확인|검토|판단|판정)\s*결과\s+)/;
const GREEN_STEM = '부합|적합|충족|일치|준수|양호|적정|적법|합법';
/**
 * 마디를 잇는 어미 — 앞 마디를 맺는 꼴로 바꾸고 나눈다('위반 사항은 없으나 부합' → '위반 사항은 없음 | 부합',
 * '부합하나 개정을 권고' → '부합함 | 개정을 권고'). '…고 있음'·'…어 보임'은 이음이 아니고, '…되었으나'는 나누지 않는다
 * ('반영되었으나 미흡'은 한 마디로 결함이다)
 */
const NEXT = '(?=\\s|[,，;])';
const JOINS: [RegExp, string][] = [
  [new RegExp(`없(?<end>으나|으며|으므로|지만|기에|고|어서|어(?!\\s*보))${NEXT}`, 'g'), '없음'],
  [new RegExp(`않(?<end>으나|으며|으므로|지만|기에|고(?!\\s*있)|아서|아(?!\\s*보))${NEXT}`, 'g'), '않음'],
  [new RegExp(`있(?<end>으나|으며|으므로|지만|기에|고(?!\\s*있)|어서|어)${NEXT}`, 'g'), '있음'],
  [new RegExp(`아니(?<end>나|며|므로|지만|기에|고|어서|라)${NEXT}`, 'g'), '아님'],
  [new RegExp(`(?<stem>[가-힣])하(?<end>나|며|므로|지만|기에|고(?!\\s*있)|여서)${NEXT}`, 'g'), '함'],
  [new RegExp(`(?<stem>${GREEN_STEM})(?<end>이나|이며|이고|이지만|이므로)${NEXT}`, 'g'), ''],
];
/** 단서를 여는 이음('…으나'·'…지만'·'…하나'·'…이나')은 마디 사이를 이 표시로 나눈다 — 원문의 같은 글자는 먼저 걷는다 */
const CONTRAST = '¦';
const CONTRAST_END = /^(?:으나|지만|나|이나|이지만)$/;
const join = (s: string) =>
  JOINS.reduce(
    (t, [re, to]) =>
      t.replace(re, (...a: unknown[]) => {
        const g = a.at(-1) as { stem?: string; end: string };
        return `${g.stem ?? ''}${to}${CONTRAST_END.test(g.end) ? CONTRAST : '|'}`;
      }),
    s,
  );
/** 마디 사이 — 괄호·쉼표·쌍반점·빗금·화살표·띄어 쓴 줄표·긴 줄표·문장 끝. 나눈 자리를 함께 돌려받는다 */
const SEP = /([()|¦,，;；/→]|\s+[-–—]\s+|[–—]|[.。]\s+)/;
/** 마디 앞의 이음말 — '다만 표현 정비 바람'의 '다만'. 이음말 뒤 쉼표('다만, 표현 정비')는 나누기 전에 걷는다 */
const LEAD_WORD = '다만|단|그러나|하지만|그리고|및|또한';
const CONTRAST_LEAD = /^(?:다만|단|그러나|하지만)$/;
const LEAD_COMMA = new RegExp(`(^|[\\s(|,，;；/→.。])(${LEAD_WORD})\\s*[,，]\\s*`, 'g');
const LEAD = new RegExp(`^(${LEAD_WORD})\\s+`);
/** 홀로 남은 이음말('부합, 다만'·'부합(단)') — 뒤가 끊긴 칸이다 */
const DANGLING = new RegExp(`^(?:${LEAD_WORD})$`);
/** 이음 뒤에 마디가 없다('부합하나,'·'적법하지만;') — 끊긴 칸이다 */
const CUT = /[|¦][\s,，;；/→.。()\-–—]*$/;

/** 마디 글과 그 마디가 단서('다만'·'단,'·'…하나'·'…지만' 뒤)인지 */
interface Part {
  text: string;
  contrast: boolean;
}

/** 칸을 마디로 나눈다 — 괄호는 한 겹·짝이 맞을 때만. 마디가 없거나 넷을 넘거나 이음 뒤가 끊겼으면 null */
function clausesOf(s: string): Part[] | null {
  let depth = 0;
  for (const ch of s) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    if (depth < 0 || depth > 1) return null;
  }
  if (depth !== 0) return null;
  const joined = join(s.replace(LEAD_COMMA, '$1$2 '));
  if (CUT.test(joined)) return null;
  // 나눈 조각과 나눈 자리가 번갈아 온다. 단서 표시는 빈 조각을 건너 다음 마디에 붙는다('부합하나 (일부 미흡)')
  const pieces = joined.split(SEP);
  const parts: Part[] = [];
  let contrast = false;
  for (let i = 0; i < pieces.length; i += 2) {
    if (pieces[i - 1] === CONTRAST) contrast = true;
    let p = pieces[i].trim();
    if (DANGLING.test(p)) return null;
    for (let m = LEAD.exec(p); m; m = LEAD.exec(p)) {
      if (CONTRAST_LEAD.test(m[1])) contrast = true;
      p = p.slice(m[0].length).trim();
      if (!p) return null;
    }
    if (!p) continue;
    parts.push({ text: p, contrast });
    contrast = false;
  }
  return parts.length > 0 && parts.length <= MAX_CLAUSES ? parts : null;
}

/**
 * 마디들을 합친다 — 해당 없음은 받치는 말과만, 확인 필요는 긍정·위반 없음과 함께여도 확인 필요, 일부는 긍정·결함과 함께여도
 * 일부, 결함·고칠 일은 긍정과 함께여도 '보완 필요'(위반이 없다는 말과 함께면 말이 어긋나 null), 긍정은 받치는 말과만,
 * 위반이 없다는 말은 홀로 '부합'. 받치는 말(W·M)만 있으면 무엇을 말하는지 짐작하지 않는다. 긍정을 부정하거나 다름을 말하는
 * 마디와 긍정('부합이 아니라 대체로 부합'·'법령과 상이함, 대체로 부합'), 하지 않은 일 뒤의 긍정('개정하지 않고 부합')은 다 맞지는
 * 않다는 말인지·하지 않아도 맞다는 말인지 짐작하지 않는다(T-207 마지막 검토)
 */
function combine(cs: Clause[]): Verdict | null {
  const kinds = new Set<Kind>(cs.map((c) => c.kind));
  kinds.delete('Z');
  const only = (...allowed: Kind[]) => [...kinds].every((k) => allowed.includes(k));
  // 칸이 '보완 필요'로 시작하고(앞의 조 표시는 건너뛴다) 뒤가 그 설명(일부·결함·규정 없음·긍정)이면 모델이 고른 값이다
  // ('보완 필요(일부 누락)'·'보완 필요 (대체로 부합하나 일부 미흡)'·'보완 필요 (대체로 부합하나 법령에 맞도록 개정)') — 긍정과
  // 고칠 일이 섞여도 짐작할 것이 없어 아래 두 null 보다 먼저 본다(S11 마지막 검토)
  const first = cs.find((c) => c.kind !== 'Z');
  if (first?.exact && first.kind === 'R' && only('R', 'P', 'M', 'G')) return '보완 필요';
  if (kinds.has('G') && cs.some((c, i) => c.neg || (c.undone && cs.slice(i + 1).some((d) => d.kind === 'G')))) return null;
  // 권고 말 없이 끝난 '…도록 개정'은 긍정과 함께면 이미 고쳤다는 설명일 수 있다('부합 (법령에 맞도록 개정)', T-207 반례 재탐침)
  if (kinds.has('G') && cs.some((c) => c.bare)) return null;
  if (kinds.has('N')) return only('N', 'W') ? '해당 없음' : null;
  if (kinds.has('C')) return only('C', 'G', 'OK', 'W') ? '추가 확인 필요' : null;
  if (kinds.has('P')) return only('P', 'G', 'R', 'M') ? '부분 부합' : null;
  if (kinds.has('R')) return only('R', 'G', 'M') ? '보완 필요' : null;
  if (kinds.has('G')) {
    const values = new Set(cs.filter((c) => c.kind === 'G').map((c) => c.value));
    const [value] = [...values];
    return only('G', 'OK', 'W') && values.size === 1 && value ? value : null;
  }
  if (kinds.has('OK')) return only('OK', 'W') ? '부합' : null;
  return null;
}

/** 판단을 여섯 값 중 하나로 맞춘다. 알아볼 수 없거나 짐작해야 하면 null(형식 미달) */
export function normalizeVerdict(v: unknown): Verdict | null {
  if (typeof v !== 'string' || v.length > VERDICT_RAW_MAX) return null;
  let s = v
    .replace(/[*_`¦]/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’「『[]+|["'“”‘’」』\]]+$/g, '')
    .trim();
  while (/[.。!…]$/.test(s)) s = s.slice(0, -1).trimEnd();
  if (!s || s.length > VERDICT_MAX) return null;
  if ((VERDICTS as readonly string[]).includes(s)) return s as Verdict;
  // 'N/A'는 빗금에서 나누지 않는다. 제목 밖의 쌍점('위반 사항: 없음')은 어느 꼴에도 맞지 않아 형식 미달이 된다
  const body = s.replace(LABEL, '').replace(/(^|[^A-Za-z])n\/a(?![A-Za-z])/gi, '$1해당 없음');
  const parts = clausesOf(body);
  if (!parts) return null;
  const clauses: Clause[] = [];
  const caveats: Clause[] = [];
  for (const p of parts) {
    const c = classifyClause(p.text);
    if (!c) return null;
    clauses.push(c);
    if (p.contrast) caveats.push(c);
  }
  const verdict = combine(clauses);
  // 단서 뒤가 조 표시·해당 없음·'관련 규정 있음'뿐이면('부합 (단, 취업규칙 제5조)'·'해당 없으나 제5조'·'해당 없음 (단, 관련 규정 있음)')
  // 무엇이 예외인지 빠진 칸이다 — 초록·해당 없음으로 읽지 않는다. 빨강·노랑은 그대로다(T-207 반례 재탐침)
  if (verdict && LOOSE.has(verdict) && caveats.some((c) => c.kind === 'Z' || c.kind === 'N' || c.rule)) return null;
  return verdict;
}
