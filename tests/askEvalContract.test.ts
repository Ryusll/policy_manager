import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { ASK_CHECK_SETUP, logTried } from '../apps/api/src/ask/ask-failure';
import { OpenAiCompatAskProvider } from '../apps/api/src/ask/ask-openai-compat';
import { ASK_FORMAT_FAILED, type AiUsage } from '../apps/api/src/ask/ask-provider';
import { TX_BUSY_MESSAGE } from '../apps/api/src/common/row-locks';
import { ApiError, createClient } from '../scripts/demo/lib/api.mjs';
import { summarize, unavailableKind } from '../scripts/ask-eval/lib.mjs';
import { modelTally, triedByRecord, triedKind } from '../scripts/ask-eval/tried.mjs';

/**
 * T-207 ⑤ 실측 도구와 서버의 약속 — 서버가 실제로 남기는 '넘어간 시도' 줄(ask-failure.ts logTried, 까닭은 ask-openai-compat.ts)과
 * /ask 의 502·503 문구(규정 질문 코드와 전역 필터 lock-busy.filter.ts)를 실측 도구(tried.mjs·lib.mjs)가 같은 뜻으로 읽는지 본다.
 * 한쪽 문구만 바뀌면 여기서 깨진다(T-207 검토).
 */

const ID = '0b6f3a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const ESC = String.fromCharCode(27);

const reply = (content: string, o: { routed?: string; status?: number; finish?: string } = {}) => {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (o.routed) headers.set('x-routed-via', o.routed);
  return new Response(JSON.stringify({ choices: [{ finish_reason: o.finish ?? 'stop', message: { content } }] }), { status: o.status ?? 200, headers });
};
/** 오류 본문 그대로(freellmapi 의 {"error":{"code":…}}) */
const failed = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const aborted = () => Promise.reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));

/** 모델마다 차례로 응답하는 무료 제공사 — 허용 제공사는 google 하나 */
function provider(models: string[], replies: (() => Response | Promise<Response>)[], extra: Record<string, unknown> = {}) {
  let i = 0;
  const fetchImpl = vi.fn(() => Promise.resolve().then(() => replies[i++]()));
  return new OpenAiCompatAskProvider({ baseUrl: 'http://x/v1', apiKey: () => 'k', models, allowedPlatforms: ['google'], fetchImpl, ...extra });
}

/** 서버가 남기는 줄 그대로에 docker compose 머리와 Nest 색 코드를 붙인다 */
function serverLog(usages: AiUsage[]) {
  const said: string[] = [];
  logTried({ log: (m: string) => said.push(m) }, ID, usages);
  expect(said).toHaveLength(1);
  return `api-1  | ${ESC}[32m[Nest] 7  - ${ESC}[39m12/07/2026, 3:04:05 PM ${ESC}[32m    LOG${ESC}[39m ${ESC}[38;5;3m[AskService] ${ESC}[39m${ESC}[32m${said[0]}${ESC}[39m`;
}
const read = (usages: AiUsage[]) => (triedByRecord(serverLog(usages)).get(ID) ?? []).map((e: string) => triedKind(e));
const usageOf = (e: unknown) => (e as { usage?: AiUsage }).usage as AiUsage;

beforeEach(() => {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('넘어간 시도 — 서버가 남긴 줄을 실측 도구가 같은 뜻으로 읽는다 (T-207 ⑤ 계약)', () => {
  it('모델마다 다른 까닭으로 넘어가면 단계·모델·까닭 종류가 그대로 읽힌다 (T-207)', async () => {
    const models = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'];
    const p = provider(models, [
      () => reply('{}', { status: 429 }),
      aborted,
      () => reply('이건 JSON 이 아닙니다', { routed: 'google/m3' }),
      () => reply('{"ok":', { routed: 'google/m4', finish: 'length' }),
      () => reply('{}', { status: 500 }),
      () => reply('{"ok":true}', { routed: 'google/other' }),
      () => reply('{"ok":false}', { routed: 'google/m7' }),
      () => reply('{"ok":true}', { routed: 'google/m8' }),
    ]);
    const res = await p.answer({ context: '[R1] 제1조', question: '연차는?' }, undefined, (raw) => (raw as { ok?: boolean }).ok === true);
    expect(read([res.usage]).map((t: { step: string; model: string; kind: string }) => [t.step, t.model, t.kind])).toEqual([
      ['answer', 'm1', 'limit'],
      ['answer', 'm2', 'time'],
      ['answer', 'm3', 'format'],
      ['answer', 'm4', 'format'],
      ['answer', 'm5', 'other'],
      ['answer', 'm6', 'other'],
      ['answer', 'm7', 'format'],
    ]);
  });

  it('고르기·답하기 두 단계의 시도가 한 줄에 모이고 단계별로 따로 센다 — 넘어간 일이 없으면 줄은 남되 빈 목록 (T-207)', async () => {
    const select = await provider(['m1', 'm2'], [() => reply('{}', { status: 429 }), () => reply('{"keys":[]}', { routed: 'google/m2' })]).select({ toc: 't', question: 'q' });
    const answer = await provider(['m1', 'm2'], [() => reply('{"ok":false}', { routed: 'google/m1' }), () => reply('{"ok":true}', { routed: 'google/m2' })]).answer(
      { context: 'c', question: 'q' },
      undefined,
      (raw) => (raw as { ok?: boolean }).ok === true,
    );
    const tally = modelTally([{ tried: triedByRecord(serverLog([select.usage, answer.usage])).get(ID) }]);
    expect(tally).toEqual([
      { step: 'answer', model: 'm1', format: 1, limit: 0, time: 0, offlist: 0, other: 0 },
      { step: 'select', model: 'm1', format: 0, limit: 1, time: 0, offlist: 0, other: 0 },
    ]);
    const first = await provider(['m1'], [() => reply('{"keys":[]}', { routed: 'google/m1' })]).select({ toc: 't', question: 'q' });
    expect(triedByRecord(serverLog([first.usage, { model: 'm1', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }])).get(ID)).toEqual([]);
  });

  it('허용 밖 제공사·단계의 시간 상한도 그 종류로 읽힌다 (T-207)', async () => {
    const off = await provider(['m1'], [() => reply('{"ok":true}', { routed: 'openrouter/x' })])
      .answer({ context: 'c', question: 'q' })
      .then(() => null, (e: unknown) => e);
    expect((off as Error).message).toBe(ASK_CHECK_SETUP);
    expect(read([usageOf(off)]).map((t: { model: string; kind: string }) => [t.model, t.kind])).toEqual([['m1', 'offlist']]);

    let t = 0;
    const slow = await provider(['m1', 'm2'], [() => reply('{}', { status: 500 })], { now: () => (t += 1_000), budgetMs: { select: 30_000, answer: 1_500 } })
      .answer({ context: 'c', question: 'q' })
      .then(() => null, (e: unknown) => e);
    expect(read([usageOf(slow)]).map((x: { step: string; model: string; kind: string }) => [x.step, x.model, x.kind])).toEqual([
      ['answer', 'm1', 'other'],
      ['answer', '-', 'time'],
    ]);
  });
});

const SRC = join(__dirname, '..', 'apps', 'api', 'src');
/** /ask 에 걸리는 소스 — 규정 질문 코드와 전역 필터(트랜잭션을 열지 못하면 503 — lock-busy.filter.ts) */
const ASK_FILES = [
  ...readdirSync(join(SRC, 'ask'))
    .filter((n) => n.endsWith('.ts'))
    .map((n) => join(SRC, 'ask', n)),
  join(SRC, 'common', 'lock-busy.filter.ts'),
];
/** 문구 상수(const 이름 = '문구') — 위 소스와 row-locks.ts 에서 모은다 */
const CONSTS = new Map(
  [...ASK_FILES, join(SRC, 'common', 'row-locks.ts')].flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/const ([A-Z_]+) = '([^']+)'/g)].map((m) => [m[1], m[2]] as const)),
);

/**
 * 서버가 /ask 에서 이 예외로 낼 수 있는 문구 — 소스에서 모은다(새 문구가 생기면 아래 표에서 뜻을 정해야 시험이 지난다).
 * 인자는 작은따옴표 문구나 상수 이름 — 그 밖의 꼴(템플릿 문자열 등)은 알 수 없는 꼴로 남겨 시험이 깨지게 한다
 */
function serverMessages(exception: string, extra: string[] = []): string[] {
  const out = [...extra];
  for (const f of ASK_FILES) {
    for (const m of readFileSync(f, 'utf8').matchAll(new RegExp(`new ${exception}\\(\\s*('[^']*'|[A-Za-z_]+\\b|[^,)]*)`, 'g'))) {
      const arg = m[1].trim();
      out.push(/^'([^']+)'$/.exec(arg)?.[1] ?? CONSTS.get(arg) ?? `알 수 없는 꼴: ${f} ${arg}`);
    }
  }
  return [...new Set(out)];
}

describe('503 의 뜻 — 기다리면 풀리는 사용량인가, 서버를 봐야 하는 설정인가 (T-207 ⑤ 계약)', () => {
  it('서버가 낼 수 있는 503 문구를 모두 뜻대로 가른다 — 사용량은 이어 가고 설정은 바로 멈춘다 (T-207)', () => {
    const expected: Record<string, 'busy' | 'setup'> = {
      '무료 AI 사용량이 지금 모두 찼습니다. 잠시 후 다시 물어 주세요.': 'busy',
      'AI 사용량이 몰려 있습니다. 잠시 후 다시 물어 주세요.': 'busy',
      [ASK_CHECK_SETUP]: 'setup',
      [TX_BUSY_MESSAGE]: 'busy',
      'AI 연결 설정(키)이 아직 준비되지 않았습니다. 아스트룸에 문의해 주세요.': 'setup',
      'AI 연결 설정(키)이 올바르지 않습니다. 아스트룸에 문의해 주세요.': 'setup',
      'AI 연결 설정(제공사 키)이 아직 준비되지 않았습니다. 아스트룸에 문의해 주세요.': 'setup',
      'AI 연결 설정(키)이 올바르지 않습니다. 관리자에게 알려 주세요.': 'setup',
      '규정 질문은 아직 준비 중입니다. 쓰려면 아스트룸에 문의하세요.': 'setup',
    };
    // AskOfflistError 는 super(ASK_CHECK_SETUP) 로 낸다
    const found = serverMessages('ServiceUnavailableException', [ASK_CHECK_SETUP]);
    expect(found.sort()).toEqual(Object.keys(expected).sort());
    for (const m of found) expect(unavailableKind(m), m).toBe(expected[m]);
  });

  it('제공사가 실제로 내는 503 — 한도뿐이면 사용량, 키·카탈로그 문제면 설정 (T-207)', async () => {
    const busy = await provider(['m1', 'm2'], [() => reply('{}', { status: 429 }), () => reply('{}', { status: 429 })])
      .answer({ context: 'c', question: 'q' })
      .then(() => null, (e: unknown) => e);
    const noKeys = await provider(['m1'], [() => failed(503, { error: { code: 'no_providers_configured' } })])
      .answer({ context: 'c', question: 'q' })
      .then(() => null, (e: unknown) => e);
    const pending = await provider(['m1'], [], { apiKey: () => '' })
      .answer({ context: 'c', question: 'q' })
      .then(() => null, (e: unknown) => e);
    expect([busy, noKeys, pending].map((e) => (e as { getStatus?: () => number }).getStatus?.())).toEqual([503, 503, 503]);
    expect([busy, noKeys, pending].map((e) => unavailableKind((e as Error).message))).toEqual(['busy', 'setup', 'setup']);
  });
});

describe('502 의 뜻과 앞단 응답 — 형식 미달로 끝났는가, 그 밖의 실패인가 (T-207 ⑤ 계약)', () => {
  it('서버가 낼 수 있는 502 문구 가운데 모델이 칸을 못 채운 것(형식 미달·길이 제한·JSON 아님)만 형식 미달로 끝남으로 센다 (T-207)', () => {
    const expected: Record<string, string> = {
      [ASK_FORMAT_FAILED]: 'format_failed',
      'AI 답이 너무 길어 끊겼습니다. 질문을 좁혀 다시 물어 주세요.': 'format_failed',
      'AI 답을 읽지 못했습니다. 잠시 후 다시 물어 주세요.': 'format_failed',
      'AI 답변을 받지 못했습니다. 잠시 후 다시 물어 주세요.': 'error',
      '모의 AI 호출 실패': 'error',
    };
    const found = [...new Set([...serverMessages('BadGatewayException'), ...serverMessages('AskBadResponseError')])];
    expect(found.sort()).toEqual(Object.keys(expected).sort());
    for (const m of found) expect(summarize({ q: { id: 'Q' }, round: 1, status: 502, body: { message: m }, ms: 1 }).outcome, m).toBe(expected[m]);
  });

  it('제공사가 모두 형식을 못 채우면 실제로 낸 502 가 형식 미달로, 모두 연결에 실패하면 그 밖의 실패로 읽힌다 (T-207)', async () => {
    const fmt = await provider(['m1', 'm2'], [() => reply('JSON 아님', { routed: 'google/m1' }), () => reply('{"ok":false}', { routed: 'google/m2' })])
      .answer({ context: 'c', question: 'q' }, undefined, (raw) => (raw as { ok?: boolean }).ok === true)
      .then(() => null, (e: unknown) => e);
    const down = await provider(['m1'], [() => reply('{}', { status: 500 })])
      .answer({ context: 'c', question: 'q' })
      .then(() => null, (e: unknown) => e);
    const outcome = (e: unknown) => summarize({ q: { id: 'Q' }, round: 1, status: (e as { getStatus: () => number }).getStatus(), body: { message: (e as Error).message }, ms: 1 }).outcome;
    expect([fmt, down].map((e) => (e as { getStatus: () => number }).getStatus())).toEqual([502, 502]);
    expect([outcome(fmt), outcome(down)]).toEqual(['format_failed', 'error']);
  });

  it('앞단이 낸 JSON 아닌 503 은 공용 클라이언트가 붙인 문구로 잠시 뒤 풀릴 수 있는 쪽(busy)에 든다 (T-207)', async () => {
    const api = createClient({ base: 'http://x/api', fetchImpl: () => Promise.resolve(new Response('<html>503 Service Temporarily Unavailable</html>', { status: 503 })), paceMs: 0 });
    const e = await api.post('/ask', { question: 'q' }).then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(unavailableKind((e as { body: { message: string } }).body.message)).toBe('busy');
  });
});
