import { describe, expect, it } from 'vitest';
import { lawNamesOf } from '../apps/api/src/ask/ask-answer';
import { checkReport, cleanInline, stripLawJoInText, stripUngroundedJo } from '../apps/api/src/ask/ask-report';

/**
 * SEARCH-4 조 번호 거르기 반례 탐침의 지적(T-209) — 가지 번호 뒤의 마침표·굵게·낫표·겹친 조사, '의' 뒤 금액, 괄호 안 번호에 붙은
 * 조사, 닫는 낫표 뒤 조사, 앞 법령을 가리키는 말, '관련 법령'·'혹은'·'시행령 및 시행규칙', 다른 가운뎃점 글자, '3조 교대',
 * 꺾쇠로 감싼 이름, 긴 칸에서 오래 도는 정규식.
 */

const none = new Set<string>();
const lawsOf = (...xs: [string, string][]) => lawNamesOf(xs.map(([lawName, label]) => ({ lawName, label })));
const keep = (xs: string[], jo: string[], laws: ReturnType<typeof lawNamesOf>) => {
  for (const t of xs) expect(stripLawJoInText(t, new Set(jo), none, laws), t).toBe(t);
};
const l60 = lawsOf(['근로기준법', '제60조']);
const j60 = new Set(['제60조']);
const strip60 = (t: string) => stripLawJoInText(t, j60, none, l60);

describe('가지 번호와 금액 (SEARCH-4, T-209 반례 탐침)', () => {
  it('가지 번호 뒤에 마침표·굵게·낫표·따옴표·쌍점·겹친 조사·서술격이 와도 준 가지 번호를 남긴다 (T-209)', () => {
    keep(
      [
        '근로기준법 제76조의2.', '근로기준법 제76조의 2.', '**근로기준법 제76조의 2**에 따라', '「근로기준법 제76조의 2」에 따라',
        '근로기준법 제76조의 2"에 따라', '근로기준법 제76조의 2: 직장 내 괴롭힘', '근로기준법 제76조의 2에서는', '근로기준법 제76조의 2로서',
        '근로기준법 제76조의 2와의 관계', '근로기준법 제76조의 2이며', '근로기준법 제76조의 2이다', '근로기준법 제76조의 2라는 조항',
      ],
      ['제76조의2'],
      lawsOf(['근로기준법', '제76조의2']),
    );
  });

  it('준 적 없는 가지 번호는 마침표·조사 앞에서도 통째로 지운다 (T-209)', () => {
    expect(strip60('근로기준법 제60조의2.')).toBe('근로기준법.');
    expect(strip60('근로기준법 제60조의 2에서는')).toBe('근로기준법에서는');
  });

  it("'의' 뒤 금액('500만 원'·'1,000만 원'·'1천만 원')은 가지 번호가 아니다 — 준 조는 남기고, 준 적 없는 조를 지워도 금액은 남는다 (T-209)", () => {
    const l116 = lawsOf(['근로기준법', '제116조']);
    keep(['근로기준법 제116조의 500만 원 이하의 과태료', '근로기준법 제116조의 1,000만 원 이하의 벌금', '근로기준법 제116조의 1천만 원'], ['제116조'], l116);
    expect(stripLawJoInText('근로기준법 제99조의 500만 원 이하의 과태료', new Set(['제116조']), none, l116)).toBe('근로기준법의 500만 원 이하의 과태료');
    expect(stripLawJoInText('근로기준법 제99조의 1,000만 원', new Set(['제116조']), none, l116)).toBe('근로기준법의 1,000만 원');
    // 띄어 쓴 단위('500 만원'·'15 일'·'1 년')도 가지 번호의 뒤가 아니다
    keep(['근로기준법 제60조의 500 만원', '근로기준법 제60조의 15 일', '근로기준법 제60조의 1 년'], ['제60조'], l60);
    expect(strip60('근로기준법 제99조의 500 만원')).toBe('근로기준법의 500 만원');
  });

  it("'3조 교대'·'3조 맞교대'·'3조 2교대'·'1조 2천억 원'은 조 번호가 아니다 (T-209)", () => {
    keep(['근로기준법상 3조 교대 근무를 운영한다면', '근로기준법상 3조 맞교대', '근로기준법상 3조 2교대', '근로기준법 위반 과징금 1조 2천억 원'], ['제60조'], l60);
  });
});

describe('지운 번호에 붙어 있던 조사 (SEARCH-4, T-209 반례 탐침)', () => {
  it('괄호 안 맨 앞의 번호를 지우면 조사를 이름에 붙이고 괄호를 걷는다 — 조사가 괄호 안에 홀로 남지 않는다 (T-209)', () => {
    expect(strip60('근로기준법(제99조에 따른 연차휴가)')).toBe('근로기준법에 따른 연차휴가');
    expect(strip60('근로기준법(제99조를 근거로 한 기준)')).toBe('근로기준법을 근거로 한 기준');
    expect(strip60('근로기준법(제99조, 제98조에 따른 휴가)')).toBe('근로기준법에 따른 휴가');
    expect(strip60('근로기준법 시행령(제99조에 따른 기준)')).toBe('근로기준법 시행령에 따른 기준');
    expect(strip60('근로기준법(제99조)')).toBe('근로기준법');
  });

  it('굵게 한 번호와 조사, 굵게 한 이름 뒤의 번호를 지워도 조사가 이름에 붙는다 (T-209)', () => {
    expect(strip60('근로기준법 **제99조에** 따라')).toBe('근로기준법에 따라');
    expect(strip60('근로기준법 **제99조의** 취지')).toBe('근로기준법의 취지');
    expect(strip60('근로기준법 **제99조에서** 정한')).toBe('근로기준법에서 정한');
    expect(strip60('**근로기준법상** 제99조에 따라')).toBe('**근로기준법**에 따라');
  });

  it('닫는 낫표·따옴표·괄호 뒤의 조사도 이름의 받침에 맞춘다 (T-209)', () => {
    expect(strip60('「근로기준법 제99조」를 위반하지 않도록')).toBe('「근로기준법」을 위반하지 않도록');
    expect(strip60('"근로기준법 제99조"를 지킨다')).toBe('"근로기준법"을 지킨다');
    expect(strip60('근로기준법 제99조(연차 유급휴가)를 따른다')).toBe('근로기준법(연차 유급휴가)을 따른다');
  });

  it("번호에 붙은 서술격('라는'·'여야'·'고')도 이름의 받침에 맞추고, 준 번호면 그대로 둔다 (T-209)", () => {
    expect(strip60('근로기준법 제99조라는 조항')).toBe('근로기준법이라는 조항');
    expect(strip60('근로기준법 제99조여야 한다')).toBe('근로기준법이어야 한다');
    expect(strip60('근로기준법 제99조고')).toBe('근로기준법이고');
    expect(strip60('근로기준법 제99조요')).toBe('근로기준법이요');
    expect(strip60('근로기준법 제99조여도')).toBe('근로기준법이어도');
    expect(strip60('근로기준법 제99조야말로')).toBe('근로기준법이야말로');
    expect(strip60('근로기준법 제60조라는 조항')).toBe('근로기준법 제60조라는 조항');
  });
});

describe('가리키는 말·법령·이음·가운뎃점 (SEARCH-4, T-209 반례 탐침)', () => {
  it("'모법'·'상위법'·'관련법'·'위의 법률'·'관련 법률'은 앞 법령을 가리킨다 — 준 번호는 남기고 준 적 없는 번호는 지운다 (T-209)", () => {
    const dec = lawsOf(['근로기준법', '제60조'], ['근로기준법 시행령', '제30조']);
    const jo = ['제60조', '제30조'];
    keep(['시행령 제30조는 모법 제60조를 구체화한다', '위의 법률 제60조에 따라', '관련 법률 제60조에 따라', '상위법 제60조에 따라', '관련법 제60조'], jo, dec);
    expect(stripLawJoInText('상위 법률 제61조에 따라', new Set(jo), none, dec)).toBe('상위 법률에 따라');
  });

  it("'관련 법령'의 번호, '혹은'·'/'·';'·'그리고'로 이은 번호, '시행령 및 시행규칙' 뒤 번호도 거른다 (T-209)", () => {
    expect(strip60('관련 법령 제99조에 따라')).toBe('관련 법령에 따라');
    for (const t of ['근로기준법 제60조 혹은 제99조', '근로기준법 제60조/제99조', '근로기준법 제60조; 제99조', '근로기준법 제60조 그리고 제99조']) {
      expect(strip60(t), t).toBe('근로기준법 제60조');
      expect(stripUngroundedJo(t, j60), t).toBe('근로기준법 제60조');
    }
    expect(strip60('근로기준법 시행령 및 시행규칙 제99조')).toBe('근로기준법 시행령 및 시행규칙');
    expect(strip60('근로기준법 시행령·시행규칙 제99조')).toBe('근로기준법 시행령·시행규칙');
  });

  it('가운뎃점을 어느 글자로 써도 같은 법령 이름이다 — 준 번호는 남기고 준 적 없는 번호는 지운다 (T-209)', () => {
    const eq = lawsOf(['남녀고용평등과 일ㆍ가정 양립 지원에 관한 법률', '제19조']);
    // ∙(U+2219)·•(U+2022)·⋅(U+22C5)·･(U+FF65)·가운뎃점·한글 아래아
    const dots = [0x2219, 0x2022, 0x22c5, 0xff65, 0xb7, 0x318d].map((c) => String.fromCharCode(c));
    keep(dots.map((d) => `남녀고용평등과 일${d}가정 양립 지원에 관한 법률 제19조`), ['제19조'], eq);
    const bullet = `남녀고용평등과 일${dots[0]}가정 양립 지원에 관한 법률`;
    expect(stripLawJoInText(`${bullet} 제20조`, new Set(['제19조']), none, eq)).toBe(bullet);
  });

  it('꺾쇠로 감싼 법령 이름은 태그가 아니다 — 칸 정리가 이름을 지우지 않는다. 영문 태그는 걷는다 (T-209)', () => {
    const cell = cleanInline('<근로기준법> 제60조에 따라', 700);
    expect(cell).toBe('<근로기준법> 제60조에 따라');
    expect(strip60(cell)).toBe(cell);
    expect(cleanInline('<b>근로기준법</b> 제60조', 700)).toBe('근로기준법 제60조');
    expect(cleanInline('부합<!-- x -->합니다<br/>', 700)).toBe('부합합니다');
    expect(cleanInline('<span style="color:red">부합</span>', 700)).toBe('부합');
  });
});

/** 되돌려 보기(변이)에서 살아남은 규칙 — 규칙 하나를 빼도 기존 시험이 통과하던 곳을 하나씩 고정한다 */
describe('되돌려 보기가 찾은 빈틈 — 가지 번호 뒤 단위·소수, 금액, 이름 맞추기 (SEARCH-4, T-209)', () => {
  it("붙여 쓴 '의' 뒤 숫자에 단위·소수점이 붙으면 가지 번호가 아니다 — '제60조의15일'·'제56조의1.5배' (T-209)", () => {
    const l56 = lawsOf(['근로기준법', '제56조']);
    keep(['근로기준법 제60조의15일 연차휴가'], ['제60조'], l60);
    keep(['근로기준법 제56조의1.5배 가산수당', '근로기준법 제56조의 1.5배 가산임금'], ['제56조'], l56);
    expect(strip60('근로기준법 제53조의12시간 한도')).toBe('근로기준법의12시간 한도');
    expect(stripUngroundedJo('근로기준법 제60조의15일', j60)).toBe('근로기준법 제60조의15일');
    expect(stripUngroundedJo('근로기준법 제56조의1.5배', new Set(['제56조']))).toBe('근로기준법 제56조의1.5배');
    expect(stripUngroundedJo('근로기준법 제56조의 1.5배', new Set(['제56조']))).toBe('근로기준법 제56조의 1.5배');
  });

  it("'1조 2천억 원'은 금액이다 — 법령 이름 뒤에 와도 조 번호로 보지 않는다 (T-209)", () => {
    keep(['근로기준법상 1조 2천억 원', '공정거래법상 1조 2천억 원 규모의 과징금'], ['제60조'], l60);
    expect(stripLawJoInText('공정거래법상 1조 2천억 원 규모의 과징금', j60, none)).toBe('공정거래법상 1조 2천억 원 규모의 과징금');
  });

  it("준 법령 이름과 맞는 낱말이면 그 법령의 번호만 본다 — '고용보험법 제13조'를 보험료징수법의 번호로 남기지 않는다 (T-209)", () => {
    const laws = lawsOf(['고용보험 및 산업재해보상보험의 보험료징수 등에 관한 법률', '제13조'], ['고용보험법', '제5조']);
    expect(stripLawJoInText('고용보험법 제13조에 따라', new Set(['제13조', '제5조']), none, laws)).toBe('고용보험법에 따라');
  });

  it("'ㆍ'·'∙'로 이은 두 법령 이름도 마지막 이름이 번호의 법령이다 (T-209)", () => {
    const laws = lawsOf(['근로기준법', '제60조'], ['산업안전보건법', '제23조']);
    keep([0x318d, 0x2219].map((c) => `산업안전보건법${String.fromCharCode(c)}근로기준법 제60조`), ['제60조', '제23조'], laws);
  });

  it("'…에 관한 법률'을 '…에 관한 법'으로 써도 같은 법령이다 (T-209)", () => {
    keep(['파견근로자 보호 등에 관한 법 제5조에 따라', '파견근로자보호등에관한법 제5조'], ['제5조'], lawsOf(['파견근로자 보호 등에 관한 법률', '제5조']));
  });
});

describe('긴 칸에서도 곧 끝난다 (SEARCH-4, T-209 반례 탐침)', () => {
  const lawJo = new Set(['제60조', '제23조', '제30조']);
  // 부하가 큰 기계에서도 흔들리지 않게 세 번까지 재어 가장 짧은 값을 본다 — 이차 시간이면 세 번 모두 넘는다
  const within = (ms: number, f: () => unknown) => {
    let best = Infinity;
    for (let i = 0; i < 3 && best >= ms; i += 1) {
      const started = Date.now();
      f();
      best = Math.min(best, Date.now() - started);
    }
    expect(best).toBeLessThan(ms);
  };

  it('이름 뒤의 긴 공백 — 공백을 이름·괄호·굵게 사이에 나누어 보며 오래 돌지 않는다 (T-209)', () => {
    within(500, () => {
      stripLawJoInText(`${'가'.repeat(200)}법${' '.repeat(300)}x`, lawJo, none, l60);
      stripLawJoInText(`근로기준법 ${' '.repeat(1000)}**x`, lawJo, none, l60);
      stripLawJoInText(`법${' '.repeat(1500)}x`, lawJo, none, l60);
    });
  });

  it("'법' 글자만 이어진 긴 글 — 이름을 글자마다 다시 시작하지 않는다 (T-209)", () => {
    within(500, () => {
      stripLawJoInText('법'.repeat(20_000), lawJo, none, l60);
      stripLawJoInText('법률'.repeat(10_000), lawJo, none, l60);
    });
  });

  it('번호 뒤의 긴 공백 — 법령 칸 정리가 공백마다 끝까지 읽지 않는다 (T-209)', () => {
    within(500, () => {
      stripUngroundedJo(`조${' '.repeat(40_000)}x`, lawJo);
      stripUngroundedJo(`제60조${' '.repeat(20_000)}x`, lawJo);
    });
  });

  it("꺾쇠가 이어진 긴 글('<<<…'·'<a<a…') — '<'마다 200자를 다시 읽지 않는다 (T-209)", () => {
    within(500, () => {
      cleanInline('<'.repeat(1_000_000), 700);
      cleanInline('<a'.repeat(1_000_000), 700);
    });
  });

  it('칸마다 상한까지 채운 30행 보고서 — 띄어 쓰지 않은 앞 글을 이름마다 다시 훑지 않는다 (T-209)', () => {
    const fill = (n: number) => {
      const a = Math.floor((2 * n) / 3);
      return `${'a'.repeat(a)}1${'법1조'.repeat(Math.floor((n - a - 1) / 3))}`;
    };
    const raw = {
      answerable: true, lead: fill(700), listKind: 'summary', conclusion: fill(700), basis: fill(500), citations: ['R1'], lawCitations: ['L1'],
      rows: Array.from({ length: 30 }, () => ({ area: fill(80), current: fill(300), law: fill(300), verdict: '부합', advice: fill(300) })),
      priorities: Array.from({ length: 5 }, () => ({ title: fill(80), detail: fill(400) })),
    };
    within(500, () => checkReport(raw, { refs: new Set(['R1']), lawRefs: new Set(['L1']), lawJo }));
  });

  it('띄어 쓰지 않은 긴 이름 앞부분과 번호 뒤 긴 공백 — 앞 글은 200자까지만 보고, 쉼표 앞 공백을 공백마다 다시 읽지 않는다 (T-209 반례 재탐침)', () => {
    within(500, () => {
      stripLawJoInText(`${'가'.repeat(20_000)}·법 제1조`, lawJo, none, l60);
      stripLawJoInText(`근로기준법 제99조${' '.repeat(40_000)}x`, lawJo, none, l60);
    });
  });
});

describe("'제'가 붙은 조 번호 뒤의 교대 (SEARCH-4, T-209 되돌려 보기)", () => {
  it("'제53조 2교대'의 제53조는 조 번호다 — 준 적 없으면 지운다. '제'가 없는 '4조 2교대'는 교대 근무라 그대로다 (T-209)", () => {
    expect(strip60('근로기준법 제53조 2교대 근무자의 연장근로 한도')).toBe('근로기준법 2교대 근무자의 연장근로 한도');
    keep(['근로기준법상 4조 2교대 근무', '근로기준법 제60조 2교대 근무자'], ['제60조'], l60);
  });
});
