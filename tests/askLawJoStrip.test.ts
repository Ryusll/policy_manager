import { describe, expect, it } from 'vitest';
import { lawNamesOf } from '../apps/api/src/ask/ask-answer';
import { checkReport, cleanInline, stripLawJoInText, stripUngroundedJo, type ReportContext } from '../apps/api/src/ask/ask-report';

/**
 * SEARCH-4 준 적 없는 법령 조 번호 지우기의 재검토 반영(T-207·T-209) — 범위 표기, 이름 뒤 '상'·'의', '제' 없는 조, 따로 쓴
 * 시행령, 굵게로 감싼 이름, 지운 뒤 조사·괄호·굵게 짝, 이름이 '법'으로 끝나는 회사 규정, 법령 이름까지 맞추기.
 */

const none = new Set<string>();

describe('범위와 다른 꼴의 조 번호 (SEARCH-4, T-209 재검토)', () => {
  it('범위는 한 덩어리로 지운다 — 뒤 번호만 남지 않는다 (T-209)', () => {
    expect(stripLawJoInText('근로기준법 제60조부터 제62조까지 본다', none)).toBe('근로기준법 본다');
    expect(stripLawJoInText('근로기준법 제60조 내지 제62조에 따라', none)).toBe('근로기준법에 따라');
    expect(stripLawJoInText('근로기준법 제60조~제62조', none)).toBe('근로기준법');
    // 한쪽 끝만 줬으면 범위째 지운다, 둘 다 줬으면 그대로
    expect(stripLawJoInText('근로기준법 제60조부터 제62조까지', new Set(['제60조']))).toBe('근로기준법');
    const both = new Set(['제60조', '제62조']);
    expect(stripLawJoInText('근로기준법 제60조부터 제62조까지', both)).toBe('근로기준법 제60조부터 제62조까지');
  });

  it("이름 뒤 '상'·'의', '제' 없는 조, 따로 쓴 시행령, 굵게로 감싼 이름도 본다 (T-209)", () => {
    expect(stripLawJoInText('근로기준법상 제60조에 따라', none)).toBe('근로기준법에 따라');
    expect(stripLawJoInText('근로기준법의 제60조를 본다', none)).toBe('근로기준법을 본다');
    expect(stripLawJoInText('근로기준법 60조에 따라', none)).toBe('근로기준법에 따라');
    expect(stripLawJoInText('근로기준법 및 시행령 제30조', none)).toBe('근로기준법 및 시행령');
    expect(stripLawJoInText('근로기준법 제60조와 같은 법 시행령 제30조', none)).toBe('근로기준법과 같은 법 시행령');
    expect(stripLawJoInText('**근로기준법** **제60조**', none)).toBe('**근로기준법**');
    // 금액('1조원')은 조 번호가 아니다
    expect(stripLawJoInText('근로기준법 1조원 규모', none)).toBe('근로기준법 1조원 규모');
  });
});

describe('지운 뒤의 글 (SEARCH-4, T-209 재검토)', () => {
  it('조사를 법령 이름의 받침에 맞춘다 — 을·은·이·과·으로, ㄹ 받침은 로 (T-209)', () => {
    expect(stripLawJoInText('근로기준법 제60조를 보면', none)).toBe('근로기준법을 보면');
    expect(stripLawJoInText('근로기준법 제60조는 정한다', none)).toBe('근로기준법은 정한다');
    expect(stripLawJoInText('근로기준법 제60조가 정한다', none)).toBe('근로기준법이 정한다');
    expect(stripLawJoInText('근로기준법 제60조와는 상관없다', none)).toBe('근로기준법과는 상관없다');
    expect(stripLawJoInText('근로기준법 제60조로 정한다', none)).toBe('근로기준법으로 정한다');
    expect(stripLawJoInText('어느 법률 제5조로 정한다', none)).toBe('어느 법률로 정한다');
    expect(stripLawJoInText('**근로기준법 제60조**를 본다', none)).toBe('**근로기준법**을 본다');
    // 띄어 쓴 다음 낱말은 조사가 아니다
    expect(stripLawJoInText('근로기준법 제60조 가산임금', none)).toBe('근로기준법 가산임금');
  });

  it('받침 표시로 쓰는 글자가 원문에 있어도 조사를 고치는 표시로 읽지 않는다 — 고친 글에서는 걷고, 고칠 것이 없으면 원문 그대로 (T-207)', () => {
    const odd = String.fromCharCode(0xe001);
    expect(stripLawJoInText(`근로기준법 제60조를 보고 서식${odd}를 낸다`, none)).toBe('근로기준법을 보고 서식를 낸다');
    expect(stripLawJoInText(`취업규칙 서식${odd}를 낸다`, none)).toBe(`취업규칙 서식${odd}를 낸다`);
  });

  it('굵게 짝·괄호 안 쉼표·이름 뒤 굵게를 맞춘다 (T-209)', () => {
    expect(stripLawJoInText('근로기준법(**제60조 등**)', none)).toBe('근로기준법(등)');
    expect(stripLawJoInText('근로기준법(제60조, 시행일 2027-01-01)', none)).toBe('근로기준법(시행일 2027-01-01)');
    expect(stripLawJoInText('**근로기준법** 제60조에 따라', none)).toBe('**근로기준법**에 따라');
  });

  it('근거 번호를 지운 자리의 공백이 문장 부호 앞에 남지 않는다 (T-207)', () => {
    expect(cleanInline('규정에 맞습니다 [R1].', 100)).toBe('규정에 맞습니다.');
    expect(cleanInline('제2조 (R1, L1), 제3조', 100)).toBe('제2조, 제3조');
  });
});

describe('회사 규정 이름과 법령 이름 맞추기 (SEARCH-4, T-209 재검토)', () => {
  it("'같은 법'은 회사 규정 이름이 '법'으로 끝나도 법령으로 본다 — 이름이 그 자리에서 끝날 때만 회사 규정 (T-209)", () => {
    const company = new Set(['사내 보안법']);
    expect(stripLawJoInText('같은 법 제99조에 따라', none, company)).toBe('같은 법에 따라');
    expect(stripLawJoInText('사내 보안법 제3조에 따라', none, company)).toBe('사내 보안법 제3조에 따라');
    // 회사 규정 이름이 법령 이름으로 끝나도 그 법령의 조는 법령으로 본다
    expect(stripLawJoInText('근로기준법 제99조에 따라', none, new Set(['사내 근로기준법']))).toBe('근로기준법에 따라');
  });

  it('준 법령 이름을 주면 이름까지 맞춘다 — 다른 법의 같은 번호는 지우고, 이름 모르는 같은 법은 번호로 본다 (T-209)', () => {
    const names = lawNamesOf([
      { lawName: '근로기준법', label: '제60조제1항' },
      { lawName: '근로기준법 시행령', label: '제30조' },
    ]);
    expect([...names.entries()].map(([k, v]) => [k, [...v]])).toEqual([
      ['근로기준법', ['제60조']],
      ['근로기준법시행령', ['제30조']],
    ]);
    const jo = new Set(['제60조', '제30조']);
    expect(stripLawJoInText('「근로기준법」 제60조와 산업안전보건법 제60조', jo, none, names)).toBe('「근로기준법」 제60조와 산업안전보건법');
    expect(stripLawJoInText('근로기준법 시행령 제30조', jo, none, names)).toBe('근로기준법 시행령 제30조');
    expect(stripLawJoInText('산업안전보건법 시행령 제30조', jo, none, names)).toBe('산업안전보건법 시행령');
    expect(stripLawJoInText('같은 법 제60조', jo, none, names)).toBe('같은 법 제60조');
  });

  it('검토 표의 법령 칸도 이름까지 맞춘다 — checkReport 가 준 법령 이름을 넘긴다 (T-209)', () => {
    const names = lawNamesOf([{ lawName: '근로기준법', label: '제60조' }]);
    const ctx: ReportContext = { refs: new Set(['R1']), lawRefs: new Set(['L1']), lawJo: new Set(['제60조']), lawNames: names };
    const raw = {
      answerable: true,
      lead: '근로기준법 제60조와 산업안전보건법 제60조를 봅니다.',
      rows: [{ area: '연차', law: '산업안전보건법 제60조', current: '제5조', verdict: '부합', advice: '현행 유지' }],
      priorities: [],
      conclusion: '현행 유지',
      citations: ['R1'],
      lawCitations: ['L1'],
    };
    const out = checkReport(raw, ctx);
    expect((out.blocks[0] as { text: string }).text).toBe('근로기준법 제60조와 산업안전보건법을 봅니다.');
    expect((out.blocks[1] as { rows: { law: string }[] }).rows[0].law).toBe('산업안전보건법');
  });
});

describe('마지막 검토의 반례 — 준 번호를 지우지 않고, 회사 조를 건드리지 않는다 (SEARCH-4, T-209)', () => {
  it("'동법·본법 시행령'은 앞 법령의 시행령, 법제처 약칭도 준 법령의 이름이다 (T-209)", () => {
    const names = lawNamesOf([
      { lawName: '근로기준법', label: '제60조' },
      { lawName: '근로기준법 시행령', label: '제30조' },
    ]);
    const jo = new Set(['제60조', '제30조']);
    for (const t of ['근로기준법 제60조 및 동법 시행령 제30조', '근로기준법 제60조 및 본법 시행령 제30조']) expect(stripLawJoInText(t, jo, none, names), t).toBe(t);
    const short = new Map([
      ['중대재해 처벌 등에 관한 법률', '중대재해처벌법'],
      ['기간제 및 단시간근로자 보호 등에 관한 법률', '기간제법'],
    ]);
    const abbr = lawNamesOf(
      [
        { lawName: '중대재해 처벌 등에 관한 법률', label: '제4조' },
        { lawName: '중대재해 처벌 등에 관한 법률 시행령', label: '제4조' },
        { lawName: '기간제 및 단시간근로자 보호 등에 관한 법률', label: '제4조' },
      ],
      short,
    );
    const j4 = new Set(['제4조']);
    for (const t of ['중대재해처벌법 제4조에 따라', '중대재해처벌법 시행령 제4조', '기간제법 제4조를 본다']) expect(stripLawJoInText(t, j4, none, abbr), t).toBe(t);
    // 약칭이 다른 법의 같은 번호는 지운다
    expect(stripLawJoInText('청탁금지법 제4조에 따라', j4, none, abbr)).toBe('청탁금지법에 따라');
  });

  it("띄어 쓴 '…에 관한 법률'은 이름까지 맞춘다 — 가리키는 말 뒤의 '법률'만 번호로 본다 (T-209)", () => {
    const lsa = lawNamesOf([{ lawName: '근로기준법', label: '제6조' }]);
    const j6 = new Set(['제6조']);
    expect(stripLawJoInText('파견근로자 보호 등에 관한 법률 제6조를 본다', j6, none, lsa)).toBe('파견근로자 보호 등에 관한 법률을 본다');
    const dispatch = lawNamesOf([{ lawName: '파견근로자 보호 등에 관한 법률', label: '제6조' }]);
    expect(stripLawJoInText('「파견근로자 보호 등에 관한 법률」 제6조를 본다', j6, none, dispatch)).toBe('「파견근로자 보호 등에 관한 법률」 제6조를 본다');
    expect(stripLawJoInText('같은 법률 제6조', j6, none, lsa)).toBe('같은 법률 제6조');
  });

  it('한 조 안의 범위·떨어진 시행령·굵게로 나눈 나열도 본다 (T-209)', () => {
    expect(stripLawJoInText('근로기준법 제60~62조에 따라', none)).toBe('근로기준법에 따라');
    expect(stripLawJoInText('근로기준법 제60-62조', none)).toBe('근로기준법');
    expect(stripLawJoInText('근로기준법 제60~62조', new Set(['제60조', '제62조']))).toBe('근로기준법 제60~62조');
    expect(stripUngroundedJo('근로기준법 제60~62조', new Set(['제60조']))).toBe('근로기준법');
    // 앞 끝만 빠져도 지운다
    expect(stripLawJoInText('근로기준법 제60~62조', new Set(['제62조']))).toBe('근로기준법');
    expect(stripUngroundedJo('제60~62조에 따라', new Set(['제62조']))).toBe('에 따라');
    // 붙임표로 쓴 범위도 물결표 범위와 같이 판정한다 — 범위가 든 나열은 한 덩어리
    for (const dash of ['~', '-', '–']) expect(stripLawJoInText(`근로기준법 제60${dash}62조 및 제70조`, new Set(['제60조', '제62조'])), dash).toBe('근로기준법');
    // '조항'은 '항'까지 지운다
    expect(stripUngroundedJo('제60조항에 따라', new Set())).toBe('에 따라');
    expect(stripLawJoInText('근로기준법에 따르면 시행령 제99조가 정한다', none)).toBe('근로기준법에 따르면 시행령이 정한다');
    expect(stripLawJoInText('**근로기준법 제60조** 및 **제61조**', none)).toBe('**근로기준법**');
    expect(stripLawJoInText('**근로기준법 제60조** 및 **제61조**', new Set(['제61조']))).toBe('**근로기준법 제61조**');
  });

  it("지운 뒤 글이 깨지지 않는다 — 굵게 안의 조사, '라는'·'이다', '조항' (T-209)", () => {
    expect(stripLawJoInText('근로기준법 **제60조를** 보면', none)).toBe('근로기준법을 보면');
    expect(stripLawJoInText('근로기준법 제60조라는 조항', none)).toBe('근로기준법이라는 조항');
    expect(stripLawJoInText('근거는 근로기준법 제60조다.', none)).toBe('근거는 근로기준법이다.');
    expect(stripLawJoInText('근로기준법 제60조항에 따라', none)).toBe('근로기준법에 따라');
  });

  it("'와'·'과'·'-' 뒤의 번호는 그 법의 나열로 보지 않는다 — 회사 규정의 조일 수 있다 (T-209)", () => {
    const j60 = new Set(['제60조']);
    for (const t of ['근로기준법 제60조와 제23조(연차휴가)를 비교', '근로기준법 제60조 - 제23조']) expect(stripLawJoInText(t, j60), t).toBe(t);
    expect(stripLawJoInText('근로기준법 제99조와 제23조(연차휴가)를 비교', none)).toBe('근로기준법과 제23조(연차휴가)를 비교');
  });
});

describe('준 번호를 지우거나 글을 깨뜨리던 꼴 (SEARCH-4, T-209 마지막 검토)', () => {
  const lsa = lawNamesOf([
    { lawName: '근로기준법', label: '제60조' },
    { lawName: '근로기준법 시행령', label: '제30조' },
  ]);
  const lsaJo = new Set(['제60조', '제30조']);

  it("'제60조의 15일'의 숫자는 가지 번호가 아니다 — 준 조를 남기고, 지워도 '근로기준법일'이 되지 않는다 (T-209)", () => {
    expect(stripLawJoInText('근로기준법 제60조의 15일 연차휴가', lsaJo, none, lsa)).toBe('근로기준법 제60조의 15일 연차휴가');
    expect(stripLawJoInText('근로기준법 제60조의 80% 출근 요건', lsaJo, none, lsa)).toBe('근로기준법 제60조의 80% 출근 요건');
    expect(stripLawJoInText('근로기준법 제56조의 50% 가산임금', lsaJo, none, lsa)).toBe('근로기준법의 50% 가산임금');
    expect(stripUngroundedJo('근로기준법 제60조의 15일', lsaJo)).toBe('근로기준법 제60조의 15일');
    // 붙여 쓴 가지 번호는 그대로 가지 번호다
    expect(stripLawJoInText('근로기준법 제60조의2에 따라', lsaJo, none, lsa)).toBe('근로기준법에 따라');
  });

  it("가운뎃점('·'·'ㆍ')·붙여 쓴 '같은법'·따로 쓴 '법'·줄임말로 쓴 준 법령의 조는 남긴다 (T-209)", () => {
    const eq = lawNamesOf([{ lawName: '남녀고용평등과 일ㆍ가정 양립 지원에 관한 법률', label: '제18조' }]);
    const t = '남녀고용평등과 일·가정 양립 지원에 관한 법률 제18조';
    expect(stripLawJoInText(t, new Set(['제18조']), none, eq)).toBe(t);
    for (const s of ['같은법 제60조에 따라', '이 경우 법 제60조에 따라', '근기법 제60조에 따라']) expect(stripLawJoInText(s, lsaJo, none, lsa), s).toBe(s);
    expect(stripLawJoInText('근기법 제99조에 따라', lsaJo, none, lsa)).toBe('근기법에 따라');
    const pipa = lawNamesOf([{ lawName: '개인정보 보호법', label: '제29조' }]);
    expect(stripLawJoInText('개인정보법 제29조에 따라', new Set(['제29조']), none, pipa)).toBe('개인정보법 제29조에 따라');
  });

  it("준 이름으로 끝나는 다른 법령('난민법'의 '민법')과 약칭처럼 끝나는 법령('중대재해법')의 지어낸 조는 지운다 (T-209)", () => {
    const civil = lawNamesOf([{ lawName: '민법', label: '제2조' }]);
    expect(stripLawJoInText('난민법 제2조에 따라', new Set(['제2조']), none, civil)).toBe('난민법에 따라');
    expect(stripLawJoInText('중대재해법 제99조에 따라', lsaJo, none, lsa)).toBe('중대재해법에 따라');
    expect(stripLawJoInText('고령자고용법 제99조', lsaJo, none, lsa)).toBe('고령자고용법');
    // 줄임말은 끝 글자까지 같아야 한다('근기법'은 근로기준법 시행령이 아니다), 준 이름에 든 짧은 법령('난민법'의 '민법')은 다른 법령이다
    expect(stripLawJoInText('근기법 제30조에 따라', lsaJo, none, lsa)).toBe('근기법에 따라');
    const refugee = lawNamesOf([{ lawName: '난민법', label: '제2조' }]);
    expect(stripLawJoInText('민법 제2조에 따라', new Set(['제2조']), none, refugee)).toBe('민법에 따라');
  });

  it("줄임말로 볼 수 있어도 다른 법령이면 그 번호로 남기지 않는다 — 준 이름이 먼저, 두 글자 이름은 줄임말이 아니다, 첫 글자가 같아야 한다 (T-209)", () => {
    const ins = lawNamesOf([
      { lawName: '고용보험법', label: '제10조' },
      { lawName: '고용보험 및 산업재해보상보험의 보험료징수 등에 관한 법률', label: '제13조' },
    ]);
    const insJo = new Set(['제10조', '제13조']);
    expect(stripLawJoInText('고용보험법 제13조에 따라', insJo, none, ins)).toBe('고용보험법에 따라');
    expect(stripLawJoInText('고용보험법 제10조에 따라', insJo, none, ins)).toBe('고용보험법 제10조에 따라');
    const rent = lawNamesOf([{ lawName: '민간임대주택에 관한 특별법', label: '제2조' }]);
    expect(stripLawJoInText('민법 제2조에 따라', new Set(['제2조']), none, rent)).toBe('민법에 따라');
    const pipa = lawNamesOf([{ lawName: '개인정보 보호법', label: '제29조' }]);
    expect(stripLawJoInText('이 회사는 정보보호법 제29조에 따라', new Set(['제29조']), none, pipa)).toBe('이 회사는 정보보호법에 따라');
    // '…법률'은 '…법'으로 줄인다('파견법'), 글자가 차례대로 들어 있지 않으면 줄임말이 아니다('근무법')
    const dispatch = lawNamesOf([{ lawName: '파견근로자 보호 등에 관한 법률', label: '제6조' }]);
    expect(stripLawJoInText('이 회사는 파견법 제6조에 따라', new Set(['제6조']), none, dispatch)).toBe('이 회사는 파견법 제6조에 따라');
    expect(stripLawJoInText('근무법 제60조에 따라', lsaJo, none, lsa)).toBe('근무법에 따라');
  });

  it("'위법'은 시행령의 법이 아니고, 긴 문장의 앞 글이 이름 가운데서 잘리지 않는다 (T-209)", () => {
    const t = '근로기준법 제60조에 비추어 위법 소지가 있고 시행령 제30조도 같은 취지다.';
    expect(stripLawJoInText(t, lsaJo, none, lsa)).toBe(t);
    const long = '근로기준법 제60조에 따라 연차휴가 사용 촉진 제도와 미사용 수당 지급 기준을 함께 살펴보면 그 세부 절차와 시행령 제30조가 적용된다.';
    expect(stripLawJoInText(long, lsaJo, none, lsa)).toBe(long);
  });

  it("받침 뒤의 '였'·'여서'·'예요'·'면'·'면서'·'지만'도 이름에 맞춘다 (T-209)", () => {
    expect(stripLawJoInText('근거는 근로기준법 제99조였습니다.', none)).toBe('근거는 근로기준법이었습니다.');
    expect(stripLawJoInText('근로기준법 제99조여서 그렇다', none)).toBe('근로기준법이어서 그렇다');
    expect(stripLawJoInText('근로기준법 제99조예요', none)).toBe('근로기준법이에요');
    expect(stripLawJoInText('근로기준법 제99조면 된다', none)).toBe('근로기준법이면 된다');
    expect(stripLawJoInText('근로기준법 제99조면서 다르다', none)).toBe('근로기준법이면서 다르다');
    expect(stripLawJoInText('근로기준법 제99조지만 다르다', none)).toBe('근로기준법이지만 다르다');
  });

  it("교대 근무('4조 2교대')와 띄어 쓴 금액('1조 원')은 조 번호가 아니고, 법령 칸에서 지운 번호 앞의 이음은 남지 않는다 (T-209)", () => {
    for (const s of ['근로기준법상 4조 2교대 근무는 허용된다', '근로기준법 1조 원 규모']) expect(stripLawJoInText(s, none), s).toBe(s);
    expect(stripUngroundedJo('근로기준법 제60조와 제61조', new Set(['제60조']))).toBe('근로기준법 제60조');
    expect(stripUngroundedJo('제60조 및 제99조(근로기준법)', new Set(['제60조']))).toBe('제60조(근로기준법)');
  });
});
