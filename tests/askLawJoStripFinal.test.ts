import { describe, expect, it } from 'vitest';
import { lawNamesOf } from '../apps/api/src/ask/ask-answer';
import { lawNameKey } from '../apps/api/src/ask/ask-law-name';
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

  it('띄어 쓴 괄호는 법령 조 번호·참고가 들었으면 지운 번호의 제목이 아니다 (T-209)', () => {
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

describe('S11 최종 검토 2차 — 괄호 안 법령 이름의 여러 꼴·덧붙인 말·자른 끝 (SEARCH-4, T-209)', () => {
  const two = lawsOf([['근로기준법', '제60조'], ['근로자퇴직급여 보장법', '제8조']]);
  const keep8 = (t: string) => stripLawJoInText(t, new Set(['제60조', '제8조']), none, two);

  it("괄호 안 법령 이름을 낫표·굵게로 감싸거나 '상'·'의'를 붙여도 덧붙인 말이다 — 준 다른 법령 조문을 함께 지우지 않는다 (T-209)", () => {
    for (const p of ['(「근로자퇴직급여 보장법」 제8조)', '(**근로자퇴직급여 보장법** 제8조)', '(근로자퇴직급여 보장법상 제8조)', '(근로자퇴직급여 보장법의 제8조)']) {
      expect(keep8(`근로기준법 제60조 및 제99조${p}`), p).toBe(`근로기준법 제60조${p}`);
    }
    expect(keep8('근로기준법 제60조 및 제99조 (「근로자퇴직급여 보장법」 제8조)')).toBe('근로기준법 제60조 (「근로자퇴직급여 보장법」 제8조)');
    const pa = lawsOf([['근로기준법', '제60조'], ['파견근로자 보호 등에 관한 법률', '제6조']]);
    const t = '근로기준법 제60조 및 제99조(파견근로자 보호 등에 관한 법률 제6조)';
    expect(stripLawJoInText(t, new Set(['제60조', '제6조']), none, pa)).toBe('근로기준법 제60조(파견근로자 보호 등에 관한 법률 제6조)');
    const ru = lawsOf([['근로기준법', '제60조'], ['근로기준법 시행규칙', '제3조']]);
    const r = '근로기준법 제60조 및 제99조(같은 법 시행규칙 제3조)';
    expect(stripLawJoInText(r, new Set(['제60조', '제3조']), none, ru)).toBe('근로기준법 제60조(같은 법 시행규칙 제3조)');
    expect(strip60('근로기준법 제60조 및 제99조(퇴직급여 규정 참조)')).toBe('근로기준법 제60조(퇴직급여 규정 참조)');
  });

  it('괄호 첫 번호가 지운 번호와 같으면 그 번호의 것이다 — 그 앞 이름이 바깥과 다른 준 법령일 때만 남긴다 (T-209)', () => {
    expect(keep8('근로기준법 제60조 및 제8조(근로자퇴직급여 보장법 제8조 참고)')).toBe('근로기준법 제60조(근로자퇴직급여 보장법 제8조 참고)');
    expect(keep8('근로기준법 제60조 및 제8조(제8조 단서 참고)')).toBe('근로기준법 제60조');
    expect(keep8('근로기준법 제60조 및 제8조(「근로자퇴직급여 보장법」 제8조)')).toBe('근로기준법 제60조(「근로자퇴직급여 보장법」 제8조)');
    for (const p of ['(근로자퇴직급여 보장법상 제8조)', '(근퇴법 제8조 참고)']) expect(keep8(`근로기준법 제60조 및 제8조${p}`), p).toBe(`근로기준법 제60조${p}`);
    // '난민법'은 준 '민법'이 아니다 — 이름 낱말보다 짧은 준 이름으로 맞추지 않는다
    const civil = lawsOf([['근로기준법', '제60조'], ['민법', '제2조']]);
    const j2 = new Set(['제60조', '제2조']);
    expect(stripLawJoInText('근로기준법 제60조 및 제2조(민법 제2조 참고)', j2, none, civil)).toBe('근로기준법 제60조(민법 제2조 참고)');
    expect(stripLawJoInText('근로기준법 제60조 및 제2조(난민법 제2조 참고)', j2, none, civil)).toBe('근로기준법 제60조');
    // 같은 법·이름 모르는 법·준 법령이 아닌 이름 뒤의 첫 번호는 지운 번호를 다시 적은 것이다(HEAD 와 같다, 최종 검토 2차 마지막 검토)
    const again = ['(같은 법 제99조 단서 참고)', '(동법 제99조 단서 참고)', '(근로기준법 제99조 단서 참고)', '(법 제99조 단서 참고)', '(영 제99조)'];
    again.push('(현행근로기준법 제99조 단서 참고)', '(관련법 제99조 단서 참고)', '(현행법상 제99조 단서 참고)', '(인사규정 제99조 참고)', '(취업규칙 변경 시 제99조 참고)');
    for (const p of again) expect(strip60(`근로기준법 제60조 및 제99조${p}`), p).toBe('근로기준법 제60조');
    expect(strip60('근로기준법 제60조 및 제99조(단, 제99조는 5인 이상 사업장에만 적용)에 따라')).toBe('근로기준법 제60조에 따라');
    const l93 = lawsOf([['근로기준법', '제93조']]);
    expect(stripLawJoInText('근로기준법 제93조 및 제94조(단, 취업규칙 불이익 변경 시 제94조 단서 적용)', new Set(['제93조']), none, l93)).toBe('근로기준법 제93조');
    // 첫 번호 앞 이름이 바깥과 다른 준 법령이면 그 법령의 번호다 — 띄어 쓴 '…에 관한 법률'도
    const pa = lawsOf([['근로기준법', '제60조'], ['파견근로자 보호 등에 관한 법률', '제8조']]);
    expect(stripLawJoInText('근로기준법 제60조 및 제8조(파견근로자 보호 등에 관한 법률 제8조)', new Set(['제60조', '제8조']), none, pa)).toBe(
      '근로기준법 제60조(파견근로자 보호 등에 관한 법률 제8조)',
    );
    // 첫 번호가 지운 번호가 아니면 지운 번호의 것이 아니다 — 이음이 무엇이든, 회사 문서·이름 없는 목록도(HEAD 와 같다)
    const t48 = lawsOf([['근로기준법', '제60조'], ['근로자퇴직급여 보장법', '제4조'], ['근로자퇴직급여 보장법', '제8조']]);
    const j48 = new Set(['제60조', '제4조', '제8조']);
    for (const p of ['제4조 및 제8조', '제4조부터 제8조까지 참고', '제4조～제8조', '제4조/제8조', '제4조 1항, 제8조', '제4조 제1항 및 제2항, 제8조', '제4조 및 같은 법 제8조']) {
      const t = `근로기준법 제60조 및 제8조(근로자퇴직급여 보장법 ${p})`;
      expect(stripLawJoInText(t, j48, none, t48), p).toBe(`근로기준법 제60조(근로자퇴직급여 보장법 ${p})`);
    }
    const d99 = lawsOf([['근로기준법', '제60조'], ['근로기준법 시행령', '제30조'], ['근로기준법 시행령', '제99조']]);
    const dt = '근로기준법 제60조 및 제99조(같은 법 시행령 제30조 및 제99조 참고)';
    expect(stripLawJoInText(dt, new Set(['제60조', '제30조', '제99조']), none, d99)).toBe('근로기준법 제60조(같은 법 시행령 제30조 및 제99조 참고)');
    for (const p of ['(제98조 및 제99조 참고)', '(인사규정 제5조 및 제99조 참고)']) {
      expect(strip60(`근로기준법 제60조 및 제99조${p}`), p).toBe(`근로기준법 제60조${p}`);
    }
    // 바깥과 같은 법 — 서로의 줄임말, 띄어 쓰거나 붙여 쓴 같은 이름, 약칭, 시행령 바깥의 '영', 이름 모르는 바깥('같은 법')
    expect(strip60('근기법 제60조 및 제99조(근로기준법 제99조 단서 참고)')).toBe('근기법 제60조');
    expect(strip60('근로기준법 제60조 및 제99조(근기법 제99조 단서 참고)')).toBe('근로기준법 제60조');
    const pa6 = lawsOf([['근로기준법', '제60조'], ['파견근로자 보호 등에 관한 법률', '제6조']]);
    const j6 = new Set(['제6조']);
    expect(stripLawJoInText('파견근로자 보호 등에 관한 법률 제6조 및 제8조(파견법 제8조 단서 참고)', j6, none, pa6)).toBe('파견근로자 보호 등에 관한 법률 제6조');
    expect(stripLawJoInText('파견법 제6조 및 제99조(파견근로자 보호 등에 관한 법률 제99조 단서 참고)', j6, none, pa6)).toBe('파견법 제6조');
    const r4 = lawsOf([['근로자퇴직급여 보장법', '제4조']]);
    const j4 = new Set(['제4조']);
    expect(stripLawJoInText('근로자퇴직급여 보장법 제4조 및 제99조(퇴직급여법 제99조 단서 참고)', j4, none, r4)).toBe('근로자퇴직급여 보장법 제4조');
    expect(stripLawJoInText('근로자퇴직급여보장법 제4조 및 제99조(근로자퇴직급여 보장법 제99조 단서 참고)', j4, none, r4)).toBe('근로자퇴직급여보장법 제4조');
    const dec = lawsOf([['근로기준법', '제60조'], ['근로기준법 시행령', '제30조']]);
    expect(stripLawJoInText('근로기준법 시행령 제30조 및 제99조(영 제99조 단서 참고)', new Set(['제60조', '제30조']), none, dec)).toBe('근로기준법 시행령 제30조');
    const l61 = lawsOf([['근로기준법', '제60조'], ['근로기준법', '제61조']]);
    const t61 = '근로기준법 제60조와 같은 법 제61조 및 제99조(근로기준법 제99조 단서 참고)';
    expect(stripLawJoInText(t61, new Set(['제60조', '제61조']), none, l61)).toBe('근로기준법 제60조와 같은 법 제61조');
    // 운영은 법제처 약칭을 함께 준다 — 이름과 약칭은 한 법령이다, 어느 쪽으로 쓰든(3차 재검토)
    const short = new Map([['근로자퇴직급여 보장법', '퇴직급여법']]);
    const rs = (xs: [string, string][], m = short) => lawNamesOf(xs.map(([lawName, label]) => ({ lawName, label })), m);
    const s4 = rs([['근로자퇴직급여 보장법', '제4조']]);
    expect(stripLawJoInText('근로자퇴직급여 보장법 제4조 및 제99조(퇴직급여법 제99조 단서 참고)', j4, none, s4)).toBe('근로자퇴직급여 보장법 제4조');
    expect(stripLawJoInText('퇴직급여법 제4조 및 제99조(근로자퇴직급여 보장법 제99조 단서 참고)', j4, none, s4)).toBe('퇴직급여법 제4조');
    const s8 = rs([['근로기준법', '제60조'], ['근로자퇴직급여 보장법', '제8조']]);
    const t8 = '근로기준법 제60조 및 제8조(퇴직급여법 제8조 참고)';
    expect(stripLawJoInText(t8, new Set(['제60조', '제8조']), none, s8)).toBe('근로기준법 제60조(퇴직급여법 제8조 참고)');
    // 두 키가 이미 다른 묶음이면 합친다 — 앞 묶음을 덮어 준 번호를 잃지 않게(4차 재검토)
    const pension = new Map<string, string>([...short, ['퇴직연금법', '퇴직급여법']]);
    const mixed = rs([['퇴직연금법', '제2조'], ['근로자퇴직급여보장법', '제3조'], ['근로자퇴직급여 보장법', '제1조']], pension);
    const shortSet = mixed.get(lawNameKey('퇴직급여법'));
    expect([...(shortSet ?? [])].sort()).toEqual(['제1조', '제2조', '제3조']);
    expect(mixed.get(lawNameKey('근로자퇴직급여 보장법'))).toBe(shortSet);
    expect(mixed.get(lawNameKey('퇴직연금법'))).toBe(shortSet);
    // 준 법령 목록 없이 부르면 첫 번호만 본다
    expect(stripLawJoInText('근로기준법 제60조 및 제8조(근로자퇴직급여 보장법 제8조 참고)', new Set(['제60조']))).toBe('근로기준법 제60조');
  });

  it("단서·날짜·줄임말 정의 괄호는 남긴 번호에도 걸리니 남기고, 쉼표·'이하'가 든 조 제목은 그대로 걷는다 (T-209)", () => {
    for (const p of [' (단, 5인 미만 사업장은 제외)', '(다만 5인 미만 사업장은 제외)', ' (2025. 1. 1. 시행)', '(2025년 1월 1일 시행)', '(이하 "법"이라 한다)', '(이하 같다)', '(이하 법이라 한다)']) {
      expect(strip60(`근로기준법 제60조 및 제99조${p}에 따라`), p).toBe(`근로기준법 제60조${p}에 따라`);
    }
    for (const p of ['(보고, 출석의 의무)', '(단체협약의 작성)', '(30인 이하 사업장의 특례)', ' (벌칙)']) {
      expect(strip60(`근로기준법 제60조 및 제99조${p}에 따라`), p).toBe('근로기준법 제60조에 따라');
    }
  });

  it("자른 끝 — '문제'의 '제'는 남기고, 붙여 쓴 '제60조제1'·'제 ' 뒤에서 잘린 '제'는 걷고, '…' 앞 띄어 쓴 가지 번호는 두 읽기를 다 본다 (T-209)", () => {
    const cutAt = (tail: string, rest: string) => cleanInline(`${'가'.repeat(699 - tail.length)}${tail}${rest}`, 700);
    expect(cutAt(' 해고 문제', '를 본다.').endsWith(' 해고 문제…')).toBe(true);
    expect(cutAt(' 근로기준법 제60조제1', '항을 본다.').endsWith(' 근로기준법 제60조…')).toBe(true);
    expect(cutAt(' 근로기준법 제60조제', '1항을 본다.').endsWith(' 근로기준법 제60조…')).toBe(true);
    expect(cutAt(' 근로기준법 제 ', '99조에 따라').endsWith(' 근로기준법…')).toBe(true);
    expect(cutAt(' 근로기준법 제 99 ', '조에 따라').endsWith(' 근로기준법…')).toBe(true);
    // 숫자+조·항·호 뒤의 '제'만 걷는다 — '보호제'·'조제'는 낱말이고, 공백 앞에서 잘린 온전한 숫자('주 52 ')는 남긴다
    expect(cutAt(' 근로자 보호제', '도를 본다.').endsWith(' 근로자 보호제…')).toBe(true);
    expect(cutAt(' 약 조제', '한 것').endsWith(' 약 조제…')).toBe(true);
    expect(cutAt(' 주 52 ', '시간 근무').endsWith(' 주 52…')).toBe(true);
    const law = (jo: string) => stripLawJoInText('근로기준법 제60조의 2…', new Set([jo]), none, lawsOf([['근로기준법', jo]]));
    expect(law('제60조의2')).toBe('근로기준법 제60조의 2…');
    expect(law('제60조')).toBe('근로기준법 제60조의 2…');
    expect(law('제61조')).toBe('근로기준법…');
    expect(stripUngroundedJo('제60조의 2…', new Set(['제60조의2']))).toBe('제60조의 2…');
    // '주로'는 단위가 아니다 — 준 번호가 아니면 가지 번호째 걷는다
    expect(stripLawJoInText('근로기준법 제50조의 1 주로 쓴다', new Set(['제51조']), none, lawsOf([['근로기준법', '제51조']]))).toBe('근로기준법 주로 쓴다');
  });

  it('짝 잃은 서로게이트는 자른 자리 밖에서도 걷고, 짝이 맞는 글자는 남긴다 (T-209)', () => {
    expect(cleanInline(`앞${String.fromCharCode(0xd83d)}뒤 글`, 20)).toBe('앞뒤 글');
    expect(cleanInline(`앞${String.fromCharCode(0xde00)}뒤`, 20)).toBe('앞뒤');
    expect(cleanInline(`앞${String.fromCodePoint(0x1f600)}뒤`, 20)).toBe(`앞${String.fromCodePoint(0x1f600)}뒤`);
  });
});
