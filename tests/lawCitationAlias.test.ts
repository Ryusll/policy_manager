import { describe, expect, it } from 'vitest';
import { ALIAS_MAX, aliasDefinedAt, aliasesDefinedIn, aliasSpots, definesAlias, refsAhead, refsAheadSpots } from '../apps/api/src/law-links/law-citation-alias';
import { isLinkOnly } from '../apps/api/src/law-links/law-citation-context';
import { sentenceEnds } from '../apps/api/src/law-links/law-citation-text';
import { compileLawDictionary } from '../apps/api/src/law-links/law-citation-dict';
import { findLawCitations } from '../apps/api/src/law-links/law-citation-find';
import { expandRange, expandRangeIn, type LawRef, rangeIndexOf } from '../apps/api/src/law-links/law-citation-refs';
import { LAWS, scan } from './lawCitationFindKit';

/**
 * 긴 글에서도 빨리 끝나게 고친 조각들이 예전과 같은 답을 낸다(T-165 검토 반영). 시간은 lawCitationFindPerf 가 재고, 여기서는 답을 잰다 —
 * 빠른 길(표·색인·이분 탐색)마다 느리지만 뻔한 길과 견준다.
 */

const WIDE_SPACE = String.fromCharCode(0x3000);
const NBSP = String.fromCharCode(0xa0);

describe('줄임말 정의 읽기 (T-165)', () => {
  it('따옴표 안의 앞뒤 공백은 줄임말이 아니다 — 안쪽 공백은 그대로다', () => {
    expect(aliasesDefinedIn('근로기준법(이하 "  법  "이라 한다)')).toEqual(['법']);
    expect(aliasesDefinedIn(`상법(이하 "${WIDE_SPACE}상 법${NBSP}"이라 한다)`)).toEqual(['상 법']);
    expect(aliasesDefinedIn('근로기준법( 이하  “법”  이라  한다 ) 민법(이하 영이라 한다) 상법(이하 "령")')).toEqual(['법', '영', '령']);
  });

  it('따옴표 안은 스무 자까지다 — 앞뒤 공백은 세지 않는다', () => {
    const twenty = '가'.repeat(20);
    expect(aliasesDefinedIn(`상법(이하 "   ${twenty}   ")`)).toEqual([twenty]);
    expect(aliasesDefinedIn(`상법(이하 "${twenty}가")`)).toEqual([]);
    expect(aliasesDefinedIn(`상법(이하 "가${' '.repeat(18)}나")`)).toEqual([`가${' '.repeat(18)}나`]);
    expect(aliasesDefinedIn(`상법(이하 "가${' '.repeat(19)}나")`)).toEqual([]);
  });

  it('따옴표 안이 비었거나 공백뿐이면 정의가 아니다', () => {
    expect(definesAlias('상법(이하 "") 제5조')).toBe(false);
    expect(definesAlias('상법(이하 "   ") 제5조')).toBe(false);
    expect(aliasDefinedAt('(이하 "   ") 제5조', 0)).toBeNull();
    // 정의가 아니므로 그 뒤의 조 번호는 상법에 붙지 않는다 — 상법은 이름만 나온 언급이다
    const r = scan('상법(이하 "   ") 제5조에 따른다.');
    expect(r.cites).toEqual([]);
    expect(r.mentions).toEqual(['commerce: 상법']);
    expect([...r.found.aliases.keys()]).toEqual([]);
  });

  it('이름 바로 뒤의 정의만 그 이름의 줄임말이다 — 정한 말과 정의가 차지한 길이를 준다', () => {
    const text = '근로기준법 (이하 "법"이라 한다) 제60조';
    expect(aliasDefinedAt(text, '근로기준법'.length)).toEqual({ alias: '법', length: ' (이하 "법"이라 한다)'.length });
    expect(aliasDefinedAt(text, 0)).toBeNull();
    // 정의는 이름 뒤 60자 안에 끝나야 한다
    expect(aliasDefinedAt(`${' '.repeat(40)}(이하 "법"이라 한다)`, 0)).not.toBeNull();
    expect(aliasDefinedAt(`${' '.repeat(50)}(이하 "법"이라 한다)`, 0)).toBeNull();
  });
});

describe('조 번호가 뒤따르는 자리 — 표가 자리마다 재는 것과 같다 (T-165)', () => {
  const TEXTS = [
    '법 제60조',
    '법   제60조, 영\t제5조 및 규칙 제1조',
    '근로기준법 시행령 제5조와 같은 법  시행규칙   제12조',
    `법${' '.repeat(20)}제1조 법${' '.repeat(21)}제1조 법${' '.repeat(22)}제1조`,
    `법 시행령${' '.repeat(12)}제1234조 법 시행규칙${' '.repeat(12)}제1234조 법시행규칙${' '.repeat(13)}제9999조`,
    '제1조제2조제3조 제12345조 제조 제1 조 시행령제1조 시행령 시행령 제1조',
    `법${WIDE_SPACE}${NBSP}\t 제7조\n법\n제8조 시행령\n제9조`,
    '제1조'.repeat(40),
    ' '.repeat(60),
    '',
  ];
  /** 자리마다 잰 답과 표의 답 — 참인 자리들 */
  const slowly = (text: string) => Array.from({ length: text.length + 1 }, (_, pos) => pos).filter((pos) => refsAhead(text, pos));
  const fromTable = (text: string) => [...refsAheadSpots(text)].flatMap((v, pos) => (v === 1 ? [pos] : []));

  it.each(TEXTS.map((t) => [JSON.stringify(t.length > 40 ? `${t.slice(0, 40)}…` : t), t]))('%s', (_name, text) => {
    expect(fromTable(text)).toEqual(slowly(text));
  });

  it('참인 자리가 실제로 있다 — 빈 답끼리 견준 것이 아니다', () => {
    expect(fromTable('법 제60조')).toEqual([1, 2]);
    expect(fromTable('법 시행령 제5조')).toEqual([1, 2, 5, 6]);
    // 창(24자) 안에 조 번호가 끝나야 한다 — '제1조' 앞의 공백 21칸은 들고 22칸은 넘는다
    expect(fromTable(`법${' '.repeat(21)}제1조`)[0]).toBe(1);
    expect(fromTable(`법${' '.repeat(22)}제1조`)[0]).toBe(2);
  });

  it('무작위로 섞은 글에서도 같다', () => {
    const PARTS = ['제', '1', '23', '4567', '조', '시행령', '시행규칙', ' ', '  ', '\t', WIDE_SPACE, '\n', '법', '영', ',', '제5조', '제12조'];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let round = 0; round < 300; round += 1) {
      let text = '';
      for (let i = 0; i < 30; i += 1) text += PARTS[Math.floor(next() * PARTS.length)];
      expect(fromTable(text), JSON.stringify(text)).toEqual(slowly(text));
    }
  });
});

describe('줄임말이 쓰인 자리 — 줄임말마다 글을 처음부터 찾던 것과 같은 자리를 같은 순서로 준다 (T-165)', () => {
  /** 예전 길 — 긴 줄임말부터, 줄임말마다 글을 처음부터 */
  function slowSpots(text: string, aliases: string[]) {
    const out: { start: number; end: number; alias: string }[] = [];
    for (const alias of [...new Set(aliases)].filter(Boolean).sort((a, b) => b.length - a.length)) {
      for (let i = text.indexOf(alias); i >= 0; i = text.indexOf(alias, i + 1)) {
        if (refsAhead(text, i + alias.length)) out.push({ start: i, end: i + alias.length, alias });
      }
    }
    return out;
  }

  it('긴 줄임말이 먼저, 같은 줄임말은 글 순서대로', () => {
    const text = '법 제1조와 기준법 제2조, 영 제3조 및 법 시행령 제4조. 법은 제5조';
    expect(aliasSpots(text, ['법', '영', '기준법'])).toEqual([
      { start: 7, end: 10, alias: '기준법' },
      { start: 0, end: 1, alias: '법' },
      { start: 9, end: 10, alias: '법' },
      { start: 24, end: 25, alias: '법' },
      { start: 16, end: 17, alias: '영' },
    ]);
    expect(aliasSpots(text, ['법', '영', '기준법'])).toEqual(slowSpots(text, ['법', '영', '기준법']));
    // 길이가 같으면 준 순서대로다
    expect(aliasSpots(text, ['영', '법']).map((s) => s.alias)).toEqual(['영', '법', '법', '법']);
  });

  it('조 번호가 뒤따르지 않는 자리는 주지 않는다. 줄임말이 없으면 글을 훑지 않는다', () => {
    expect(aliasSpots('법은 이 규정의 근거다. 법 제1조', ['법'])).toEqual([{ start: 14, end: 15, alias: '법' }]);
    expect(aliasSpots('법 제1조', [])).toEqual([]);
    expect(aliasSpots('법 제1조', ['', ''])).toEqual([]);
  });

  it('서로 겹치는 줄임말·공백이 든 줄임말·조 번호처럼 생긴 줄임말도 같다', () => {
    const CASES: [string, string[]][] = [
      ['법 시행령 제1조 시행령 제2조 법시행령 제3조', ['법', '시행령', '법 시행령']],
      ['제1조 제2조 제3조제4조', ['조', '1조', '제2조', '제3조 ']],
      ['근로 기준 법 제5조와 기준 법 제6조', ['근로 기준 법', '기준 법', '법']],
      ['가가가가 제1조 가가 제2조', ['가', '가가', '가가가']],
      [`법${WIDE_SPACE}제1조 법\n제2조 법${' '.repeat(30)}제3조`, ['법']],
      ['a1 제1조 a12 제2조 a123 제3조 1 제4조', ['a1', 'a12', 'a123', '1', '12', '123']],
    ];
    for (const [text, aliases] of CASES) expect(aliasSpots(text, aliases), text).toEqual(slowSpots(text, aliases));
  });

  it('무작위로 섞은 글과 줄임말에서도 같다', () => {
    const PARTS = ['법', '영', '기준법', '근로', ' ', '  ', '제1조', '제22조', '시행령', '조', '1', ',', '와 ', '\n', '가', '나'];
    let seed = 11;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const some = (n: number) => Array.from({ length: n }, () => PARTS[Math.floor(next() * PARTS.length)]).join('');
    for (let round = 0; round < 300; round += 1) {
      const text = some(40);
      const aliases = Array.from({ length: 1 + Math.floor(next() * 6) }, () => some(1 + Math.floor(next() * 3)).trim());
      expect(aliasSpots(text, aliases), `${JSON.stringify(text)} / ${JSON.stringify(aliases)}`).toEqual(slowSpots(text, aliases));
    }
  });
});

describe('이어 주는 줄임말 수의 상한 (T-166)', () => {
  const DICT = compileLawDictionary(LAWS);
  const define = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `상법(이하 "줄${from + i}"이라 한다)`).join(' ');

  it('상한까지만 잇는다 — 먼저 정한 것이 남고, 넘은 뒤에 정한 말은 그 조문 안에서도 줄임말이 아니다', () => {
    const found = findLawCitations([`${define(0, ALIAS_MAX + 50)} 줄0 제1조, 줄${ALIAS_MAX - 1} 제2조, 줄${ALIAS_MAX} 제3조`], DICT);
    expect(found.aliases.size).toBe(ALIAS_MAX);
    expect(found.aliases.has(`줄${ALIAS_MAX - 1}`)).toBe(true);
    expect(found.aliases.has(`줄${ALIAS_MAX}`)).toBe(false);
    const cited = found.groups.flatMap((g) => g.refs.map((r) => r.ref.articleNo));
    expect(cited).toEqual([1, 2]);
  });

  it('상한에 닿은 뒤에도 이미 있는 말의 뜻은 바꾼다 — 앞 조문에서 넘어온 것도 센다', () => {
    const first = findLawCitations([define(0, ALIAS_MAX)], DICT);
    expect(first.aliases.size).toBe(ALIAS_MAX);
    const next = findLawCitations(['민법(이하 "줄3"이라 한다) 줄3 제3조. 의료법(이하 "새말"이라 한다) 새말 제4조'], DICT, first.aliases);
    expect(next.aliases.size).toBe(ALIAS_MAX);
    expect(next.aliases.has('새말')).toBe(false);
    expect(next.groups.map((g) => [g.target.kind === 'registered' ? g.target.hits[0].law.id : '', g.refs[0].ref.articleNo])).toEqual([['civil', 3]]);
  });
});

describe('이음말뿐인 사이 — 받는 글은 예전 꼴과 같다 (T-165)', () => {
  /** 예전 꼴 — 짧은 글에서만 쓴다(긴 글에서는 길이의 제곱만큼 걸린다) */
  const OLD = /^[\s,，·ㆍ」』)）]*(?:와|과|및|또는|이나|나)?[\s,，「『(（]*$/;
  it('손으로 고른 글', () => {
    const YES = ['', ' ', '와 ', ' 및 ', '」와 「', ')，또는 (', ', ', '」 「', ' ·  ', '）나（', '」,  『', ' 이나 ', '과', ',,  ,', '「', ') (', '」 및'];
    const NO = ['와 과', '및 및', '「」', '( )', '에 따라', '와 ·', '「 」', ' x ', '나나', '또', '이', '은 ', '및)', '(및'];
    for (const w of YES) expect(isLinkOnly(w), JSON.stringify(w)).toBe(true);
    for (const w of NO) expect(isLinkOnly(w), JSON.stringify(w)).toBe(false);
    for (const w of [...YES, ...NO]) expect(isLinkOnly(w), JSON.stringify(w)).toBe(OLD.test(w));
  });

  it('여덟 글자까지의 모든 조합 가운데 무작위로 고른 글', () => {
    const CHARS = [' ', ',', '，', '·', 'ㆍ', '」', '』', ')', '）', '「', '『', '(', '（', '와', '과', '및', '또', '는', '이', '나', '\n', 'x'];
    let seed = 3;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let round = 0; round < 20000; round += 1) {
      const w = Array.from({ length: Math.floor(next() * 9) }, () => CHARS[Math.floor(next() * CHARS.length)]).join('');
      expect(isLinkOnly(w), JSON.stringify(w)).toBe(OLD.test(w));
    }
  });
});

describe('문장 끝 찾기 — 자리마다 다시 찾던 것과 같다 (T-165)', () => {
  const SENTENCE_END = /[.?!。](?=\s|$)|\n/g;
  const slow = (text: string, pos: number) => {
    SENTENCE_END.lastIndex = pos;
    return SENTENCE_END.exec(text)?.index ?? text.length;
  };
  it.each(['', '끝이 없는 글', '하나. 둘? 셋!\n넷。 다섯.', '3.5배 또는 1.2. 끝.', '\n\n\n', '마침표로 끝난다.', 'a.b. c.\td.\n'])('%j', (text) => {
    const at = sentenceEnds(text);
    for (let pos = 0; pos <= text.length + 1; pos += 1) expect(at(pos), `자리 ${pos}`).toBe(slow(text, pos));
  });
});

describe('범위 펴기 — 줄 세운 색인이 조항을 처음부터 훑는 것과 같다 (T-165)', () => {
  const KEYS = ['12//', '10//', '10의2//', '11//', '10/1/', '10/3/', '10/2/', '10/2/1', '10/2/3', '10/2/2의2', '10/2/2', '10의2/1/', '11/1/', '9//', '30//', 'x', '10//1'];
  const ref = (articleNo: number, o: Partial<LawRef> = {}): LawRef => ({ articleNo, articleBranch: null, clauseNo: null, itemNo: null, itemBranch: null, ...o });

  /** 예전 길 — 범위마다 조항 표를 처음부터 */
  function slow(from: LawRef, to: LawRef, limit: number): string[] {
    const level = (r: LawRef) => (r.itemNo !== null ? 2 : r.clauseNo !== null ? 1 : 0);
    const order = (no: number, branch: number | null) => no * 1000 + (branch ?? 0);
    if (level(from) !== level(to)) return [];
    const sameJo = from.articleNo === to.articleNo && (from.articleBranch ?? 0) === (to.articleBranch ?? 0);
    if (level(from) > 0 && !sameJo) return [];
    if (level(from) === 2 && from.clauseNo !== to.clauseNo) return [];
    const at = (r: LawRef) => (level(from) === 0 ? order(r.articleNo, r.articleBranch) : level(from) === 1 ? order(r.clauseNo ?? 0, null) : order(r.itemNo ?? 0, r.itemBranch));
    const found: { key: string; at: number }[] = [];
    for (const key of KEYS) {
      const m = /^(\d+)(?:의(\d+))?\/(\d*)\/(?:(\d+)(?:의(\d+))?)?$/.exec(key);
      if (!m) continue;
      const k = ref(Number(m[1]), { articleBranch: m[2] ? Number(m[2]) : null, clauseNo: m[3] ? Number(m[3]) : null, itemNo: m[4] ? Number(m[4]) : null, itemBranch: m[5] ? Number(m[5]) : null });
      if (level(k) !== level(from)) continue;
      if (level(from) > 0 && (k.articleNo !== from.articleNo || (k.articleBranch ?? 0) !== (from.articleBranch ?? 0))) continue;
      if (level(from) === 2 && k.clauseNo !== from.clauseNo) continue;
      if (at(k) > at(from) && at(k) <= at(to)) found.push({ key, at: at(k) });
    }
    if (found.length > limit) return found.filter((f) => f.at === at(to)).map((f) => f.key);
    return found.sort((a, b) => a.at - b.at).map((f) => f.key);
  }

  it('조·항·호 범위, 가지번호, 없는 끝점, 거꾸로 된 범위, 상한', () => {
    const index = rangeIndexOf(KEYS);
    const RANGES: [LawRef, LawRef][] = [
      [ref(9), ref(12)],
      [ref(10), ref(11)],
      [ref(10), ref(10, { articleBranch: 2 })],
      [ref(8), ref(40)],
      [ref(12), ref(9)],
      [ref(10), ref(10)],
      [ref(13), ref(29)],
      [ref(10, { clauseNo: 1 }), ref(10, { clauseNo: 3 })],
      [ref(10, { clauseNo: 0 }), ref(10, { clauseNo: 9 })],
      [ref(10, { clauseNo: 1 }), ref(11, { clauseNo: 3 })],
      [ref(10, { clauseNo: 2, itemNo: 1 }), ref(10, { clauseNo: 2, itemNo: 3 })],
      [ref(10, { clauseNo: 2, itemNo: 1 }), ref(10, { clauseNo: 2, itemNo: 2, itemBranch: 2 })],
      [ref(10, { clauseNo: 2, itemNo: 1 }), ref(10, { clauseNo: 3, itemNo: 3 })],
      [ref(10, { clauseNo: 9, itemNo: 1 }), ref(10, { clauseNo: 9, itemNo: 3 })],
      [ref(10), ref(10, { clauseNo: 3 })],
      [ref(10, { articleBranch: 2, clauseNo: 0 }), ref(10, { articleBranch: 2, clauseNo: 5 })],
      // 항 없이 조에 바로 달린 호
      [ref(10, { itemNo: 0 }), ref(10, { itemNo: 5 })],
    ];
    for (const [from, to] of RANGES) {
      for (const limit of [20, 2, 1, 0]) {
        const want = slow(from, to, limit);
        expect(expandRangeIn(index, from, to, limit), JSON.stringify([from, to, limit])).toEqual(want);
        expect(expandRange(from, to, KEYS, limit)).toEqual(want);
      }
    }
    // 뻔한 답 하나는 손으로 적어 둔다 — 견주는 두 길이 함께 틀리지 않았는지
    expect(expandRangeIn(index, ref(9), ref(12))).toEqual(['10//', '10의2//', '11//', '12//']);
    expect(expandRangeIn(index, ref(9), ref(12), 3)).toEqual(['12//']);
  });
});
