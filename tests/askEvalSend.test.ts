import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { ASK_FORMAT_FAILED } from '../apps/api/src/ask/ask-provider';
import { TX_BUSY_MESSAGE } from '../apps/api/src/common/row-locks';
import { aggregate, summarize } from '../scripts/ask-eval/lib.mjs';
import { IN_PROGRESS, main } from '../scripts/ask-eval/run-ask-eval.mjs';
import { logWindow } from '../scripts/ask-eval/send.mjs';
import { mergeTried } from '../scripts/ask-eval/tried.mjs';
import { ENV, answered, deps, fakeServer, io, lastSaved, logLine, set, writtenReport } from './askEvalHarness';

/**
 * T-207 ⑤ 실측 도구 — 질문을 보내는 동안 멈출 때(설정 503·401·403·토큰 갱신 실패·비밀번호 변경 요구), 오류로 끝난 질문의
 * 기록 id 를 지난 질문 목록에서 찾는 것, 보고서 자리를 먼저 써 보는 것, api 로그 범위, 근거 적중 판정을 본다(T-207 검토).
 */

const ID1 = '0b6f3a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const ID2 = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
const ID3 = '3c2b1a0f-9e8d-4c7b-a6f5-e4d3c2b1a0f9';
const FORMAT_502 = { status: 502, body: { message: ASK_FORMAT_FAILED } };
type Row = { id: string; status: number; recordId: string; outcome: string };
const Q1 = set.questions.find((q: { id: string }) => q.id === 'Q1').question.trim();
const NOT_ANSWERED = { status: 502, body: { message: 'AI 답변을 받지 못했습니다. 잠시 후 다시 물어 주세요.' } };

describe('보내는 동안 멈출 때 (T-207 ⑤)', () => {
  it('설정·점검 503 이면 첫 번에 멈추고 서버를 보라고 알린다 — 기다려도 풀리지 않는다 (T-207)', async () => {
    for (const message of ['AI 연결 설정을 점검해야 합니다. 아스트룸에 문의해 주세요.', '규정 질문은 아직 준비 중입니다. 쓰려면 아스트룸에 문의하세요.']) {
      const { asked, fetchImpl } = fakeServer({ ask: () => ({ status: 503, body: { message } }) });
      const { lines, io: o } = io();
      const writeFile = vi.fn();
      expect(await main(['--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile })), message).toBe(1);
      expect(asked(), message).toHaveLength(1);
      expect(lines.join('\n'), message).toContain(`멈춥니다(서버 설정·점검이 필요한 503(${message}))`);
      expect(lines.join('\n'), message).toContain('런북 7-9-1 8번');
      expect(lastSaved(writeFile).rows, message).toHaveLength(1);
    }
  });

  it('401·403 이면 그 질문을 남기고 바로 멈춘다 — 화면에서 로그인과 켜짐을 보게 한다 (T-207)', async () => {
    for (const [status, message] of [
      [401, 'Unauthorized'],
      [403, '규정 질문이 꺼져 있습니다'],
    ] as const) {
      const { asked, fetchImpl } = fakeServer({ ask: () => ({ status, body: { message } }) });
      const { lines, io: o } = io();
      const writeFile = vi.fn();
      expect(await main(['--only', 'Q1,Q2', '--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile })), String(status)).toBe(1);
      expect(asked(), String(status)).toHaveLength(1);
      expect(lines.join('\n'), String(status)).toContain(`멈춥니다(${status} 거절(${message}))`);
      expect(lines.join('\n'), String(status)).toContain('화면에서 로그인과 규정 질문 켜짐');
      expect(lastSaved(writeFile).rows.map((r: Row) => r.status), String(status)).toEqual([status]);
    }
  });

  it('토큰 갱신이 서버 오류로 실패하면 그 질문은 남기지 않고 멈춘다 — 질문은 처리되지 않았다 (T-207)', async () => {
    let n = 0;
    const { asked, fetchImpl } = fakeServer({
      ask: () => (++n === 1 ? { status: 200, body: answered({ id: ID1 }) } : { status: 401, body: { message: 'Unauthorized' } }),
      refresh: () => ({ status: 500, body: { message: '서버 오류' } }),
    });
    const { lines, io: o } = io();
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1,Q2,Q3', '--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile }))).toBe(1);
    expect(asked()).toHaveLength(2);
    expect(lastSaved(writeFile).rows.map((r: Row) => r.id)).toEqual(['Q1']);
    expect(lines.join('\n')).toContain('멈춥니다(Q2 1회차를 보내지 못함(POST /auth/refresh → 500 서버 오류))');
    expect(writtenReport(writeFile)).toContain('- 다 보내지 못함: Q2 1회차를 보내지 못함');
  });

  it('질문 중에 비밀번호 변경 요구가 오면 받은 데까지 보고서를 쓰고 3 으로 끝낸다 — 끝난 뒤 한도는 읽지 않는다 (T-207)', async () => {
    let n = 0;
    const { calls, fetchImpl } = fakeServer({
      ask: () => (++n === 1 ? { status: 200, body: answered({ id: ID1 }) } : { status: 403, body: { message: 'Forbidden', code: 'PASSWORD_CHANGE_REQUIRED' } }),
    });
    const { lines, io: o } = io();
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1,Q2,Q3', '--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile }))).toBe(3);
    expect(lastSaved(writeFile).rows.map((r: Row) => r.id)).toEqual(['Q1']);
    expect(writtenReport(writeFile)).toContain('- 다 보내지 못함: 이 계정은 비밀번호를 먼저 바꿔야 합니다');
    expect(lines.join('\n')).toContain('받은 데까지 보고서를 씁니다');
    expect(calls.filter((c) => c.path === '/ask/status')).toHaveLength(1);
  });

  it('보고서 자리에 쓸 수 없으면 로그인하기 전에 2 로 끝낸다 — 한도를 쓴 뒤 결과를 잃지 않게 (T-207)', async () => {
    const { calls, fetchImpl } = fakeServer();
    const { lines, io: o } = io();
    const writeFile = vi.fn(() => {
      throw new Error('EACCES: permission denied');
    });
    expect(await main(['--out', '/root/r.md'], ENV, o, deps(fetchImpl, { writeFile }))).toBe(2);
    expect(calls).toEqual([]);
    expect(lines.join('\n')).toContain('보고서 자리에 쓰지 못했습니다(/root/r.md.json) — EACCES');
  });
});

describe('오류로 끝난 질문의 기록 id (T-207 ⑤)', () => {
  it('지난 질문 목록의 가장 최근 기록이 이 질문이면 그 id 를 붙인다 — 앞서 본 기록이나 다른 글이면 붙이지 않는다 (T-207)', async () => {
    let newest: { id: string; question: string } | null = { id: ID3, question: '전에 한 질문' };
    let n = 0;
    const { calls, fetchImpl } = fakeServer({
      ask: (b) => {
        n += 1;
        // 1회차: 서버가 기록을 예약하고 형식 미달로 끝냄 · 2회차: 기록이 늘지 않음(앞서 본 ID1) · 3회차: 그새 다른 사람이 물음
        if (n === 1) newest = { id: ID1, question: b.question.trim() };
        if (n === 3) newest = { id: ID2, question: '같은 때 다른 사람이 한 질문' };
        return FORMAT_502;
      },
      history: () => newest,
    });
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1', '--rounds', '3', '--out', '/tmp/r.md'], ENV, io().io, deps(fetchImpl, { writeFile }))).toBe(0);
    const rows = lastSaved(writeFile).rows;
    expect(rows.map((r: Row) => r.recordId)).toEqual([ID1, '', '']);
    // 보내기 전에 한 번, 오류 행마다 한 번 — 지난 질문 목록은 AI 를 부르지 않아 한도에 세지 않는다
    expect(calls.filter((c) => c.path === '/ask/history')).toHaveLength(4);
    // 찾은 id 로 api 로그의 넘어간 시도를 맞춘다 — 502 로 끝난 질문도 어느 모델이 못 채웠는지 센다
    const merged = mergeTried(rows, logLine(ID1, 'answer m1 형식 미달, answer m2 형식 미달'));
    expect(merged.rows.map((r: { logged: boolean | null }) => r.logged)).toEqual([true, null, null]);
    expect(aggregate(merged.rows)[0]).toMatchObject({ formatFailed: 3, formatRetried: '1 (기록 id 없음 2)' });
  });

  it('지난 질문 목록을 읽지 못해도 질문은 보내고, 기록 id 를 찾지 못한다고 알린다 (T-207)', async () => {
    const { asked, fetchImpl } = fakeServer({ ask: () => FORMAT_502, history: () => ({ status: 500, body: { message: '서버 오류' } }) });
    const { lines, io: o } = io();
    expect(await main(['--only', 'Q1', '--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile: vi.fn() }))).toBe(0);
    expect(asked()).toHaveLength(1);
    expect(lines.filter((l) => l.includes('지난 질문 목록을 읽지 못해'))).toHaveLength(2);
  });
});

describe('로그 범위와 근거 적중 (T-207 ⑤)', () => {
  it('api 로그 범위는 실행 앞뒤로 5분 넓힌 초 단위 시각이다 (T-207)', () => {
    expect(logWindow('2026-12-07T00:00:00.123Z', '2026-12-07T01:02:03.456Z')).toEqual({ since: '2026-12-06T23:55:00Z', until: '2026-12-07T01:07:03Z' });
  });

  it('법령 근거는 조 번호가 같아야 맞고(제8조의2·제80조는 제8조가 아니다), 규정 근거는 가지 조를 본 조로 세지 않는다 (T-207)', () => {
    const q = { id: 'QX', question: '질문', expect: { laws: [['근로기준법', '제8조']], articles: [['HR-01', 8]] } };
    const law = (label: string) => summarize({ q, round: 1, status: 200, body: answered({ lawCitations: [{ ref: 'L1', lawName: '근로기준법', label, scheduledOn: null }] }), ms: 1 }).lawHit;
    expect(['제8조', '제8조제1항', '제 8 조 제2항'].map(law)).toEqual([true, true, true]);
    expect(['제8조의2', '제80조', '제18조'].map(law)).toEqual([false, false, false]);
    const cite = (c: Record<string, unknown>) => summarize({ q, round: 1, status: 200, body: answered({ citations: [{ ref: 'R1', policyCode: 'HR-01', label: '제8조', ...c }] }), ms: 1 }).articleHit;
    expect(cite({ number: 8 })).toBe(true);
    expect(cite({ number: 8, branchNumber: 2 })).toBe(false);
  });
});

describe('답을 받지 못한 5xx·요청 수 제한·보고서 자리 (T-207 ⑤ 검토)', () => {
  it('형식 미달이 아닌 5xx 가 세 번 이어지면 멈춘다 — 사이에 형식 미달(502)이 있으면 다시 센다, 요청이 몰린 503 도 센다 (T-207)', async () => {
    const tx = { status: 503, body: { message: TX_BUSY_MESSAGE } };
    const seq = [NOT_ANSWERED, NOT_ANSWERED, FORMAT_502, NOT_ANSWERED, tx, NOT_ANSWERED];
    let n = 0;
    const { asked, fetchImpl } = fakeServer({ ask: () => seq[n++] ?? { status: 200, body: answered() } });
    const { lines, io: o } = io();
    const writeFile = vi.fn();
    expect(await main(['--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile }))).toBe(1);
    expect(asked()).toHaveLength(6);
    expect(lines.join('\n')).toContain('멈춥니다(답을 받지 못한 5xx 가 3번 이어짐(마지막 502 AI 답변을 받지 못했습니다');
    expect(lines.join('\n')).toContain('런북 7-9-1 8번(고장 확인)');
    expect(lastSaved(writeFile).rows.map((r: Row) => r.status)).toEqual([502, 502, 502, 502, 503, 502]);
  });

  it('앞단이 낸 JSON 아닌 503·요청이 몰린 503 은 설정 503 이 아니다 — 첫 번에 멈추지 않고 이어 간다 (T-207)', async () => {
    let n = 0;
    const { asked, fetchImpl } = fakeServer({
      ask: () => (++n === 1 ? { status: 503, raw: '<html><body>503 Service Temporarily Unavailable</body></html>' } : n === 2 ? { status: 503, body: { message: TX_BUSY_MESSAGE } } : { status: 200, body: answered() }),
    });
    const { lines, io: o } = io();
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1,Q2,Q3', '--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile }))).toBe(0);
    expect(asked()).toHaveLength(3);
    expect(lines.join('\n')).not.toContain('멈춥니다');
    expect(lastSaved(writeFile).rows.map((r: Row) => [r.status, r.outcome])).toEqual([
      [503, 'unavailable'],
      [503, 'unavailable'],
      [200, 'answered'],
    ]);
  });

  it('요청 수 제한(429, code 없음)은 다시 보내도 풀리지 않으면 멈추되 월 한도라고 하지 않는다 — 내 월 한도는 그 이름으로 (T-207)', async () => {
    const throttled = fakeServer({ ask: () => ({ status: 429, body: { statusCode: 429, message: 'ThrottlerException: Too Many Requests' } }) });
    const t = io();
    const sleepImpl = vi.fn(() => Promise.resolve());
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1,Q2', '--out', '/tmp/r.md'], ENV, t.io, deps(throttled.fetchImpl, { writeFile, sleepImpl }))).toBe(1);
    // 공용 클라이언트가 기다렸다 다시 보낸 뒤에도 429 — 그 질문에서 멈춘다(Q2 는 보내지 않는다)
    expect(new Set(throttled.asked())).toEqual(new Set([Q1]));
    expect(sleepImpl).toHaveBeenCalled();
    expect(lastSaved(writeFile).rows.map((r: Row) => r.outcome)).toEqual(['throttled']);
    expect(t.lines.join('\n')).toContain('멈춥니다(요청 수 제한(429)이 다시 보내도 풀리지 않음)');
    expect(t.lines.join('\n')).not.toContain('월 한도');

    const mine = fakeServer({ ask: () => ({ status: 429, body: { message: '이번 달 내 규정 질문 한도(60회)를 모두 썼습니다.', code: 'AI_QA_USER_MONTHLY_LIMIT' } }) });
    const m = io();
    expect(await main(['--only', 'Q1,Q2', '--out', '/tmp/r.md'], ENV, m.io, deps(mine.fetchImpl, { writeFile: vi.fn() }))).toBe(1);
    expect(mine.asked()).toHaveLength(1);
    expect(m.lines.join('\n')).toContain('멈춥니다(내 월 한도(429)에 걸림)');
  });

  it('보고서 자리에 앞 실행의 보고서나 재료가 있으면 로그인하기 전에 2 로 끝낸다 — 처음 쓰기는 새 파일로만 (T-207)', async () => {
    for (const taken of ['/tmp/r.md', '/tmp/r.md.json']) {
      const { calls, fetchImpl } = fakeServer();
      const { lines, io: o } = io();
      const writeFile = vi.fn();
      expect(await main(['--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile, exists: (p: string) => p === taken })), taken).toBe(2);
      expect(calls, taken).toEqual([]);
      expect(writeFile, taken).not.toHaveBeenCalled();
      expect(lines.join('\n'), taken).toContain(`보고서 자리에 이미 파일이 있습니다(${taken})`);
    }
    const { fetchImpl } = fakeServer();
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1', '--out', '/tmp/r.md'], ENV, io().io, deps(fetchImpl, { writeFile }))).toBe(0);
    expect(writeFile.mock.calls.map((c) => [c[0], c[2]])).toEqual([
      ['/tmp/r.md.json', { flag: 'wx' }],
      ['/tmp/r.md.json', { flag: 'w' }],
      ['/tmp/r.md.json', { flag: 'w' }],
      ['/tmp/r.md', undefined],
    ]);
  });

  it('실제 파일 — 이미 있는 재료는 그대로 두고 멈춘다. 확인한 뒤에 생긴 파일도 새 파일로만 쓰기가 막는다 (T-207)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ask-eval-'));
    try {
      const out = join(dir, 'r.md');
      writeFileSync(`${out}.json`, 'previous');
      const { calls, fetchImpl } = fakeServer();
      expect(await main(['--out', out], ENV, io().io, deps(fetchImpl, { exists: undefined }))).toBe(2);
      const raced = io();
      expect(await main(['--out', out], ENV, raced.io, deps(fetchImpl))).toBe(2);
      expect(raced.lines.join('\n')).toContain('EEXIST');
      expect(readFileSync(`${out}.json`, 'utf8')).toBe('previous');
      expect(calls).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('기록 id 를 찾다가 비밀번호 변경 요구로 멈춰도 한도를 썼을 그 질문의 행은 남긴다 (T-207)', async () => {
    let h = 0;
    const { fetchImpl } = fakeServer({
      ask: () => FORMAT_502,
      history: () => (++h === 1 ? null : { status: 403, body: { message: 'Forbidden', code: 'PASSWORD_CHANGE_REQUIRED' } }),
    });
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1,Q2', '--out', '/tmp/r.md'], ENV, io().io, deps(fetchImpl, { writeFile }))).toBe(3);
    expect(lastSaved(writeFile).rows.map((r: Row) => [r.id, r.status])).toEqual([['Q1', 502]]);
  });

  it('답한 질문의 기록은 다음 오류 행에 붙이지 않는다 — 기록을 만들기 전에 끝난 오류 뒤의 가장 최근 기록은 앞 질문의 것이다 (T-207)', async () => {
    let n = 0;
    const { fetchImpl } = fakeServer({
      ask: () => (++n === 1 ? { status: 200, body: answered({ id: ID1 }) } : { status: 503, body: { message: TX_BUSY_MESSAGE } }),
      history: () => (n === 0 ? null : { id: ID1, question: Q1 }),
    });
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1', '--rounds', '2', '--out', '/tmp/r.md'], ENV, io().io, deps(fetchImpl, { writeFile }))).toBe(0);
    expect(lastSaved(writeFile).rows.map((r: Row) => [r.status, r.recordId])).toEqual([[200, ID1], [503, '']]);
  });

  it('보내기 전 기록을 읽지 못했으면 오류 행에 기록 id 를 붙이지 않는다 — 이 계정이 전에 같은 글로 남긴 기록이 붙지 않게 (T-207)', async () => {
    let newest = { id: ID3, question: Q1 }; // 예전에 같은 글로 남긴 기록
    let n = 0;
    let h = 0;
    const { fetchImpl } = fakeServer({
      ask: () => {
        // 1회차는 기록을 만들기 전에 끝남(트랜잭션을 열지 못함) · 2회차는 서버가 기록을 만들고 형식 미달로 끝남
        if (++n === 2) newest = { id: ID1, question: Q1 };
        return n === 1 ? { status: 503, body: { message: TX_BUSY_MESSAGE } } : FORMAT_502;
      },
      history: () => (++h === 1 ? { status: 500, body: { message: '서버 오류' } } : newest),
    });
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1', '--rounds', '2', '--out', '/tmp/r.md'], ENV, io().io, deps(fetchImpl, { writeFile }))).toBe(0);
    expect(lastSaved(writeFile).rows.map((r: Row) => r.recordId)).toEqual(['', ID1]);
  });

  it('질문마다 쓰는 재료에도 api 로그 범위를 넣는다 — 실행이 끊겨도 그 재료로 다시 만든 보고서가 범위를 보인다 (T-207)', async () => {
    let t = Date.parse('2026-12-07T00:00:00Z');
    const now = () => (t += 60_000);
    const { fetchImpl } = fakeServer();
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1,Q2', '--out', '/tmp/r.md'], ENV, io().io, deps(fetchImpl, { writeFile, now }))).toBe(0);
    // 첫 질문이 끝난 뒤(보낼 때·받을 때·쓸 때 시계를 한 번씩 읽어 3분) 쓴 재료 — 끝 시각에 5분을 더한다
    const progress = JSON.parse(String(writeFile.mock.calls[1][1]));
    expect(progress.meta).toMatchObject({ stopped: IN_PROGRESS, logSince: '2026-12-06T23:55:00Z', logUntil: '2026-12-07T00:08:00Z' });
    const rewrite = vi.fn();
    const files: Record<string, string> = { '/tmp/r.md.json': String(writeFile.mock.calls[1][1]) };
    expect(await main(['--from', '/tmp/r.md.json', '--out', '/tmp/r2.md'], {}, io().io, deps(fetchImpl, { writeFile: rewrite, readFile: (p: string) => files[p] }))).toBe(0);
    const md = String(rewrite.mock.calls[0][1]);
    expect(md).toContain('- api 로그 범위: `--since 2026-12-06T23:55:00Z --until 2026-12-07T00:08:00Z`');
    expect(md).toContain(`- 다 보내지 못함: ${IN_PROGRESS}`);
    expect(md).toContain("위 'api 로그 범위'로 받은 api 로그로");
  });
});
