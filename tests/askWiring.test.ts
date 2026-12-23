import { describe, expect, it, vi } from 'vitest';
import { answerStep } from '../apps/api/src/ask/ask-answer';
import { AskService } from '../apps/api/src/ask/ask.service';
import type { AskConsentService } from '../apps/api/src/ask/ask-consent.service';
import type { AiUsage, AskProvider } from '../apps/api/src/ask/ask-provider';
import type { PrismaService } from '../apps/api/src/common/prisma/prisma.service';

// 확정 연결의 오늘 시행 중 문구 — 근로기준법 제60조 하나(DB 읽기는 통합 시험이 본다)
vi.mock('../apps/api/src/laws/law-in-force.query', () => ({
  readLawInForce: () =>
    Promise.resolve({
      articles: [
        { id: 'la60', nodeKey: '60//', articleNo: 60, clauseNo: null, itemNo: null, label: '제60조', title: '연차 유급휴가', content: '사용자는 연차 유급휴가를 주어야 한다.', sortOrder: 0, effectiveNotes: null, scheduled: null },
      ],
    }),
}));

/**
 * 규칙 함수를 실제 경로가 부르는지 — 답 단계가 고른 조문의 회사 규정 이름을 칸 정리에 넘기는지(SEARCH-4, T-207),
 * 기록 마무리가 넘어간 시도를 기록 id 와 함께 로그에 남기는지(실측 T-207 ⑤ 가 이 줄을 센다).
 */

const row = {
  articleId: 'a1', policyId: 'p1', policyTitle: '사내 보안법', policyCode: 'IS-09', number: 3,
  branchNumber: null, clauseNumber: null, itemNumber: null, title: '접근 통제', content: '권한이 있는 사람만 들어간다.',
};
const usage: AiUsage = { model: 'google/m2', inputTokens: 10, outputTokens: 5, cacheReadTokens: 0 };

describe('답 단계와 기록 마무리의 연결 (T-207)', () => {
  it('답 단계는 고른 조문의 회사 규정 이름을 넘겨, 법으로 끝나는 회사 규정의 조 번호가 지워지지 않는다 (T-207)', async () => {
    // 확정한 법령 연결이 없다 — 준 법령 조문이 없으니 진짜 법령 이름 뒤의 조 번호는 지워져야 한다
    const prisma = { lawLink: { findMany: () => Promise.resolve([]) } } as unknown as PrismaService;
    const raw = {
      answerable: true,
      lead: '사내 보안법 제3조에 따라 **부합**합니다. 근로기준법 제60조와는 상관없습니다.',
      rows: [{ area: '접근 통제', law: '—', current: '제3조', verdict: '부합', advice: '현행 유지' }],
      listKind: 'summary',
      priorities: [{ title: '접근 통제', detail: '현행 유지' }],
      conclusion: '현행 유지',
      basis: '제3조',
      citations: ['R1'],
      lawCitations: [],
    };
    const provider = { answer: vi.fn(() => Promise.resolve({ raw, usage })) } as unknown as AskProvider;
    const step = await answerStep(prisma, provider, 't1', '접근 통제가 맞나요?', { text: 'R1 사내 보안법 제3조', refs: [{ ref: 'R1', row }], used: [] });
    expect(step.checked.blocks[0]).toEqual({ type: 'paragraph', text: '사내 보안법 제3조에 따라 **부합**합니다. 근로기준법과는 상관없습니다.' });
    expect(step.citations.map((c) => [c.ref, c.policyCode])).toEqual([['R1', 'IS-09']]);
  });

  it('답 단계는 준 법령의 이름까지 넘겨, 다른 법의 같은 조 번호는 지운다 — 준 법령의 조 번호는 남는다 (T-209)', async () => {
    const link = { articleId: 'a1', lawArticle: { id: 'la60', nodeKey: '60//', lawId: 'law-lsa', law: { lawName: '근로기준법' } } };
    const prisma = { lawLink: { findMany: () => Promise.resolve([link]) } } as unknown as PrismaService;
    const raw = {
      answerable: true,
      lead: '근로기준법 제60조에 따라 **부합**합니다. 산업안전보건법 제60조는 따로 봅니다.',
      rows: [{ area: '연차', law: '근로기준법 제60조', current: '제3조', verdict: '부합', advice: '현행 유지' }],
      listKind: 'summary',
      priorities: [{ title: '연차', detail: '현행 유지' }],
      conclusion: '현행 유지',
      basis: '제3조',
      citations: ['R1'],
      lawCitations: ['L1'],
    };
    const provider = { answer: vi.fn(() => Promise.resolve({ raw, usage })) } as unknown as AskProvider;
    const step = await answerStep(prisma, provider, 't1', '연차는 맞나요?', { text: 'R1 사내 보안법 제3조', refs: [{ ref: 'R1', row }], used: [] });
    expect(step.checked.blocks[0]).toEqual({ type: 'paragraph', text: '근로기준법 제60조에 따라 **부합**합니다. 산업안전보건법은 따로 봅니다.' });
    expect(step.checked.blocks[1]).toMatchObject({ type: 'review', rows: [{ law: '근로기준법 제60조' }] });
  });

  it('답 단계는 준 법령의 약칭도 그 법령의 이름으로 넘겨, 약칭 뒤의 준 조 번호를 지우지 않는다 (T-209 검토)', async () => {
    const law = { lawName: '정보통신망 이용촉진 및 정보보호 등에 관한 법률', shortTitle: '정보통신망법' };
    const link = { articleId: 'a1', lawArticle: { id: 'la60', nodeKey: '60//', lawId: 'law-net', law } };
    const prisma = { lawLink: { findMany: () => Promise.resolve([link]) } } as unknown as PrismaService;
    const raw = {
      answerable: true,
      lead: '정보통신망법 제60조에 따라 **부합**합니다. 산업안전보건법 제60조는 따로 봅니다.',
      rows: [{ area: '보호조치', law: '정보통신망법 제60조', current: '제3조', verdict: '부합', advice: '현행 유지' }],
      listKind: 'summary',
      priorities: [{ title: '보호조치', detail: '현행 유지' }],
      conclusion: '현행 유지',
      basis: '제3조',
      citations: ['R1'],
      lawCitations: ['L1'],
    };
    const provider = { answer: vi.fn(() => Promise.resolve({ raw, usage })) } as unknown as AskProvider;
    const step = await answerStep(prisma, provider, 't1', '보호조치는 맞나요?', { text: 'R1 사내 보안법 제3조', refs: [{ ref: 'R1', row }], used: [] });
    expect(step.checked.blocks[0]).toEqual({ type: 'paragraph', text: '정보통신망법 제60조에 따라 **부합**합니다. 산업안전보건법은 따로 봅니다.' });
    expect(step.checked.blocks[1]).toMatchObject({ type: 'review', rows: [{ law: '정보통신망법 제60조' }] });
  });

  it('기록을 마무리할 때 넘어간 시도를 기록 id 와 함께 로그에 남기고, 토큰은 모든 시도를 더한다 (T-207)', async () => {
    const update = vi.fn(() => Promise.resolve());
    const svc = new AskService({ aiQaLog: { update } } as unknown as PrismaService, {} as AskConsentService);
    const lines: string[] = [];
    Object.assign(svc, { log: { log: (m: string) => lines.push(m), warn: () => undefined } });
    const finish = (svc as unknown as { finish: (id: string, data: { aiCalled: boolean; usages: AiUsage[] }) => Promise<void> }).finish.bind(svc);
    await finish('rec-1', { aiCalled: true, usages: [{ ...usage, model: 'google/m1', tried: ['select m0 한도'] }, { ...usage, tried: ['answer m1 형식 미달'] }] });
    expect(lines).toEqual(['질문 기록 rec-1 — 넘어간 시도: select m0 한도, answer m1 형식 미달']);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'rec-1' }, data: expect.objectContaining({ model: 'google/m2', inputTokens: 20, outputTokens: 10 }) }));
    // 넘어간 시도가 없어도 '없음'으로 한 줄 — 줄이 없는 기록은 받은 로그가 그 시각을 덮지 못한 것으로 가린다
    await finish('rec-2', { aiCalled: true, usages: [usage] });
    expect(lines).toEqual(['질문 기록 rec-1 — 넘어간 시도: select m0 한도, answer m1 형식 미달', '질문 기록 rec-2 — 넘어간 시도: 없음']);
  });

  it("실패한 시도의 빈 모델('')은 답한 모델로 적지 않는다 — 답한 마지막 모델, 없으면 null (T-207)", async () => {
    const update = vi.fn(() => Promise.resolve());
    const svc = new AskService({ aiQaLog: { update } } as unknown as PrismaService, {} as AskConsentService);
    Object.assign(svc, { log: { log: () => undefined, warn: () => undefined } });
    const finish = (svc as unknown as { finish: (id: string, data: { aiCalled: boolean; usages: AiUsage[] }) => Promise<void> }).finish.bind(svc);
    const modelOf = (id: string) =>
      (update.mock.calls as unknown as [{ where: { id: string }; data: { model: string | null } }][]).find(([a]) => a.where.id === id)?.[0].data.model;
    // 고르기는 답했고 답하기 다섯 모델이 한도에 걸렸다 — 빈 칸이 아니라 고르기를 답한 모델
    await finish('rec-3', { aiCalled: true, usages: [{ ...usage, model: 'google/m1' }, { ...usage, model: '', tried: ['answer m1 한도'] }] });
    // 아무 단계도 답하지 못했다(502·503) — 답한 모델이 없다
    await finish('rec-4', { aiCalled: true, usages: [{ ...usage, model: '', tried: ['select m0 한도'] }] });
    expect(modelOf('rec-3')).toBe('google/m1');
    expect(modelOf('rec-4')).toBeNull();
  });
});
