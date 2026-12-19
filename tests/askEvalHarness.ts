import { readFileSync } from 'fs';
import { vi } from 'vitest';
import { QUESTIONS_FILE } from '../scripts/ask-eval/run-ask-eval.mjs';

/** T-207 ⑤ 실측 도구 시험의 바탕 — 질문 세트, 답 한 건, 가짜 서버, 출력 모으기(askEval·askEvalRun 이 같이 쓴다) */

export const set = JSON.parse(readFileSync(QUESTIONS_FILE, 'utf8'));
export const q2 = set.questions.find((q: { id: string }) => q.id === 'Q2');

export const answered = (over: Record<string, unknown> = {}) => ({
  id: 'rec-1',
  answerable: true,
  blocks: [
    { type: 'paragraph', text: '**부합**합니다.' },
    { type: 'review', rows: [{ area: '휴가', law: '근로기준법 제74조', current: '제8조', verdict: '부합', advice: '현행 유지' }] },
    { type: 'priorities', kind: 'summary', items: [{ title: '휴가', detail: '현행 유지' }] },
    { type: 'paragraph', text: '종합' },
    { type: 'paragraph', text: '근거' },
  ],
  citations: [{ ref: 'R1', policyCode: 'HR-01', number: 8, label: '제8조' }],
  lawCitations: [{ ref: 'L1', lawName: '근로기준법', label: '제74조제1항', scheduledOn: null }],
  ...over,
});

/** raw 를 주면 본문을 JSON 이 아닌 그 글 그대로 보낸다(앞단 nginx 의 장애 화면) */
type Reply = { status: number; body?: unknown; raw?: string };
type Call = { method: string; path: string; body: unknown };
/**
 * 가짜 VEDA API — ask 가 Error 를 던지면 응답 없음(연결 끊김), askStatusAfter 가 있으면 두 번째 /ask/status 부터 그 응답.
 * 지난 질문(/ask/history)은 history 가 주는 가장 최근 기록 하나(없으면 빈 목록), 토큰 갱신(/auth/refresh)은 refresh 가 주면 그 응답
 */
export function fakeServer(
  opts: {
    status?: Record<string, unknown>;
    ask?: (body: { question: string; policyIds?: string[] }) => Reply;
    askStatusAfter?: () => Reply;
    history?: () => Reply | { id: string; question: string } | null;
    refresh?: () => Reply;
  } = {},
) {
  const calls: Call[] = [];
  const status = { configured: true, provider: 'freellmapi', enabled: true, used: 10, limit: 300, userUsed: 2, userLimit: 60, ...opts.status };
  const fetchImpl = vi.fn((url: string, init: { method: string; body?: string }) => {
    const path = new URL(url).pathname.replace(/^\/api/, '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path, body });
    let r: Reply = { status: 404, body: { message: 'Not Found' } };
    try {
      if (path === '/auth/login') r = { status: 200, body: { accessToken: 'secret-access-token', refreshToken: 'r', user: { role: 'admin' } } };
      else if (path === '/ask/status') r = opts.askStatusAfter && calls.filter((c) => c.path === '/ask/status').length > 1 ? opts.askStatusAfter() : { status: 200, body: status };
      else if (path === '/policies') r = { status: 200, body: [{ id: 'p-sh', code: 'SH-01' }] };
      else if (path === '/auth/refresh' && opts.refresh) r = opts.refresh();
      else if (path === '/ask') r = opts.ask ? opts.ask(body) : { status: 200, body: answered() };
      else if (path === '/ask/history') {
        const h = opts.history ? opts.history() : null;
        r = h && 'status' in h ? h : { status: 200, body: { items: h ? [h] : [], nextCursor: null } };
      }
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    return Promise.resolve(new Response(r.raw ?? JSON.stringify(r.body), { status: r.status, headers: { 'content-type': r.raw ? 'text/html' : 'application/json' } }));
  });
  return { calls, fetchImpl, asked: () => calls.filter((c) => c.path === '/ask').map((c) => (c.body as { question: string }).question) };
}

export const ENV = { VEDA_DEMO_URL: 'http://localhost:3001', VEDA_DEMO_TENANT: 'demo', VEDA_DEMO_EMAIL: 'admin@demo.example', VEDA_DEMO_PASSWORD: 'pw-secret-123' };
export const io = () => {
  const lines: string[] = [];
  return { lines, io: { out: (s: string) => lines.push(s), err: (s: string) => lines.push(`ERR ${s}`) } };
};
/**
 * 보고서 자리는 늘 비어 있다고 보고(exists), 보내기 전에 멈춰도 빈 재료를 지우지 않는다(unlink) — 이 컴퓨터의 실제 파일에 기대거나
 * 그 파일을 지우지 않게. 실제 파일로 보는 시험은 둘을 undefined 로 넘긴다
 */
export const deps = (fetchImpl: unknown, extra: Record<string, unknown> = {}) => ({
  fetchImpl,
  paceMs: 0,
  sleepImpl: () => Promise.resolve(),
  when: '2026-12-07T00:00:00Z',
  exists: () => false,
  unlink: () => undefined,
  ...extra,
});

type WriteMock = { mock: { calls: unknown[][] } };
/** 마지막으로 쓴 재료(<보고서>.json) — 재료는 로그인 전에 한 번, 질문마다 다시, 끝에 한 번 쓴다 */
export const lastSaved = (w: WriteMock) => JSON.parse(String(w.mock.calls.filter((c) => String(c[0]).endsWith('.json')).at(-1)?.[1]));
/** 쓴 보고서(마크다운) */
export const writtenReport = (w: WriteMock) => String(w.mock.calls.find((c) => !String(c[0]).endsWith('.json'))?.[1]);

const ESC = String.fromCharCode(27);
/** 서버 api 로그(docker compose logs) 한 줄 — 컨테이너 머리와 Nest 색 코드가 붙는다(ask-failure.ts logTried) */
export const logLine = (id: string, tried: string) =>
  `api-1  | ${ESC}[32m[Nest] 7  - ${ESC}[39m12/07/2026, 3:04:05 PM ${ESC}[32m    LOG${ESC}[39m ${ESC}[38;5;3m[AskService] ${ESC}[39m${ESC}[32m질문 기록 ${id} — 넘어간 시도: ${tried}${ESC}[39m`;
