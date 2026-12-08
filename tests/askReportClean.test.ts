import { describe, it, expect } from 'vitest';
import { checkReport, cleanInline, normalizeVerdict, reportAcceptor, stripLawJoInText, type ReportContext } from '../apps/api/src/ask/ask-report';

/**
 * T-207 칸 정리의 검토 반영 — 판단의 이중 부정, 붙은 두 굵게, 준 법령 조문 밖 조 번호가 남던 칸(SEARCH-4).
 * 기본 모양·근거 규칙은 askReport.test.ts 가 본다.
 */

const ctx: ReportContext = { refs: new Set(['R1']), lawRefs: new Set(['L1']), lawJo: new Set(['제29조']) };
const report = (over: Record<string, unknown> = {}) => ({
  answerable: true,
  lead: '이 규정은 관련 법령과 **부합**합니다.',
  rows: [{ area: '적용 범위', law: '개인정보 보호법 제29조', current: '제2조: 모든 임직원', verdict: '부합', advice: '현행 유지' }],
  listKind: 'summary',
  priorities: [{ title: '적용 범위', detail: '현행 유지' }],
  conclusion: '**현행 유지**가 맞습니다.',
  basis: '적용 범위는 제2조에 있습니다.',
  citations: ['R1'],
  lawCitations: ['L1'],
  ...over,
});

describe('판단의 이중 부정은 짐작하지 않는다 (T-207 검토)', () => {
  it('결함 낱말을 다시 부정한 판단은 형식 미달(null) — "보완 필요"(빨강)로 뒤집지 않는다 (T-207)', () => {
    for (const v of [
      '보완 불필요', '개정 불필요', '보완 불요', '누락 없음', '미흡한 점 없음', '문제 없음', '현행 유지(보완 불요)',
      '보완이 필요하지 않음', '보완하지 않아도 됨', '개정할 필요 없음', '일부 보완 필요, 위반 없음',
    ]) {
      expect(normalizeVerdict(v), v).toBeNull();
    }
  });

  it('위반이 없다는 말만 있으면 "부합", 확인이 끝났다는 말은 "추가 확인 필요"로 읽지 않는다 (T-207)', () => {
    expect(normalizeVerdict('위반 없음')).toBe('부합');
    expect(normalizeVerdict('위반 아님')).toBe('부합');
    expect(normalizeVerdict('위반 사항 없음.')).toBe('부합');
    expect(normalizeVerdict('확인 완료(부합)')).toBe('부합');
    expect(normalizeVerdict('확인 결과 부합')).toBe('부합');
    // 확인이 필요하다는 뜻이면 그대로 '추가 확인 필요'
    for (const v of ['확인 필요', '확인 요망', '확인되지 않음', '미확인', '추가 확인 바람', '충족 여부 불분명']) {
      expect(normalizeVerdict(v), v).toBe('추가 확인 필요');
    }
    // 결함만 말하면 그대로 '보완 필요', 일부면 '부분 부합'
    for (const v of ['보완 필요함', '개정 필요', '위반 소지 있음']) expect(normalizeVerdict(v), v).toBe('보완 필요');
    expect(normalizeVerdict('일부 누락')).toBe('부분 부합');
    expect(normalizeVerdict('해당 사항 없음')).toBe('해당 없음');
  });

  it('검토 표에 이중 부정 판단이 있으면 보고서 전체가 형식 미달 — 다음 모델로 다시 받는다 (T-207)', () => {
    const raw = report({
      rows: [
        { area: '적용 범위', law: '개인정보 보호법', current: '제2조', verdict: '위반 아님', advice: '현행 유지' },
        { area: '보관 기간', law: '개인정보 보호법', current: '제7조', verdict: '보완 불필요', advice: '현행 유지' },
      ],
    });
    expect(checkReport(raw, ctx).problem).toBe('verdict');
    expect(reportAcceptor(ctx)(raw)).toBe(false);
  });
});

describe('굵게 짝 (T-207 검토)', () => {
  it('공백 하나로 붙은 두 굵게는 따로 남고, 안이 빈 짝만 지운다 (T-207)', () => {
    expect(cleanInline('핵심은 **연차휴가** **15일**입니다.', 100)).toBe('핵심은 **연차휴가** **15일**입니다.');
    expect(cleanInline('**가** **나** **다**', 100)).toBe('**가** **나** **다**');
    expect(cleanInline('빈 ** ** 굵게와 **진짜** 굵게', 100)).toBe('빈 굵게와 **진짜** 굵게');
    expect(cleanInline('***세 개*** 별표', 100)).toBe('**세 개** 별표');
    // 짝이 어긋나면 별표를 모두 지운다
    expect(cleanInline('짝이 **안 맞는 **굵게 **셋', 100)).toBe('짝이 안 맞는 굵게 셋');
  });
});

describe('준 법령 조문 밖 조 번호 — 남던 칸 (SEARCH-4, T-207 검토)', () => {
  const none = new Set<string>();

  it('조 번호만 굵게로 감싸도 지운다 — 굵게째, 또는 짝을 지키며 (T-207)', () => {
    expect(stripLawJoInText('근로기준법 **제60조**에 따라 연차를 준다.', none)).toBe('근로기준법에 따라 연차를 준다.');
    expect(stripLawJoInText('**근로기준법 제60조** 기준 부합', none)).toBe('**근로기준법** 기준 부합');
    expect(stripLawJoInText('근로기준법 **제60조 기준**으로 본다', none)).toBe('근로기준법 **기준**으로 본다');
    expect(stripLawJoInText('근로기준법 제60조 제1항 및 시행령', none)).toBe('근로기준법 및 시행령');
    // 준 조문이면 굵게까지 그대로
    expect(stripLawJoInText('개인정보 보호법 **제29조**에 맞다', new Set(['제29조']))).toBe('개인정보 보호법 **제29조**에 맞다');
  });

  it('검토 표의 영역·현재 상태·권고와 AI 가 쓴 근거 요약도 거른다 — 회사 규정의 조는 그대로 (T-207)', () => {
    const out = checkReport(
      report({
        lead: '근로기준법 **제60조**에 따라 **부합**합니다.',
        rows: [
          {
            area: '개인정보 보호법 제77조 관련',
            law: '개인정보 보호법',
            current: '개인정보 보호법 제88조에 맞춰 취업규칙 제5조에서 정한다',
            verdict: '부합',
            advice: '근로기준법 제66조에 맞춰 취업규칙 제5조를 고친다',
          },
        ],
        basis: '개인정보 보호법 제99조와 취업규칙 제5조를 근거로 했습니다.',
      }),
      ctx,
    );
    expect(out.problem).toBeNull();
    const json = JSON.stringify(out.blocks);
    for (const fake of ['제60조', '제77조', '제88조', '제99조', '제66조']) expect(json, fake).not.toContain(fake);
    const basis = (out.blocks.at(-1) as { text: string }).text;
    expect(basis).toContain('개인정보 보호법');
    expect(basis).toContain('취업규칙 제5조');
    const row = (out.blocks[1] as { rows: { current: string; advice: string }[] }).rows[0];
    expect(row.current).toContain('취업규칙 제5조');
    expect(row.advice).toBe('근로기준법에 맞춰 취업규칙 제5조를 고친다');
  });

  it('근거 요약이 비었을 때 서버가 만드는 문장은 거르지 않는다 (T-207)', () => {
    const out = checkReport(report({ basis: '' }), { ...ctx, basisFrom: () => '근거: 사내 보안법 제3조' });
    expect((out.blocks.at(-1) as { text: string }).text).toBe('근거: 사내 보안법 제3조');
  });
});

describe('판단 칸의 다른 변형 — 뜻을 뒤집지 않는다 (T-207 마지막 검토)', () => {
  it("'미부합'·'비적합' 같은 부정형은 초록 '부합'이 아니라 '보완 필요' (T-207)", () => {
    for (const v of ['미부합', '기준 미부합', '미적합', '비적합', '미일치', '미적정', '비부합', '미반영', '변경 필요', '수정이 필요', '조치 필요']) {
      expect(normalizeVerdict(v), v).toBe('보완 필요');
    }
  });

  it('결함 낱말을 곧바로 다시 부정한 꼴은 결함 낱말의 종류와 상관없이 형식 미달(null) (T-207)', () => {
    for (const v of [
      '조치 불필요', '현행 유지(수정 불필요)', '부적합 사항 없음', '불일치 사항 없음', '미준수 사항 없음',
      '부합하지 않는 사항 없음', '추가 확인 불필요', '확인 필요 없음', '불필요', '필요 없음',
    ]) {
      expect(normalizeVerdict(v), v).toBeNull();
    }
  });

  it("괄호·줄표 뒤의 설명은 이중 부정이 아니다 — '보완 필요(규정에 없음)'은 '보완 필요' (T-207)", () => {
    for (const v of ['보완 필요(규정에 없음)', '누락 — 관련 조항 없음', '보완 필요 - 규정 없음', '미흡, 보관 기간 조항 없음']) {
      expect(normalizeVerdict(v), v).toBe('보완 필요');
    }
  });

  it("'해당 없음'은 다른 판단 낱말이 함께 있으면 짐작하지 않는다 (T-207)", () => {
    expect(normalizeVerdict('보완 필요(현행 규정에 해당 없음)')).toBeNull();
    expect(normalizeVerdict('해당 없음(부합)')).toBeNull();
    for (const v of ['해당 없음(적용 대상 아님)', '해당하지 않음', '무관']) expect(normalizeVerdict(v), v).toBe('해당 없음');
  });
});

describe('법령 이름 뒤 조 번호의 다른 꼴 — 낫표·괄호·이어 쓴 번호, 회사 문서 이름 (SEARCH-4, T-207 마지막 검토)', () => {
  const none = new Set<string>();

  it('「」·『』·괄호로 감싼 조 번호와 이어 쓴 조 번호도 준 것만 남긴다 (T-207)', () => {
    expect(stripLawJoInText('「근로기준법」 제60조에 따라 **대체로 부합**합니다.', none)).toBe('「근로기준법」에 따라 **대체로 부합**합니다.');
    expect(stripLawJoInText('『상법』 제398조를 본다', none)).toBe('『상법』을 본다');
    expect(stripLawJoInText('근로기준법(제60조)에 따라', none)).toBe('근로기준법에 따라');
    expect(stripLawJoInText('(근로기준법 제60조)', none)).toBe('(근로기준법)');
    expect(stripLawJoInText('근로기준법 제60조 및 제61조에 따라', none)).toBe('근로기준법에 따라');
    expect(stripLawJoInText('근로기준법 제60조, 제61조', new Set(['제61조']))).toBe('근로기준법 제61조');
    expect(stripLawJoInText('「개인정보 보호법」 제29조에 맞다', new Set(['제29조']))).toBe('「개인정보 보호법」 제29조에 맞다');
  });

  it("'…방법'·'…규정시행규칙'과 준 회사 규정 이름의 조 번호는 그대로 둔다 (T-207)", () => {
    expect(stripLawJoInText('평가방법 제4조에 따른다', none)).toBe('평가방법 제4조에 따른다');
    expect(stripLawJoInText('여비규정시행규칙 제5조를 고친다', none)).toBe('여비규정시행규칙 제5조를 고친다');
    expect(stripLawJoInText('사내 보안법 제3조에 따른다', none, new Set(['사내 보안법']))).toBe('사내 보안법 제3조에 따른다');
    // 회사 규정 이름이 아니면 법령으로 본다
    expect(stripLawJoInText('사내 보안법 제3조에 따른다', none, new Set(['취업규칙']))).toBe('사내 보안법에 따른다');
  });

  it('직답·표·종합 의견이 준 회사 규정 이름을 법령으로 보지 않는다 — checkReport 가 이름을 넘긴다 (T-207)', () => {
    const raw = report({ lead: '사내 보안법 제3조에 따라 **부합**합니다.', conclusion: '「근로기준법」 제60조 및 제61조를 따른다.' });
    const out = checkReport(raw, { ...ctx, companyNames: new Set(['사내 보안법']) });
    expect((out.blocks[0] as { text: string }).text).toBe('사내 보안법 제3조에 따라 **부합**합니다.');
    expect((out.blocks[3] as { text: string }).text).toBe('「근로기준법」을 따른다.');
  });
});
