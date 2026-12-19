import { describe, expect, it } from 'vitest';
import { lawNamesOf } from '../apps/api/src/ask/ask-answer';
import { checkReport, stripLawJoInText, type ReportContext } from '../apps/api/src/ask/ask-report';
import { cleanInline, stripUngroundedJo } from '../apps/api/src/ask/ask-report-clean';

/**
 * SEARCH-4 조 번호 거르기 — S11 마지막 검토가 찾은 회귀(T-209). 원문 괄호 머리의 '또는'을 걷던 것, 띄어 쓴 괄호의 덧붙인 말을 지운
 * 번호의 제목으로 보던 것, '의 2' 뒤의 '회의'·'주의'·'차이'를 단위로 읽어 준 가지 번호를 지우던 것, 칸 길이로 자른 자리의 번호 조각.
 */

const none = new Set<string>();
const lawsOf = (xs: [string, string][]) => lawNamesOf(xs.map(([lawName, label]) => ({ lawName, label })), new Map());
const l60 = lawsOf([['근로기준법', '제60조']]);
const strip60 = (t: string) => stripLawJoInText(t, new Set(['제60조']), none, l60);
const l762 = lawsOf([['근로기준법', '제76조의2']]);
const strip762 = (t: string) => stripLawJoInText(t, new Set(['제76조의2']), none, l762);

describe('지운 번호 둘레의 괄호 (SEARCH-4, T-209 마지막 검토)', () => {
  it("원문 괄호 머리의 '또는'·'및'은 그대로 둔다 — 걷는 것은 맨 앞 번호를 지우고 남긴 괄호의 이음뿐이다 (T-209)", () => {
    expect(strip60('근로기준법 제99조에 따라 근로자대표(또는 노동조합)와 서면 합의가 필요합니다.')).toBe(
      '근로기준법에 따라 근로자대표(또는 노동조합)와 서면 합의가 필요합니다.',
    );
    expect(strip60('근로기준법 제99조에 따라 노사(및 근로자대표)가 정한다')).toBe('근로기준법에 따라 노사(및 근로자대표)가 정한다');
    const dec = lawsOf([['근로기준법', '제60조'], ['근로기준법 시행령', '제30조']]);
    expect(stripLawJoInText('근로기준법(제99조 및 시행령 제30조)', new Set(['제60조', '제30조']), none, dec)).toBe('근로기준법(시행령 제30조)');
  });

  it('띄어 쓴 괄호는 숫자·법령 이름·참고가 들었으면 지운 번호의 제목이 아니다 (T-209)', () => {
    const two = lawsOf([['근로기준법', '제60조'], ['근로자퇴직급여 보장법', '제8조']]);
    const t = '근로기준법 제60조 및 제99조 (근로자퇴직급여 보장법 제8조 참고)';
    expect(stripLawJoInText(t, new Set(['제60조', '제8조']), none, two)).toBe('근로기준법 제60조 (근로자퇴직급여 보장법 제8조 참고)');
    // 띄어 쓴 조 제목은 붙여 쓴 제목처럼 지운 번호와 함께 걷는다
    expect(strip60('근로기준법 제60조 및 제99조 (벌칙)에 따라')).toBe('근로기준법 제60조에 따라');
    expect(strip60('근로기준법 제60조 및 제99조(벌칙)에 따라')).toBe('근로기준법 제60조에 따라');
  });
});

describe("띄어 쓴 '의 2' 뒤의 낱말 (SEARCH-4, T-209 마지막 검토)", () => {
  it("'회의'·'주의'·'차이'·'인가'는 단위가 아니라 낱말이다 — 준 가지 번호를 지우지 않는다 (T-209)", () => {
    for (const t of ['근로기준법 제76조의 2 회의 결과', '근로기준법 제76조의 2 주의 의무', '근로기준법 제76조의 2 차이', '근로기준법 제76조의 2 인가 신청']) {
      expect(strip762(t), t).toBe(t);
    }
    // 준 번호가 아니면 가지 번호째 지운다
    expect(strip762('근로기준법 제99조의 2 회의 결과')).toBe('근로기준법 회의 결과');
    // 띄어 쓴 단위는 그대로 단위다
    expect(strip60('근로기준법 제60조의 15 일을 부여')).toBe('근로기준법 제60조의 15 일을 부여');
  });
});

describe('칸 길이로 자른 자리의 번호 조각 (SEARCH-4, T-209 마지막 검토)', () => {
  const ctx: ReportContext = { refs: new Set(['R1']), lawRefs: new Set(['L1']), lawJo: new Set(['제60조']), lawNames: l60 };
  const row = { area: '연차', law: '근로기준법 제60조', current: '제5조', verdict: '부합', advice: '현행 유지' };
  const leadOf = (lead: string) => {
    const out = checkReport({ answerable: true, lead, rows: [row], priorities: [], conclusion: '결론', basis: '', citations: ['R1'] }, ctx);
    expect(out.answerable, lead.slice(-30)).toBe(true);
    const first = out.blocks[0];
    return first.type === 'paragraph' ? first.text : '';
  };

  it("직답이 '제9'·'제99'·'제99조 제1' 뒤에서 잘려도 준 조문 밖 번호 조각이 남지 않는다 (T-209)", () => {
    const tail = ' 근로기준법 제99조에 따라 연차를 준다.';
    for (const cut of [1, 2]) {
      // 직답은 700자에서 자른다 — '…'를 붙일 자리 하나를 빼고 '제9'·'제99' 뒤에서 끝나게 맞춘다
      const lead = `${'가'.repeat(699 - ' 근로기준법 제'.length - cut)}${tail}`;
      expect(leadOf(lead).endsWith(' 근로기준법…'), `cut ${cut}`).toBe(true);
    }
    const lead = `${'가'.repeat(699 - ' 근로기준법 제99조 제1'.length)} 근로기준법 제99조 제1항에 따라 연차를 준다.`;
    expect(leadOf(lead).endsWith(' 근로기준법…')).toBe(true);
    // 자르지 않은 글은 그대로 거른다
    expect(leadOf('근로기준법 제60조에 따라 15일을 준다.')).toBe('근로기준법 제60조에 따라 15일을 준다.');
    expect(leadOf('근로기준법 제99조에 따라 15일을 준다.')).toBe('근로기준법에 따라 15일을 준다.');
  });
});

describe('S11 최종 검토가 찾은 조 번호 거르기 결함 (SEARCH-4, T-209)', () => {
  const two = lawsOf([['근로기준법', '제60조'], ['근로자퇴직급여 보장법', '제8조']]);
  const dec = lawsOf([['근로기준법', '제60조'], ['근로기준법 시행령', '제30조']]);

  it("숫자·'법'·'령' 글자가 든 띄어 쓴 조 제목도 지운 번호의 제목이다 — 지운 번호를 다시 적은 괄호도 걷는다 (T-209)", () => {
    for (const t of ['제64조 (최저 연령과 취직인허증)', '제51조 (3개월 이내의 탄력적 근로시간제)', '제14조 (법령 요지 등의 게시)']) {
      expect(strip60(`근로기준법 제60조 및 ${t}에 따라`), t).toBe('근로기준법 제60조에 따라');
    }
    expect(strip60('근로기준법 제60조 및 제99조 (제99조 단서 참고)')).toBe('근로기준법 제60조');
    expect(strip60('근로기준법 제60조 및 제99조(제99조 단서 참고)')).toBe('근로기준법 제60조');
  });

  it('붙여 쓴 괄호도 법령 조 번호가 든 덧붙인 말이면 제목이 아니다 — 준 조문을 함께 지우지 않는다 (T-209)', () => {
    const t = '근로기준법 제60조 및 제99조(근로자퇴직급여 보장법 제8조 참고)';
    expect(stripLawJoInText(t, new Set(['제60조', '제8조']), none, two)).toBe('근로기준법 제60조(근로자퇴직급여 보장법 제8조 참고)');
    const d = '근로기준법 제60조 및 제99조(및 같은 법 시행령 제30조)';
    expect(stripLawJoInText(d, new Set(['제60조', '제30조']), none, dec)).toBe('근로기준법 제60조(및 같은 법 시행령 제30조)');
    expect(strip60('근로기준법 제60조 및 제51조(3개월 이내의 탄력적 근로시간제)에 따라')).toBe('근로기준법 제60조에 따라');
  });

  it("번호를 모두 지운 자리 뒤 괄호의 머리 이음('(또는 …')은 원문대로 둔다 — 뜻이 바뀌지 않게 (T-209)", () => {
    expect(strip60('근로기준법 제99조(또는 노동조합 합의)에 따라')).toBe('근로기준법(또는 노동조합 합의)에 따라');
    expect(stripLawJoInText('근로기준법 제99조(및 시행령 제30조)에 따라', new Set(['제60조', '제30조']), none, dec)).toBe(
      '근로기준법(및 시행령 제30조)에 따라',
    );
  });

  it("두 가지로 읽히는 번호('제50조의 1 주의'·'제76조의 2 명의')는 어느 읽기든 준 번호면 남긴다 — 글 칸과 법령 칸 모두 (T-209)", () => {
    const strip50 = (t: string) => stripLawJoInText(t, new Set(['제50조']), none, lawsOf([['근로기준법', '제50조']]));
    for (const t of ['근로기준법 제50조의 1 주의 근로시간', '근로기준법 제50조의 2 회의 교육']) expect(strip50(t), t).toBe(t);
    for (const t of ['근로기준법 제76조의 2 명의 변경', '근로기준법 제76조의 2 건의 사항', '근로기준법 제76조의 2 원만 해결']) {
      expect(strip762(t), t).toBe(t);
    }
    expect(stripUngroundedJo('제50조의 1 주의 근로시간', new Set(['제50조']))).toBe('제50조의 1 주의 근로시간');
    expect(stripUngroundedJo('제76조의 2 명의 변경', new Set(['제76조의2']))).toBe('제76조의 2 명의 변경');
    // 붙여 쓴 단위('2명의')는 단위로만 읽는다 — 앞 조('제76조')가 준 번호가 아니면 지운다
    expect(strip762('근로기준법 제76조의 2명의 변경')).toBe('근로기준법의 2명의 변경');
    // 단위 같은 낱말이 아니면 다른 읽기를 보지 않는다 — 준 조의 가지 번호라도 준 번호가 아니면 지운다
    expect(strip60('근로기준법 제60조의 2 규정에 따라')).toBe('근로기준법 규정에 따라');
    expect(stripUngroundedJo('제60조의 2 규정', new Set(['제60조']))).toBe('규정');
    expect(strip762('근로기준법 제99조의 2 회의 결과')).toBe('근로기준법 회의 결과');
  });

  it("칸 길이로 자른 자리 — 가지 번호와 '제'로 끝나는 낱말은 남기고, 짝 잃은 서로게이트는 걷는다 (T-209)", () => {
    const cutAt = (tail: string, rest: string) => cleanInline(`${'가'.repeat(699 - tail.length)}${tail}${rest}`, 700);
    expect(cutAt(' 근로기준법 제60조의2', '에 따라 연차를 준다.').endsWith(' 근로기준법 제60조의2…')).toBe(true);
    expect(cutAt(' 근로기준법 제60조의12', '에 따라').endsWith(' 근로기준법 제60조의12…')).toBe(true);
    expect(cutAt(' 해고 문제 2', '건을 검토한다.').endsWith(' 해고 문제…')).toBe(true);
    expect(cutAt(' 경제 3', '단계를 본다.').endsWith(' 경제…')).toBe(true);
    expect(cutAt(' 근로기준법 제', '99조에 따라').endsWith(' 근로기준법…')).toBe(true);
    expect(cutAt(' 최저임금 9,860', '원을 준다.').endsWith(' 최저임금…')).toBe(true);
    const pin = String.fromCodePoint(0x1f4cc);
    const out = cleanInline(`${'가'.repeat(698)}${pin} 끝맺음 문장입니다.`, 700);
    expect(out.endsWith('가…')).toBe(true);
    expect([...out].every((ch) => (ch.codePointAt(0) ?? 0) < 0xd800 || (ch.codePointAt(0) ?? 0) > 0xdfff)).toBe(true);
  });
});
