import { describe, expect, it } from 'vitest';
import { evidenceSource, type VersionForEvidence } from '../apps/api/src/law-links/evidence-version';
import { compileLawDictionary, type KnownAliases } from '../apps/api/src/law-links/law-citation-dict';
import { definesAlias, findLawCitations } from '../apps/api/src/law-links/law-citation-find';
import { type LawArticleIndex, resolveCitations } from '../apps/api/src/law-links/law-citation-resolve';
import { LAWS } from './lawCitationFindKit';

/**
 * 인용 찾기가 긴 글에서 멈추지 않는다(T-165 검토 반영) — 조문 본문은 20만 자까지 들어온다(텍스트 가져오기, policy-import.dto).
 *
 * 찾기는 요청을 받는 줄기에서 돈다(Node 는 한 줄기다). 공백·따옴표·괄호·'제'·숫자·가운뎃점을 길게 늘어놓은 글에서 정규식이 뒤로
 * 물러나며 다시 맞추거나, 인용마다 글 끝까지 다시 훑으면 걸리는 시간이 길이의 제곱으로 늘고, 그동안 API 가 다른 요청에 답하지 못한다
 * (검토 재현 — `회사(이하 "` 뒤에 공백 12,000자를 가져오면 그 뒤 자동 찾기가 2.7초 동안 /health 를 막았다).
 *
 * 재는 것: 찾기 전체(줄임말 정의가 있는지 → 인용 찾기 → 법령조항에 잇기)가 쓴 CPU 시간. 벽시계가 아니다 — 시험을 돌리는 장비가
 * 다른 일로 바빠도 덜 흔들리게. 한도는 20만 자에 300ms 다. 장비가 느릴 때를 대비해, 같은 길이의 평범한 글(문장마다 인용이 하나씩
 * 있는 글)을 읽는 시간의 열 배가 그보다 크면 그쪽을 쓴다. 가장 촘촘한 글(세 글자마다 인용 하나)이 평범한 글의 네다섯 배이고,
 * 고치기 전의 꼴들은 스무 배에서 수천 배였다.
 * 먼저 2만 자로 잰다. 거기서 이미 20만 자의 한도를 넘으면 20만 자는 돌리지 않는다(제곱으로 느는 꼴은 20만 자에서 몇 분에서 몇 시간이
 * 걸리고, 도는 동안 멈출 수 없다).
 */

const DICT = compileLawDictionary(LAWS);

/** 조 500개에 항 셋, 항마다 호 둘 — 큰 법령 하나 크기(5,000행)다. 범위 인용은 이 안에서 편다 */
const NODE_KEYS: string[] = [];
for (let jo = 1; jo <= 500; jo += 1) {
  NODE_KEYS.push(`${jo}//`);
  for (let hang = 1; hang <= 3; hang += 1) NODE_KEYS.push(`${jo}/${hang}/`, `${jo}/${hang}/1`, `${jo}/${hang}/2`);
}
const INDEX: LawArticleIndex = new Map(['labor', 'commerce', 'civil'].map((id) => [id, new Map(NODE_KEYS.map((k) => [k, `${id}:${k}`]))]));

const FULL = 200_000;
const SIZES = [FULL / 10, FULL];
const BUDGET_MS = 300;
const PLAIN_TIMES = 10;
/** 한도를 이만큼 넘으면 다시 재지 않는다 — 잡음이 아니다 */
const FAR_OVER = 5;

const cpuMs = () => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};

function findAll(text: string, known?: KnownAliases) {
  definesAlias(text);
  const found = findLawCitations([text], DICT, known);
  return { found, resolved: resolveCitations(found.groups, INDEX) };
}

function timeOf(text: string, known?: KnownAliases): number {
  const t0 = cpuMs();
  findAll(text, known);
  return cpuMs() - t0;
}

/** 길이 n 으로 되풀이한 글 */
const rep = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
/** 머리와 꼬리 사이를 채운 글 — 검토 재현의 꼴 */
const around = (head: string, fill: string, tail: string) => (n: number) => head + rep(fill, Math.max(n - head.length - tail.length, 1)) + tail;
const repeated = (unit: string) => (n: number) => rep(unit, n);

const WIDE_SPACE = String.fromCharCode(0x3000);
const NBSP = String.fromCharCode(0xa0);

/** 평범한 글 — 문장마다 인용이 하나 있다. 한도를 정하는 잣대다 */
const PLAIN = rep('회사는 근로기준법 제60조에 따라 연차 유급휴가를 주어야 한다. ', FULL);
const budgetNow = () => Math.max(BUDGET_MS, PLAIN_TIMES * timeOf(PLAIN));
let firstBudget: number | undefined;

/**
 * 한도 안에 끝나는가. 한 번 넘었다고 바로 떨어뜨리지 않는다 — 쓰레기 수집이 끼어들었거나 장비가 그 순간 느려진 것일 수 있다. 그럴 때는
 * 평범한 글을 바로 다시 재서 한도를 맞추고 두 번까지 더 잰다(가장 빠른 값으로 본다)
 */
function expectWithinBudget(make: (n: number) => string, known?: KnownAliases) {
  let budget = (firstBudget ??= Math.min(budgetNow(), budgetNow(), budgetNow()));
  for (const n of SIZES) {
    const text = make(n);
    let ms = timeOf(text, known);
    for (let again = 0; again < 2 && ms >= budget && ms < budget * FAR_OVER; again += 1) {
      budget = Math.max(budget, budgetNow());
      ms = Math.min(ms, timeOf(text, known));
    }
    expect(ms, `${n.toLocaleString('en-US')}자에 ${ms.toFixed(0)}ms — 한도 ${budget.toFixed(0)}ms`).toBeLessThan(budget);
  }
}

const TIMEOUT = 120_000;

describe('글자 하나·둘을 20만 자 늘어놓아도 한도 안에 끝난다 (T-165)', () => {
  const ONE = [' ', '\t', WIDE_SPACE, NBSP, '"', '“', '(', '）', '「', '제', '1', '·', 'ㆍ', ',', '법', '\n'];
  it.each(ONE.map((u) => [JSON.stringify(u), u]))('%s 만', (_name, unit) => expectWithinBudget(repeated(unit)), TIMEOUT);

  const MIX = [' ', '"', '(', '제', '1', '·'];
  const pairs = MIX.flatMap((a, i) => MIX.slice(i + 1).map((b) => a + b));
  it.each(pairs.map((u) => [JSON.stringify(u), u]))('%s 를 번갈아', (_name, unit) => expectWithinBudget(repeated(unit)), TIMEOUT);
});

describe('정의·인용 사이를 길게 벌려도 한도 안에 끝난다 (T-165)', () => {
  const CASES: [string, (n: number) => string][] = [
    // 검토 재현 ① — 줄임말 정의의 따옴표 뒤 공백
    ['상법(이하 " + 공백 + x 제1조에 따른다.', around('상법(이하 "', ' ', 'x 제1조에 따른다.')],
    ['상법(이하 " + 탭', around('상법(이하 "', '\t', 'x 제1조에 따른다.')],
    ['상법(이하 " + 전각 공백 + "이라 한다) 제1조', around('상법(이하 "', WIDE_SPACE, '"이라 한다) 제1조')],
    ['회사(이하 " + 공백 (법령 이름 없이)', around('이 규정은 회사(이하 "', ' ', '')],
    ['상법(이하 + 공백 + 법이라 한다) 제1조', around('상법(이하', ' ', '법이라 한다) 제1조')],
    ['상법(이하 "법" + 공백 + 이라 + 공백 + 한다)', (n) => `상법(이하 "법"${rep(' ', n / 2)}이라${rep(' ', n / 2)}한다) 제1조`],
    ['상법( + 공백 + 이하 "법")', around('상법(', ' ', '이하 "법") 제1조')],
    // 검토 재현 ② — 인용과 다음 법령 이름 사이
    ['상법 제1조 + 공백 + x 민법 제2조', around('상법 제1조', ' ', 'x 민법 제2조')],
    ['상법 제1조 + 쉼표 + 민법 제2조', around('상법 제1조', ',', ' 민법 제2조')],
    ['상법 제1조 + 닫는 낫표 + 여는 낫표 + 민법 제2조', (n) => `상법 제1조${rep('」', n / 2)}${rep('「', n / 2)}민법 제2조`],
    ['상법 제1조 + 공백·쉼표 + x 민법 제2조', around('상법 제1조', ' ,', 'x 민법 제2조')],
    // 그 밖에 공백을 끝없이 넘는 자리
    ['상법 + 공백 + 시행령 제1조', around('상법', ' ', '시행령 제1조')],
    ['같은 + 공백 + 법 제1조', around('상법 제1조와 같은', ' ', '법 제2조')],
    ['상법 제1조부터 + 공백 + 제9조까지', around('상법 제1조부터', ' ', '제9조까지')],
    ['상법 제1조를 적용을 + 공백 + 받지 아니한다', around('상법 제1조를 적용을', ' ', '받지 아니한다.')],
    ['법 + 공백 + 제1조 (낫표 없는 이름)', around('가나법', ' ', '제1조')],
    ['공백 + 관한 법률 제1조 (앞말을 거꾸로 읽는다)', around('가나에', ' ', '관한 법률 제1조')],
  ];
  it.each(CASES)('%s', (_name, make) => expectWithinBudget(make), TIMEOUT);
});

describe('인용·정의를 20만 자 되풀이해도 한도 안에 끝난다 (T-165)', () => {
  /** 서로 다른 줄임말을 끝없이 정하고 쓴다 — 줄임말 수만큼 글을 다시 훑지 않는가 */
  const manyAliases = (n: number) => {
    const parts: string[] = [];
    for (let i = 0, len = 0; len < n; i += 1) {
      parts.push(`상법(이하 "가${i}"이라 한다) 가${i} 제${(i % 400) + 1}조 `);
      len += parts[i].length;
    }
    return parts.join('').slice(0, n);
  };
  /** 법령에 붙지 않은 정의('(이하 "회사"라 한다)')만 끝없이 */
  const manyLooseAliases = (n: number) => {
    const parts: string[] = [];
    for (let i = 0, len = 0; len < n; i += 1) {
      parts.push(`(이하 "나${i}") `);
      len += parts[i].length;
    }
    return `${parts.join('').slice(0, n)} 나1 제1조`;
  };
  /** 서로 다른 범위를 끝없이 */
  const manyRanges = (n: number) => {
    const parts: string[] = [];
    for (let i = 0, len = 0; len < n; i += 1) {
      const from = (i % 300) + 1;
      parts.push(`상법 제${from}조부터 제${from + 15 + (i % 7)}조까지 `);
      len += parts[i].length;
    }
    return parts.join('').slice(0, n);
  };
  const CASES: [string, (n: number) => string][] = [
    // 문장이 끝나지 않는 글에서 인용마다 문장 끝을 다시 찾지 않는가
    ['상법 제1조 (마침표 없이)', repeated('상법 제1조 ')],
    ['상법 제1조와 민법 제2조 및 (이음말로만 이어진다)', repeated('상법 제1조와 민법 제2조 및 ')],
    ['근로기준법 (언급만)', repeated('근로기준법 ')],
    ['같은 법 제1조', (n) => `상법 제1조 ${rep('같은 법 제2조 ', n)}`],
    ['상법 제1조, 제2조, 제3조, (열거)', repeated('상법 제1조, 제2조, 제3조, 제4조, 제5조, ')],
    ['상법 제1조제1항제1호 및 제2호', repeated('상법 제1조제1항제1호 및 제2호, ')],
    ['서로 다른 범위', manyRanges],
    // 낫표 없는 이름을 거꾸로 읽을 때 낱말이 끝나지 않는다
    ['1법제1조 (붙여 쓴 글)', repeated('1법제1조')],
    ['가법 제1조 가법 제1조', repeated('가법 제1조 ')],
    ['가나에 관한 법률 제1조', repeated('가나에 관한 법률 제1조 ')],
    ['가 및 나 및 … 에 관한 법률 제1조', repeated('가나 및 다라 및 마바에 관한 법률 제1조 ')],
    ['「가나다법」 제1조', repeated('「가나다법」 제1조 ')],
    ['여는 낫표와 긴 이름', repeated(`「${'가'.repeat(79)}`)],
    // 줄임말
    ['상법(이하 "법"이라 한다) 법 제1조', repeated('상법(이하 "법"이라 한다) 법 제1조 ')],
    ['서로 다른 줄임말을 정하고 쓴다', manyAliases],
    ['법령에 붙지 않은 정의만', manyLooseAliases],
    ['(이하 " 만 되풀이', repeated('(이하 "')],
    ['(이하 "가" 공백', repeated('(이하 "가"   ')],
    ['줄임말 한 글자가 글 전체에 깔린다', (n) => `상법(이하 "1")${rep('제1조', n)}`],
    ['줄임말이 글 전체에 깔리고 조 번호가 뒤따른다', (n) => `상법(이하 "조") 민법(이하 "1조") ${rep('제1조', n)}`],
  ];
  it.each(CASES)('%s', (_name, make) => expectWithinBudget(make), TIMEOUT);

  it('앞 조문에서 줄임말이 아무리 많이 넘어와도 한도 안이다 — 넘기는 줄임말 수에는 상한이 있다', () => {
    const first = findAll(manyAliases(FULL)).found;
    // 넘기는 수는 정의한 수(만 개쯤)가 아니라 상한까지다. 먼저 정한 것이 남는다
    expect(first.aliases.size).toBeGreaterThan(0);
    expect(first.aliases.size).toBeLessThanOrEqual(200);
    expect(first.aliases.has('가0')).toBe(true);
    expectWithinBudget(repeated('가0 제1조 가1 제2조 법 제3조 '), first.aliases);
  }, TIMEOUT);
});

describe('인용이 많은 긴 조문의 근거 원천 고르기 (T-165)', () => {
  it('판 본문을 인용마다 다시 다듬지 않는다 — 20만 자 본문, 판 셋, 인용 1,500개', () => {
    // 자동 찾기는 조문을 잡은 트랜잭션 안에서 인용마다 원천 판을 고른다. 그때마다 판 본문에서 공백을 다시 지우면 이 크기에서 십여 초가
    // 걸려 트랜잭션 제한을 넘는다. 한도는 찾기의 다섯 배 — 고치기 전은 그 몇 배였고 고친 뒤는 열 배쯤 여유가 있다
    const versions: VersionForEvidence[] = [1, 2, 3].map((n) => ({
      id: `v${n}`,
      versionNum: n,
      status: n === 3 ? 'draft' : n === 2 ? 'published' : 'archived',
      effectiveDate: new Date('2026-01-01T00:00:00Z'),
      repealedOn: null,
      content: `${PLAIN}${n}`,
    }));
    const today = new Date('2026-12-20T00:00:00Z');
    const pick = () => {
      const t0 = cpuMs();
      let found = 0;
      for (let i = 0; i < 1500; i += 1) found += evidenceSource(versions, `근로기준법 제${i % 3 === 0 ? 60 : i}조`, today).evidenceFromBody ? 1 : 0;
      expect(found).toBe(500);
      return cpuMs() - t0;
    };
    let budget = 5 * (firstBudget ??= Math.min(budgetNow(), budgetNow(), budgetNow()));
    let ms = pick();
    for (let again = 0; again < 2 && ms >= budget; again += 1) {
      budget = Math.max(budget, 5 * budgetNow());
      ms = Math.min(ms, pick());
    }
    expect(ms, `${ms.toFixed(0)}ms — 한도 ${budget.toFixed(0)}ms`).toBeLessThan(budget);
  }, TIMEOUT);
});
