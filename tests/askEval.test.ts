import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { aggregate, parseArgs, questionProblems, summarize, toMarkdown } from '../scripts/ask-eval/lib.mjs';
import { main } from '../scripts/ask-eval/run-ask-eval.mjs';
import { ENV, answered, deps, fakeServer, io, q2, set } from './askEvalHarness';

/**
 * T-207 ⑤ 규정 질문 실측 도구(scripts/ask-eval) — 실측은 운영 반영(T-187) 때 서버 키로 사람이 돌린다. 여기서는 도구가
 * 질문 세트를 검사하고, 한도·켜짐을 보내기 전에 보고, 응답을 모양·판단·근거·시간으로 요약하는지 본다(AI 를 부르지 않는다).
 */

const ROOT = join(__dirname, '..');
const demo = readdirSync(join(ROOT, 'scripts/demo/policies')).map((f) => JSON.parse(readFileSync(join(ROOT, 'scripts/demo/policies', f), 'utf8')));
type Cite = { law: string; article: string };
/** 시연 규정의 법령 연결 — 조·항·호 어디에 달렸든(seed-demo 가 그 자리에 확정 연결을 만든다) */
const citesIn = (x: unknown): Cite[] =>
  Array.isArray(x) ? x.flatMap(citesIn) : x && typeof x === 'object' ? Object.entries(x).flatMap(([k, v]) => (k === 'cites' ? (v as Cite[]) : citesIn(v))) : [];

describe('질문 세트 (T-207 ⑤)', () => {
  it('저장소의 질문 세트는 문제가 없고, 기대한 근거는 시연 규정의 실제 조와 법령 연결이다 (T-207)', () => {
    expect(questionProblems(set)).toEqual([]);
    for (const q of set.questions) {
      for (const [code, n] of q.expect.articles ?? []) {
        const p = demo.find((d) => d.code === code);
        expect(p, `${q.id} ${code}`).toBeDefined();
        const arts = p.chapters.flatMap((c: { articles: unknown[] }) => c.articles);
        expect(arts.some((a: { number: number }) => a.number === n), `${q.id} ${code} 제${n}조`).toBe(true);
      }
      for (const [law, jo] of q.expect.laws ?? []) {
        // 기대한 법령 근거는 기대한 조(그 조의 항·호 포함)에 달린 연결이어야 한다 — 다른 조의 연결이면 그 질문에 나올 까닭이 없다
        const arts = (q.expect.articles ?? []).map(([code, n]: [string, number]) =>
          demo.find((d) => d.code === code)?.chapters.flatMap((c: { articles: { number: number }[] }) => c.articles).find((a: { number: number }) => a.number === n),
        );
        expect(citesIn(arts).some((c) => c.law === law && c.article.startsWith(jo)), `${q.id} ${law} ${jo}`).toBe(true);
      }
      for (const code of q.scope ?? []) expect(demo.some((d) => d.code === code), `${q.id} 범위 ${code}`).toBe(true);
    }
    expect(set.questions.some((q: { expect: { answerable?: boolean } }) => q.expect.answerable === false)).toBe(true);
  });

  it('겹친 id·길이 밖 질문·모양이 틀린 기대·배열이 아닌 범위를 잡는다 (T-207)', () => {
    expect(questionProblems({})).toEqual(['questions 가 비었거나 배열이 아닙니다']);
    const bad = {
      questions: [
        { id: 'A', question: '가', expect: { articles: [['HR-01', '6']] } },
        { id: 'A', question: '정상 질문', expect: { laws: [['근로기준법']] }, scope: 'SH-01' },
        { question: '나'.repeat(501), expect: {} },
      ],
    };
    expect(questionProblems(bad)).toEqual([
      'A: 질문은 2~500자여야 합니다',
      'A: expect.articles 는 [규정 코드, 조 번호]',
      'A: id 가 겹칩니다',
      'A: expect.laws 는 [법령 이름, 조 표기]',
      'A: scope 는 규정 코드 배열',
      'id 가 없는 질문이 있습니다',
      '(id 없음): 질문은 2~500자여야 합니다',
    ]);
  });

  it('인자 — 회차는 1~10, 값이 빠지거나 모르는 인자는 거절 (T-207)', () => {
    const none = { paceMs: null, from: null, apiLog: null };
    // 보내지 않는 계획(--plan)은 --out 없이 된다 — 보내려면 --out 이 있어야 한다(askEvalRun 의 인자 시험)
    expect(parseArgs(['--plan'])).toEqual({ opts: { plan: true, rounds: 1, only: null, out: null, help: false, ...none } });
    expect(parseArgs(['--rounds', '3', '--only', 'Q1, Q3', '--out', '/tmp/r.md'])).toEqual({
      opts: { plan: false, rounds: 3, only: ['Q1', 'Q3'], out: '/tmp/r.md', help: false, ...none },
    });
    for (const bad of [['--rounds', '0'], ['--rounds', '11'], ['--rounds', '1.5'], ['--rounds', 'x']]) expect(parseArgs(bad)).toEqual({ error: '--rounds 는 1~10 의 정수입니다' });
    expect(parseArgs(['--out'])).toEqual({ error: '--out 뒤에 값이 없습니다' });
    expect(parseArgs(['--only', '--plan'])).toEqual({ error: '--only 뒤에 값이 없습니다' });
    expect(parseArgs(['--fast'])).toEqual({ error: '알 수 없는 인자: --fast' });
  });
});

describe('응답 한 건 요약과 질문별 집계 (T-207 ⑤)', () => {
  it('답하면 블록 순서·고정 순서 여부·판단·목록·근거 적중·기록 id 를 남긴다 (T-207)', () => {
    const row = summarize({ q: q2, round: 1, status: 200, body: answered(), ms: 12345.6 });
    expect(row).toMatchObject({ outcome: 'answered', blocks: 'p,review,pri,p,p', fixedOrder: true, verdicts: ['부합'], listKind: 'summary', items: 1, refs: 1, lawRefs: 1, articleHit: true, lawHit: true, recordId: 'rec-1', ms: 12346 });
    const miss = summarize({ q: q2, round: 1, status: 200, body: answered({ citations: [{ policyCode: 'HR-01', number: 9 }], lawCitations: [] }), ms: 1 });
    expect(miss).toMatchObject({ articleHit: false, lawHit: false });
    // 옛 모양(문단·목록)이면 고정 순서가 아니다
    expect(summarize({ q: q2, round: 1, status: 200, body: answered({ blocks: [{ type: 'paragraph', text: 'x' }, { type: 'list', items: [] }] }), ms: 1 })).toMatchObject({ blocks: 'p,list', fixedOrder: false });
    // 근거 요약이 비면 서버가 마지막 문단을 빼므로 네 블록도 맞는 순서다 — 그보다 짧거나 길면 아니다
    const four = answered().blocks.slice(0, 4);
    expect(summarize({ q: q2, round: 1, status: 200, body: answered({ blocks: four }), ms: 1 })).toMatchObject({ blocks: 'p,review,pri,p', fixedOrder: true });
    expect(summarize({ q: q2, round: 1, status: 200, body: answered({ blocks: four.slice(0, 3) }), ms: 1 }).fixedOrder).toBe(false);
    expect(summarize({ q: q2, round: 1, status: 200, body: answered({ blocks: [...answered().blocks, { type: 'paragraph', text: '더' }] }), ms: 1 }).fixedOrder).toBe(false);
  });

  it('답하지 않은 결과는 까닭대로 — 까닭이 없으면 근거 없음이 아니라 unknown, 답하지 않아야 맞는 질문은 맞음으로 (T-207)', () => {
    const q8 = set.questions.find((q: { id: string }) => q.id === 'Q8');
    expect(summarize({ q: q8, round: 1, status: 200, body: { answerable: false, reason: 'no_basis', blocks: [] }, ms: 1 })).toMatchObject({ outcome: 'no_basis', answerableOk: true });
    expect(summarize({ q: q8, round: 1, status: 200, body: answered(), ms: 1 })).toMatchObject({ outcome: 'answered', answerableOk: false });
    expect(summarize({ q: q2, round: 1, status: 200, body: { answerable: false, blocks: [] }, ms: 1 })).toMatchObject({ outcome: 'unknown', answerableOk: null });
  });

  it('오류 응답은 형식 미달(502 정해진 모양)·한도(429)·쓸 수 없음(503)·그 밖으로 가른다 (T-207)', () => {
    const fmt = { message: 'AI 답을 정해진 모양으로 받지 못했습니다. 같은 질문을 한 번 더 물어 주세요.' };
    expect(summarize({ q: q2, round: 1, status: 502, body: fmt, ms: 1 })).toMatchObject({ outcome: 'format_failed', status: 502 });
    expect(summarize({ q: q2, round: 1, status: 502, body: { message: 'AI 호출 실패' }, ms: 1 }).outcome).toBe('error');
    expect(summarize({ q: q2, round: 1, status: 429, body: { message: '이번 달 한도', code: 'AI_QA_MONTHLY_LIMIT' }, ms: 1 }).outcome).toBe('quota');
    expect(summarize({ q: q2, round: 1, status: 503, body: { message: ['점검', '필요'] }, ms: 1 })).toMatchObject({ outcome: 'unavailable', message: '점검, 필요' });
  });

  it('질문별로 답함·고정 순서·형식 미달·근거 없음·그 밖의 실패·적중률·시간 중앙값을 센다 (T-207)', () => {
    const rows = [
      summarize({ q: q2, round: 1, status: 200, body: answered(), ms: 1000 }),
      summarize({ q: q2, round: 2, status: 200, body: answered({ blocks: [{ type: 'paragraph', text: 'x' }] }), ms: 3000 }),
      summarize({ q: q2, round: 3, status: 502, body: { message: '정해진 모양으로 받지 못했습니다' }, ms: 8000 }),
      summarize({ q: q2, round: 4, status: 200, body: { answerable: false, reason: 'no_basis', blocks: [] }, ms: 2000 }),
      summarize({ q: q2, round: 5, status: 503, body: { message: '점검' }, ms: 500 }),
    ];
    expect(aggregate(rows)).toEqual([
      { id: 'Q2', sent: 5, notProcessed: 0, answered: 2, fixedOrder: 1, formatFailed: 1, formatRetried: '-', noBasis: 1, otherFailed: 1, articleHit: '2/3', lawHit: '2/3', answerableOk: '-', medianMs: 2000, maxMs: 8000 },
    ]);
  });

  it('보고서에는 요약 표·회차별 기록 id·채점할 것·답 본문이 들어간다 (T-207)', () => {
    const rows = [summarize({ q: q2, round: 1, status: 200, body: answered(), ms: 1500 })];
    const md = toMarkdown({
      meta: { when: '2026-12-07', provider: 'freellmapi', rounds: 1, usedBefore: 3, usedAfter: 4, limit: 300 },
      rows,
      summary: aggregate(rows),
      questions: [q2],
      answers: [{ id: 'Q2', round: 1, outcome: 'answered', body: answered() }],
    });
    for (const s of ['| Q2 | 1 | 0 | 1 | 1 | 0 | - | 0 | 0 | 1/1 | 1/1 | - | 1.5 | 1.5 |', 'rec-1', q2.check, '- [부합] 휴가 / 근로기준법 제74조 / 제8조 / 현행 유지', '핵심 정리 1건', '- 법령 근거: L1 근로기준법 제74조제1항', '3 → 4 / 300', 't207-ask-eval-models.sql']) {
      expect(md, s).toContain(s);
    }
  });
});

describe('실측 실행 (T-207 ⑤)', () => {
  it('--plan 은 로그인하지 않고 보낼 질문과 한도 쓰임만 보인다 (T-207)', async () => {
    const { calls, fetchImpl } = fakeServer();
    const { lines, io: o } = io();
    expect(await main(['--plan', '--rounds', '2', '--only', 'Q1,Q6'], {}, o, deps(fetchImpl))).toBe(0);
    expect(calls).toEqual([]);
    expect(lines[0]).toBe('보낼 질문 2개 × 2회 = 4건(한도 4회) — AI 호출은 질문마다 최소 2번, 한도·형식 미달이면 허용 모델 수만큼 더');
    expect(lines[2]).toContain('(범위 SH-01)');
  });

  it('질문마다 보내고 범위는 규정 id 로 바꿔 보내며, 보고서를 쓰고 토큰·비밀번호는 찍지 않는다 (T-207)', async () => {
    const { calls, fetchImpl } = fakeServer();
    const { lines, io: o } = io();
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q2,Q6', '--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile }))).toBe(0);
    const asks = calls.filter((c) => c.path === '/ask');
    expect(asks.map((c) => c.body)).toEqual([{ question: q2.question }, { question: '중대재해가 발생하면 회사는 무엇을 해야 하나요?', policyIds: ['p-sh'] }]);
    // 재료(<보고서>.json)는 로그인 전에 한 번 써 보고 질문마다 다시 쓴다 — 끝에 재료와 보고서
    expect(writeFile.mock.calls.map((c) => c[0])).toEqual(['/tmp/r.md.json', '/tmp/r.md.json', '/tmp/r.md.json', '/tmp/r.md.json', '/tmp/r.md']);
    expect(writeFile.mock.invocationCallOrder[0]).toBeLessThan(fetchImpl.mock.invocationCallOrder[0]);
    const all = [...lines, ...writeFile.mock.calls.map((c) => c[1])].join('\n');
    for (const secret of ['secret-access-token', 'pw-secret-123']) expect(all).not.toContain(secret);
    expect(all).toContain('| Q2 | 1 | 0 | 1 | 1 |');
  });

  it('꺼져 있거나 남은 한도가 보낼 수보다 적으면 묻지 않고 멈춘다(종료 3) (T-207)', async () => {
    for (const [status, msg] of [
      [{ enabled: false }, '꺼져 있습니다'],
      [{ configured: false }, '설정되어 있지 않습니다'],
      [{ used: 295 }, '남은 월 한도 5건'],
      [{ userUsed: 58 }, '남은 월 한도 2건'],
    ] as const) {
      const { calls, fetchImpl } = fakeServer({ status });
      const { lines, io: o } = io();
      expect(await main(['--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile: vi.fn() })), msg).toBe(3);
      expect(calls.some((c) => c.path === '/ask'), msg).toBe(false);
      expect(lines.join('\n'), msg).toContain(msg);
    }
  });

  it('한도(429)에 걸리면 남은 질문을 보내지 않고 실패로 끝낸다 — 사용량 503 은 기록하고 이어 간다 (T-207)', async () => {
    let n = 0;
    const busy = { status: 503, body: { message: '무료 AI 사용량이 지금 모두 찼습니다. 잠시 후 다시 물어 주세요.' } };
    const { calls, fetchImpl } = fakeServer({
      ask: () => (++n === 1 ? busy : { status: 429, body: { message: '한도', code: 'AI_QA_MONTHLY_LIMIT' } }),
    });
    const { lines, io: o } = io();
    const sleepImpl = vi.fn(() => Promise.resolve());
    expect(await main(['--only', 'Q1,Q2,Q3', '--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile: vi.fn(), sleepImpl }))).toBe(1);
    // 503 다음 질문이 월 한도 429 — 기다려도 풀리지 않는 업무 한도라 다시 보내지 않고 멈춘다. Q3 은 보내지 않는다
    expect(calls.filter((c) => c.path === '/ask')).toHaveLength(2);
    expect(sleepImpl).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('멈춥니다(회사 월 한도(429)에 걸림)');
  });
});
