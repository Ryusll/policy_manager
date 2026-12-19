/**
 * T-207 규정 질문 답의 칸 정리 — 굵게 짝, 문장 칸, 법령 칸의 준 법령 조문 밖 조 번호(SEARCH-4). DB·AI 를 부르지 않는 순수 함수다.
 * 글 칸의 '법령 이름 + 조 번호'는 `ask-law-jo-strip.ts`, 판단 표기는 `ask-verdict.ts`, 칸 검사와 블록 조립은 `ask-report.ts` 가 한다.
 */

/**
 * 굵게(`**`)는 짝이 맞을 때만 남긴다 — 짝이 어긋나면 별표를 모두 지워 글자 그대로 보이지 않게 한다. 짝은 앞에서부터 세고
 * 안이 빈 짝('** **')만 지운다 — 공백 하나로 붙은 두 굵게('**가** **나**')를 하나로 합치지 않게(T-207 검토).
 */
export function balanceBold(s: string): string {
  const parts = s.replace(/\*{3,}/g, '**').split('**');
  const out =
    parts.length % 2 === 0
      ? parts.join('')
      : parts.map((p, i) => (i % 2 === 1 && p.trim() ? `**${p}**` : p)).join('');
  return out.replace(/(?<!\*)\*(?!\*)/g, '');
}

/**
 * 문장 칸 정리 — HTML 태그, 본문에 섞인 근거 번호([R3]·(R3, L1)), 제목·코드 표시를 지우고 공백을 한 칸으로 줄인다.
 * 화면은 `**` 만 굵게로 바꾸고 나머지는 글자 그대로 그린다(HTML 로 바꾸지 않는다). `bold=false` 면 굵게도 지운다(표 칸).
 * 태그는 영문 이름으로 시작할 때만 보고, 안에 '<'가 없어야 한다 — '<근로기준법>'은 글이고, '<a<a…' 같은 긴 글에서 '<'마다 200자를
 * 다시 읽지 않는다(T-209 마지막 검토)
 */
export function cleanInline(v: unknown, max: number, bold = true): string {
  if (typeof v !== 'string') return '';
  let s = v
    // 짝 잃은 서로게이트는 걷는다 — jsonb 에 저장되지 않는다(S11 최종 검토 2차)
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/<\/?[A-Za-z!][^<>]{0,200}>/g, '')
    .replace(/[[(（]\s*[RL]\d+(?:\s*[,，·]\s*[RL]\d+)*\s*[\])）]/g, '')
    .replace(/__([^_\n]+)__/g, '**$1**')
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/`+/g, '')
    .replace(/\s+/g, ' ')
    // 근거 번호를 지운 자리의 공백이 문장 부호 앞에 남지 않게('합니다 [R1].' → '합니다.')
    .replace(/ ([.,!?。，])/g, '$1')
    .trim();
  // 자른 자리에 걸린 번호 조각('근로기준법 제99'·'근로기준법 제')은 걷는다 — '조'가 잘려 조 번호 거르기가 알아보지 못한다(S11 마지막
  // 검토). 가지 번호('제60조의2')와 '제'로 끝나는 낱말('문제 2')은 남기고, 짝 잃은 서로게이트는 걷는다 — jsonb 에 저장되지 않는다(S11 최종 검토).
  // 붙여 쓴 '제60조제1'의 '제1'과 '제 '·'제 99 ' 뒤에서 잘린 조각도 걷는다 — '보호제'·'주 52 '는 그대로다(S11 최종 검토 2차)
  if (s.length > max) {
    const cut = s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '');
    s = `${cut.replace(/(?:(?<![가-힣])|(?<=\d\s*[조항호]))제\s*(?:\d(?:[\d,.]*\d)?)?\s*$|(?<![\d,.]|조\s*의\s*)\d(?:[\d,.]*\d)?$/, '').trimEnd()}…`;
  }
  s = balanceBold(s).replace(/\s{2,}/g, ' ');
  return bold ? s.trim() : s.replace(/\*\*/g, '').trim();
}

/**
 * 가지 번호('제60조의2'·'제76조의 2') — 붙여 쓴 '의' 뒤 숫자에 단위·소수점이 붙으면 가지 번호가 아니고('제60조의15일'·'제56조의1.5배'),
 * 띄어 쓴 '의 2'는 뒤가 끝·문장부호·닫는 낫표·굵게·'제'·조사(두 겹까지)·'다'일 때와, 단위가 아닌 낱말이 띄어 올 때만 가지 번호다.
 * '제60조의 15일'·'제93조의 10인'·'제24조의 4가지'·'제60조의 2/3'·'제116조의 500만 원'·'제116조의 1,000만 원'·'제60조의 1 년'을
 * 가지 번호로 읽어 준 조를 지우고 글을 깨뜨리던 것과, '제76조의2.'·'제76조의 2**'·'제76조의 2에서는'의 준 가지 번호를 지우던 것(T-209 마지막 검토)
 */
/** 가운뎃점 — '·'(U+00B7)·'ㆍ'(U+318D)·'・'·'‧'·'∙'·'•'·'⋅'·'･' */
export const DOTS = '·ㆍ・‧∙•⋅･';
const UNIT_WORD = String.raw`(?:(?:만|천|억)\s*원|만|천|억|원|퍼센트|%|년|개월|일|시간|명|인|세|회|주일|주|분|배|개|건|차|등급|가지)`;
/** 붙여 쓴 '의2' 뒤의 띄어 쓴 단위 — 단위 글자 하나로 끝나야 단위다('제76조의2 주의 의무'의 '주의'·'회의'·'차이'는 낱말) */
const UNIT_BARE = `${UNIT_WORD}(?![가-힣])`;
/**
 * 띄어 쓴 '의 15' 뒤의 단위 — 조사·접미가 붙어도 단위다('15 일을'·'1 년간'·'1 주일', T-209 반례 재탐침). 단위에 조사가 붙은 꼴과
 * 같은 낱말('회의'·'주의'·'차이'·'인가'·'주로')은 단위로 보지 않는다 — '제76조의 2 회의 결과'의 '의 2'는 가지 번호다(S11 마지막 검토)
 */
const UNIT_LIKE = '(?:회의|주의|차이|인가|주로)(?![가-힣])';
const UNIT = `(?!${UNIT_LIKE})${UNIT_WORD}(?:간|째|씩|을|를|은|는|이|가|의|에|에는|에서|으로|로|도|만|과|와|부터|까지)?(?![가-힣])`;
const PARTICLE_AFTER =
  '(?:에서는|에서도|에서의|에서와|에서처럼|에서|에는|에도|에의|에|으로서|으로써|으로는|으로도|으로의|으로부터|으로|로서의|로서|로써|로는|로도|로의|로부터|로|' +
  '을|를|은|는|이|가|과의|와의|과는|와는|과도|와도|과|와|의|도|부터|까지는|까지도|까지|및|처럼|보다는|보다|만으로는|만으로도|만으로|' +
  '이라는|이라고|이라|라는|라고|이란|이며|이고|이나|이므로|이지만|이면|이다|였다|이었다|다)(?![가-힣])';
const BRANCH_NEXT = String.raw`[,${DOTS}](?!\s*\d)|[)）(（\]」』"'”’*:：;；…]|\.(?!\d)|제|${PARTICLE_AFTER}`;
export const BRANCH = String.raw`(?:의\d+(?!\d|\.\d|\s*(?:일|년|개월|시간|원|명|세|회|주|분|배|%|퍼센트|개|건|차|등급))|\s*의(?:\d+(?=$|\s(?!\s*${UNIT_BARE})|${BRANCH_NEXT})|\s+\d+(?=$|\s(?!\s*${UNIT})|${BRANCH_NEXT})))?`;
/** 법령 칸의 조 표기 — 한 조 안의 범위('제60~62조')와 뒤에 붙은 '항'('제60조항')까지 */
const JO_IN_TEXT = new RegExp(String.raw`(?:(?<!\s)\s+)?제\s*\d+\s*(?:(?:~|∼|～|-|–)\s*(?:제\s*)?\d+\s*)?조(?:항(?!목))?${BRANCH}(?:\s*제\s*\d+\s*항)?(?:\s*제\s*\d+\s*호)?`, 'g');

/** '제29조의2' 꼴의 조 표기 — 법령 조문 라벨('제29조의2제1항')과 법령 칸 글자를 같은 키로 맞춘다('제'가 빠진 '29조'도) */
export function joKeyOf(label: string): string | null {
  const m = /(?:제\s*)?(\d+)\s*조(?:\s*의\s*(\d+))?/.exec(label);
  return m ? `제${m[1]}조${m[2] ? `의${m[2]}` : ''}` : null;
}

/** 조 표기의 키들 — '제60조'는 하나, 한 조 안의 범위('제60~62조')는 양 끝(둘 다 준 번호여야 남긴다) */
export function joKeysOf(s: string): string[] {
  // 숫자 덩어리 첫 자리에서만 시작한다 — 긴 숫자 줄에서 자리마다 다시 읽지 않게(T-209 반례 재탐침)
  const span = /(?<!\d)(\d+)\s*(?:~|∼|～|-|–)\s*(?:제\s*)?(\d+)\s*조/.exec(s);
  if (span) return [`제${span[1]}조`, `제${span[2]}조`];
  const key = joKeyOf(s);
  return key ? [key] : [];
}

const UNIT_LIKE_AFTER = new RegExp(`^(?:\\s+${UNIT_LIKE}|\\s*…)`);
/**
 * 두 가지로 읽히는 조 번호의 다른 읽기 — 띄어 쓴 '제50조의 1 주의'는 '제50조'(1주의)로도, 단위로 읽은 '제76조'와 뒤의 '의 2 명의'는
 * '제76조의2'로도 읽힌다. 거르는 쪽은 어느 읽기든 준 번호면 남긴다(S11 최종 검토). 자른 끝('제60조의 2…')은 뒤를 알 수 없어 두 읽기를
 * 다 본다(S11 최종 검토 2차). `after` 는 번호 바로 뒤의 글이다
 */
export function otherJoKey(item: string, after: string): string | null {
  const spaced = /^((?:제\s*)?\d+\s*조)\s*의\s+\d+$/.exec(item);
  if (spaced) return UNIT_LIKE_AFTER.test(after) ? joKeyOf(spaced[1]) : null;
  const unit = /^(?:제\s*)?\d+\s*조$/.test(item) ? /^의\s+(\d+)(?=\s)/.exec(after) : null;
  const key = unit ? joKeyOf(item) : null;
  return unit && key ? `${key}의${unit[1]}` : null;
}

/**
 * 법령 칸에서 준 법령 조문(<법령>) 밖의 조 번호를 지운다 — 법령 이름은 남긴다(SEARCH-4 "조항 번호를 지어내지 않는다").
 * '법령 이름 + 조 번호'는 `stripLawJoInText` 가 이름까지 맞춰 먼저 거르고, 여기서는 남은 조 번호를 준 조 번호로만 본다.
 * 완전한 차단이 아니라 화면이 '참고 의견'을 함께 보인다.
 */
export function stripUngroundedJo(text: string, lawJo: Set<string>): string {
  const out = text
    .replace(JO_IN_TEXT, (m: string, at: number, all: string) => {
      if (joKeysOf(m).every((k) => lawJo.has(k))) return m;
      const other = otherJoKey(m.trim(), all.slice(at + m.length));
      return other !== null && lawJo.has(other) ? m : '';
    })
    // 지운 번호 앞의 이음은 남기지 않는다('근로기준법 제60조와 제61조' → '근로기준법 제60조')
    .replace(new RegExp(`(?<=조|[)）])\\s*(?:와|과|및|또는|혹은|그리고|[/／;；])(?=\\s*(?:[,${DOTS})）(（/／;；]|$))`, 'g'), '')
    // 남은 쉼표·가운뎃점('제60조∙'의 '∙')을 걷는다
    .replace(new RegExp(`(?<!\\s)\\s+([,${DOTS})])`, 'g'), '$1')
    .replace(new RegExp(`([,${DOTS}])(\\s*[,${DOTS}])+`, 'g'), '$1')
    .replace(new RegExp(`[,${DOTS}]\\s*$`), '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return out || text.replace(JO_IN_TEXT, '').trim();
}
