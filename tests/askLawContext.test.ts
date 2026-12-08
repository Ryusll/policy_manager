import { describe, it, expect } from 'vitest';
import { buildLawContext, lawContextFor, type LinkedLawArticle } from '../apps/api/src/ask/ask-law-context';
import type { InForceArticle } from '../apps/api/src/laws/law-in-force';

/**
 * T-209 규정 질문의 법령 근거 — 확정 연결의 오늘 시행 중 문구를 L 번호와 함께 준다(SRS SEARCH-4).
 * DB 조회(확정 연결만·회사 경계)는 통합 시험이 본다. 여기서는 글 만들기 규칙만.
 */

const art = (nodeKey: string, label: string, content: string | null, over: Partial<InForceArticle> = {}): InForceArticle => ({
  id: `id-${nodeKey}`,
  nodeKey,
  articleNo: Number(nodeKey.split('/')[0]),
  clauseNo: null,
  itemNo: null,
  label,
  title: null,
  content,
  sortOrder: 0,
  effectiveNotes: null,
  scheduled: null,
  ...over,
});

const privacy: InForceArticle[] = [
  art('29//', '제29조', '', { title: '안전조치의무' }),
  art('29/1/', '제29조제1항', '① 개인정보처리자는 안전성 확보에 필요한 조치를 하여야 한다.'),
  art('29/2/', '제29조제2항', '② 조치의 세부 기준은 대통령령으로 정한다.', {
    scheduled: { eventId: 'e', changeType: 'modified', content: '…', effectiveDate: '2027-03-01', versionId: null, laterCount: 0, orderMismatch: false },
  }),
  art('30//', '제30조', '개인정보 처리방침을 정하여야 한다.', { title: '개인정보 처리방침' }),
  art('34//', '제34조의2', null, { title: '신설 예정' }),
];
const inForce = new Map([['law-p', privacy]]);
const link = (nodeKey: string, lawId = 'law-p', lawName = '개인정보 보호법'): LinkedLawArticle => ({
  lawId,
  lawName,
  lawArticleId: `x-${nodeKey}`,
  nodeKey,
});

describe('법령 근거 글 (T-209)', () => {
  it('조 머리에 걸린 연결은 본문이 비어도 아래 항까지 붙여 준다 — L 번호와 시행 예정 개정 날짜 (T-209)', () => {
    const out = buildLawContext([link('29//')], inForce);
    expect(out.refs).toHaveLength(1);
    expect(out.refs[0]).toMatchObject({ ref: 'L1', lawId: 'law-p', lawName: '개인정보 보호법', label: '제29조', title: '안전조치의무', scheduledOn: '2027-03-01' });
    expect(out.refs[0].content).toContain('안전성 확보');
    expect(out.refs[0].content).toContain('대통령령');
    expect(out.text).toBe(
      '<법령 이름="개인정보 보호법">\n[L1] 제29조(안전조치의무) ① 개인정보처리자는 안전성 확보에 필요한 조치를 하여야 한다. ② 조치의 세부 기준은 대통령령으로 정한다. (2027-03-01 시행 예정 개정이 있다)\n</법령>',
    );
  });

  it('오늘 시행 중 문구가 없는 조항(시행일에 신설)과 현행 목록에 없는 조항은 뺀다 (T-209)', () => {
    const out = buildLawContext([link('34//'), link('99//'), link('30//')], inForce);
    expect(out.refs.map((r) => r.label)).toEqual(['제30조']);
    expect(out.refs[0].ref).toBe('L1');
  });

  it('같은 조항이 여러 조문에 걸려 있어도 한 번만 준다 (T-209)', () => {
    expect(buildLawContext([link('30//'), link('30//')], inForce).refs).toHaveLength(1);
  });

  it('조문 하나·전체 길이 상한 — 넘치면 뒤쪽을 빼고 첫 조문은 늘 넣는다 (T-209)', () => {
    const long = new Map([['law-p', [art('1//', '제1조', '가'.repeat(5000)), art('2//', '제2조', '나'.repeat(100))]]]);
    const out = buildLawContext([link('1//'), link('2//')], long, 300, 200);
    expect(out.refs).toHaveLength(1);
    expect(out.refs[0].content.length).toBeLessThanOrEqual(200);
    expect(out.refs[0].content.endsWith('…')).toBe(true);
  });

  it('법령별로 묶되 참조 번호는 고른 순서 그대로 (T-209)', () => {
    const labor = [art('60//', '제60조', '연차 유급휴가를 주어야 한다.', { title: '연차 유급휴가' })];
    const both = new Map([...inForce, ['law-l', labor]]);
    const out = buildLawContext([link('30//'), link('60//', 'law-l', '근로기준법')], both);
    expect(out.refs.map((r) => `${r.ref}:${r.lawName}`)).toEqual(['L1:개인정보 보호법', 'L2:근로기준법']);
    expect(out.text).toContain('<법령 이름="근로기준법">\n[L2] 제60조(연차 유급휴가)');
  });

  it('연결이 없으면 빈 글 (T-209)', () => {
    expect(buildLawContext([], inForce)).toEqual({ text: '', refs: [] });
  });
});

describe('연결한 조항의 문구는 한 번만 — 아래 항·호를 붙여도 (T-209 검토)', () => {
  const law = [
    art('30//', '제30조', '개인정보 처리방침을 정하여야 한다.', { title: '개인정보 처리방침' }),
    art('31//', '제31조', '보호책임자를 지정한다.', { title: '보호책임자' }),
    art('31/1/', '제31조제1항', '① 보호책임자는 다음 업무를 한다.'),
    art('31/1/1', '제31조제1항제1호', '1. 보호 계획 수립'),
    art('31//1', '제31조제1호', '1. 조 바로 아래 호'),
    art('32/1/', '제32조제1항', `① ${'가'.repeat(760)}.`),
    art('32/1/1', '제32조제1항제1호', '1. 내부 관리계획'),
  ];
  const map = new Map([['law-p', law]]);

  it('항이 없는 조(머리 본문만)는 그 문구 하나 (T-209)', () => {
    expect(buildLawContext([link('30//')], map).refs[0].content).toBe('개인정보 처리방침을 정하여야 한다.');
  });

  it('머리 본문이 있는 조는 머리 → 아래 항·호를 차례로, 자기 문구를 되풀이하지 않는다 (T-209)', () => {
    expect(buildLawContext([link('31//')], map).refs[0].content).toBe(
      '보호책임자를 지정한다. ① 보호책임자는 다음 업무를 한다. 1. 보호 계획 수립 1. 조 바로 아래 호',
    );
  });

  it('항에 건 연결은 그 항과 아래 호 — 항 문구 한 번 (T-209)', () => {
    expect(buildLawContext([link('31/1/')], map).refs[0].content).toBe('① 보호책임자는 다음 업무를 한다. 1. 보호 계획 수립');
  });

  it('긴 항이라도 상한 안이면 아래 호가 잘리지 않는다 (T-209)', () => {
    const c = buildLawContext([link('32/1/')], map).refs[0].content;
    expect(c.endsWith('1. 내부 관리계획')).toBe(true);
    expect(c.match(/가{760}/g)).toHaveLength(1);
  });

  it('첫 조문은 전체 상한보다 길어도 넣는다 (T-209)', () => {
    const one = new Map([['law-p', [art('1//', '제1조', '가'.repeat(150))]]]);
    expect(buildLawContext([link('1//')], one, 100, 200).refs.map((r) => r.label)).toEqual(['제1조']);
  });

  it('넘친 뒤로는 뒤쪽을 모두 뺀다 — 뒤에 들어갈 만한 짧은 조문이 있어도 (T-209)', () => {
    const three = new Map([['law-p', [art('1//', '제1조', '가'.repeat(10)), art('2//', '제2조', '나'.repeat(150)), art('3//', '제3조', '다'.repeat(10))]]]);
    const out = buildLawContext([link('1//'), link('2//'), link('3//')], three, 60, 200);
    expect(out.refs.map((r) => r.label)).toEqual(['제1조']);
  });
});

describe('질문 경로의 법령 근거는 DB 의 오늘 시행 중 문구 (T-209 검토)', () => {
  const row = (id: string, nodeKey: string, label: string, content: string | null, sortOrder: number) => ({
    id, nodeKey, articleNo: 29, clauseNo: null, itemNo: null, label, title: null, content, sortOrder, effectiveNotes: null, deletedAt: null,
  });
  const fake = (calls: unknown[]) => ({
    lawLink: {
      findMany: (args: unknown) => {
        calls.push(args);
        return Promise.resolve([{ articleId: 'a1', lawArticle: { id: 'la1', nodeKey: '29/1/', lawId: 'law1', law: { lawName: '개인정보 보호법' } } }]);
      },
    },
    lawArticle: {
      findMany: () => Promise.resolve([
        row('h', '29//', '제29조', '', 1),
        row('la1', '29/1/', '제29조제1항', '① 새 문구(시행 전).', 2),
        row('i1', '29/1/1', '제29조제1항제1호', '1. 내부 관리계획', 3),
      ]),
    },
    // 오늘 뒤에 시행되는 개정 — 법령 행 본문은 이미 새 문구다(마지막으로 반영한 판)
    lawChangeEvent: {
      findMany: () => Promise.resolve([
        {
          id: 'e1', nodeKey: '29/1/', changeType: 'modified', beforeContent: '① 옛 문구(오늘 시행 중).', afterContent: '① 새 문구(시행 전).',
          lawEffectiveDate: new Date('2027-03-01T00:00:00Z'), lawVersionId: null, detectedAt: new Date('2026-11-01T00:00:00Z'),
        },
      ]),
    },
    lawVersion: { findMany: () => Promise.resolve([]) },
    $transaction: async (arr: Promise<unknown>[]) => Promise.all(arr),
  });

  it('시행 전 개정이 걸린 항은 법령 행 본문이 아니라 오늘 시행 중 문구를 주고, 시행일을 적는다 (T-209)', async () => {
    const calls: unknown[] = [];
    // 질문 경로가 부르는 조회 몇 개만 흉내 낸 가짜 Prisma
    const out = await lawContextFor(fake(calls) as any, 't1', ['a1'], new Date('2026-12-05T03:00:00Z'));
    expect(out.refs).toHaveLength(1);
    expect(out.refs[0].content).toBe('① 옛 문구(오늘 시행 중). 1. 내부 관리계획');
    expect(out.refs[0].scheduledOn).toBe('2027-03-01');
    expect(out.text).toContain('[L1] 제29조제1항 ① 옛 문구(오늘 시행 중). 1. 내부 관리계획 (2027-03-01 시행 예정 개정이 있다)');
    expect(out.text).not.toContain('새 문구');
  });

  it('확정 연결만, 우리 회사 것만, 확정한 순서대로 읽는다 (T-209)', async () => {
    const calls: { where: unknown; orderBy: unknown }[] = [];
    await lawContextFor(fake(calls) as any, 't1', ['a1'], new Date('2026-12-05T03:00:00Z'));
    expect(calls[0].where).toEqual({
      AND: [
        { articleId: { in: ['a1'] }, confirmState: 'confirmed' },
        { tenantId: 't1', article: { chapter: { policy: { tenantId: 't1' } } } },
      ],
    });
    expect(calls[0].orderBy).toEqual([{ confirmedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }]);
  });

  it('법령 약칭을 법령 이름과 함께 돌려준다 — 앞뒤 공백은 걷고 빈 약칭은 뺀다, 응답에 싣는 근거에는 넣지 않는다 (T-209 검토)', async () => {
    const calls: { select?: unknown }[] = [];
    const link = (lawId: string, lawName: string, shortTitle: string | null) => ({ articleId: 'a1', lawArticle: { id: 'la1', nodeKey: '29/1/', lawId, law: { lawName, shortTitle } } });
    const links = [link('law1', '개인정보 보호법', ' 개인정보보호법 '), link('law2', '근로기준법', '  '), link('law3', '산업안전보건법', null)];
    const prisma = { ...fake([]), lawLink: { findMany: (args: { select?: unknown }) => (calls.push(args), Promise.resolve(links)) } };
    const out = await lawContextFor(prisma as any, 't1', ['a1'], new Date('2026-12-05T03:00:00Z'));
    expect([...out.shortTitles]).toEqual([['개인정보 보호법', '개인정보보호법']]);
    expect(calls[0].select).toMatchObject({ lawArticle: { select: { law: { select: { lawName: true, shortTitle: true } } } } });
    expect(JSON.stringify(out.refs)).not.toContain('shortTitle');
  });
});

describe('위아래로 겹친 확정 연결 — 같은 문구를 두 번 주지 않는다 (T-209 마지막 검토)', () => {
  it('조 머리를 먼저 주면 그 아래 항의 연결은 건너뛴다 (T-209)', () => {
    const out = buildLawContext([link('29//'), link('29/1/')], inForce);
    expect(out.refs.map((r) => r.label)).toEqual(['제29조']);
    expect(out.text.match(/안전성 확보/g)).toHaveLength(1);
  });

  it('항을 먼저 주면 뒤의 조 머리는 AI 에 남은 항만 주고, 근거 카드에는 그 조의 문구를 온전히 보인다 (T-209)', () => {
    const out = buildLawContext([link('29/1/'), link('29//')], inForce);
    expect(out.refs.map((r) => [r.ref, r.label])).toEqual([['L1', '제29조제1항'], ['L2', '제29조']]);
    expect(out.text.match(/안전성 확보/g)).toHaveLength(1);
    expect(out.text).toContain('[L2] 제29조(안전조치의무) ② 조치의 세부 기준은 대통령령으로 정한다.');
    // 카드(lawCitations)에는 오늘 시행 문구 전부 — AI 가 L2 만 인용해도 ①이 보인다
    expect(out.refs[1].content).toBe('① 개인정보처리자는 안전성 확보에 필요한 조치를 하여야 한다. ② 조치의 세부 기준은 대통령령으로 정한다.');
    expect(out.refs[1].scheduledOn).toBe('2027-03-01');
  });

  it('조 머리의 문구가 상한에 잘려 보내지 못한 항은 그 항의 연결로 다시 준다 (T-209)', () => {
    const long: InForceArticle[] = [
      art('5//', '제5조', ''),
      art('5/1/', '제5조제1항', `① ${'가'.repeat(60)}`),
      art('5/2/', '제5조제2항', '② 둘째 항의 문구.'),
    ];
    const out = buildLawContext([link('5//', 'law-l', '긴법'), link('5/2/', 'law-l', '긴법')], new Map([['law-l', long]]), 6_000, 40);
    expect(out.refs.map((r) => r.label)).toEqual(['제5조', '제5조제2항']);
    expect(out.refs[0].content.endsWith('…')).toBe(true);
    expect(out.refs[1].content).toBe('② 둘째 항의 문구.');
  });
});
