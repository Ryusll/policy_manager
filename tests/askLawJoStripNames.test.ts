import { describe, expect, it } from 'vitest';
import { lawNamesOf } from '../apps/api/src/ask/ask-answer';
import { stripLawJoInText } from '../apps/api/src/ask/ask-report';

/**
 * SEARCH-4 조 번호 거르기의 마지막 검토(다섯째 차례) 반례(T-209) — 띄어 쓴 '의' 뒤 숫자를 가지 번호로 읽어 준 조를 지우고 글을
 * 깨뜨리던 것('제93조의 10인' → '근로기준법인'), 가운뎃점으로 이은 두 법령을 한 이름으로 보아 준 번호를 지우던 것, 붙여 쓴
 * '해당법'·'이법'을 이름으로 보던 것.
 */

const none = new Set<string>();

describe('띄어 쓴 가지 번호 (SEARCH-4, T-209 마지막 검토)', () => {
  const lsa = lawNamesOf([
    { lawName: '근로기준법', label: '제93조' },
    { lawName: '근로기준법', label: '제24조' },
    { lawName: '근로기준법', label: '제60조' },
  ]);
  const jo = new Set(['제93조', '제24조', '제60조']);

  it("'의' 뒤 숫자에 단위·기호가 붙으면 가지 번호가 아니다 — 준 조는 남기고, 준 적 없는 조를 지워도 글이 깨지지 않는다 (T-209)", () => {
    for (const t of ['근로기준법 제93조의 10인 이상 사업장', '근로기준법 제24조의 4가지 요건', '근로기준법 제60조의 15~25일 연차', '근로기준법 제60조의 2/3 이상']) {
      expect(stripLawJoInText(t, jo, none, lsa), t).toBe(t);
    }
    expect(stripLawJoInText('근로기준법 제99조의 4가지 요건', jo, none, lsa)).toBe('근로기준법의 4가지 요건');
    expect(stripLawJoInText('근로기준법 제99조의 10인 이상', jo, none, lsa)).toBe('근로기준법의 10인 이상');
  });

  it("띄어 쓴 '의 2'는 뒤가 끝·공백·문장부호·'제'·조사 하나일 때 가지 번호다 (T-209)", () => {
    const harass = lawNamesOf([{ lawName: '근로기준법', label: '제76조의2' }]);
    const j76 = new Set(['제76조의2']);
    for (const t of ['근로기준법 제76조의 2에 따라', '근로기준법 제76조의 2, 제76조의 2', '근로기준법 제76조의 2(직장 내 괴롭힘의 금지)']) {
      expect(stripLawJoInText(t, j76, none, harass), t).toBe(t);
    }
    expect(stripLawJoInText('근로기준법 제76조의 3에 따라', j76, none, harass)).toBe('근로기준법에 따라');
    // '3가지'는 가지 번호가 아니라 제76조다 — 준 것은 제76조의2뿐이라 지우고 '의 3가지'는 남긴다
    expect(stripLawJoInText('근로기준법 제76조의 3가지 유형', j76, none, harass)).toBe('근로기준법의 3가지 유형');
  });
});

describe('가운뎃점으로 이은 이름과 가리키는 이름 (SEARCH-4, T-209 마지막 검토)', () => {
  it('가운뎃점으로 이은 법령은 마지막 이름이 번호의 법령이다 — 그 법령의 준 번호는 남기고, 회사 규정 뒤의 시행규칙은 건드리지 않는다 (T-209)', () => {
    const sj = lawNamesOf([{ lawName: '중대재해 처벌 등에 관한 법률', label: '제4조' }]);
    const j4 = new Set(['제4조']);
    expect(stripLawJoInText('산업안전보건법·중대재해처벌법 제4조', j4, none, sj)).toBe('산업안전보건법·중대재해처벌법 제4조');
    const osh = lawNamesOf([{ lawName: '산업안전보건법', label: '제4조' }]);
    expect(stripLawJoInText('산업안전보건법·중대재해처벌법 제4조', j4, none, osh)).toBe('산업안전보건법·중대재해처벌법');
    const dec = lawNamesOf([{ lawName: '근로기준법 시행령', label: '제30조' }]);
    const j30 = new Set(['제30조']);
    expect(stripLawJoInText('근로기준법·시행령 제30조', j30, none, dec)).toBe('근로기준법·시행령 제30조');
    expect(stripLawJoInText('근로기준법ㆍ시행령 제31조', j30, none, dec)).toBe('근로기준법ㆍ시행령');
    expect(stripLawJoInText('여비규정·시행규칙 제5조', j30, none, dec)).toBe('여비규정·시행규칙 제5조');
  });

  it('가운뎃점이 든 법령 이름 — 온전한 이름과 그 줄임말 뒤의 준 번호를 남긴다 (T-209)', () => {
    const low = lawNamesOf([{ lawName: '저출산ㆍ고령사회기본법', label: '제5조' }]);
    const j5 = new Set(['제5조']);
    expect(stripLawJoInText('저출산·고령사회기본법 제5조', j5, none, low)).toBe('저출산·고령사회기본법 제5조');
    expect(stripLawJoInText('저출산·고령사회법 제5조', j5, none, low)).toBe('저출산·고령사회법 제5조');
    expect(stripLawJoInText('저출산·고령사회법 제6조', j5, none, low)).toBe('저출산·고령사회법');
  });

  it("붙여 쓴 '해당법'·'이법'·'당해법'은 앞 법령을 가리킨다 — 준 번호를 지우지 않는다 (T-209)", () => {
    const lsb = lawNamesOf([{ lawName: '근로기준법', label: '제60조' }]);
    const j60 = new Set(['제60조']);
    for (const t of ['해당법 제60조에 따라', '이법 제60조에 따라', '당해법 제60조에 따라']) expect(stripLawJoInText(t, j60, none, lsb), t).toBe(t);
    expect(stripLawJoInText('해당법 제61조에 따라', j60, none, lsb)).toBe('해당법에 따라');
  });
});
