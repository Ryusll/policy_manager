import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ASK_CHECK_SETUP, AskOfflistError, askFailureText, logTried } from '../apps/api/src/ask/ask-failure';
import { guardProvider, type AiQaState } from '../apps/api/src/ask/ask-notice';
import { OpenAiCompatAskProvider } from '../apps/api/src/ask/ask-openai-compat';

/**
 * T-208 검토 반영 — 무료 제공사가 아무것도 보내지 않고 끝낸 실패(통합 키 없음, 허용 밖 제공사 뒤 10분 점검)는 'AI 를
 * 불렀다'로 세지 않아 한도에서 돌려준다(API명세 POST /ask 한도 규칙). 허용 밖 제공사가 답했으면 질문 기록에 답한 곳을 남긴다.
 */

const okReply = (routed: string | null) => {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (routed !== null) headers.set('x-routed-via', routed);
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"keys":[]}' } }] }), { status: 200, headers });
};

function freeProvider(opts: { key?: string; routed?: string | null; now?: () => number } = {}) {
  const fetchImpl = vi.fn(() => Promise.resolve(okReply(opts.routed === undefined ? 'google/gemini-3.8-flash' : opts.routed)));
  const provider = new OpenAiCompatAskProvider({
    baseUrl: 'http://freellmapi:3001/v1',
    apiKey: () => opts.key ?? 'unified-key',
    models: ['gemini-3.8-flash'],
    allowedPlatforms: ['google', 'groq'],
    fetchImpl,
    now: opts.now,
  });
  return { provider, fetchImpl };
}

const input = { toc: 'K1 | 인사규정 | 제1조(목적)', question: '연차는?' };
const state = (s: AiQaState) => () => Promise.resolve(s);

afterEach(() => vi.restoreAllMocks());

describe('보내기 전에 끝난 무료 제공사 실패는 AI 를 부른 것으로 세지 않는다 (T-208 검토)', () => {
  it('통합 키가 없으면 보내지 않고 503 — 가드는 불렀다고 세지 않는다 (T-208)', async () => {
    const { provider, fetchImpl } = freeProvider({ key: '' });
    const guard = guardProvider(provider, state('on'));
    const err = await guard.provider.select(input).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as Error).message).toContain('키)이 아직 준비되지 않았습니다');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(guard.called()).toBe(false);
  });

  it('허용 밖 제공사가 답한 뒤 10분 동안은 보내지 않고, 그 질문도 세지 않는다 — 10분이 지나면 다시 보낸다 (T-208)', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    let t = 0;
    const { provider, fetchImpl } = freeProvider({ routed: 'openrouter/some-model', now: () => t });
    const first = guardProvider(provider, state('on'));
    const offlist = await first.provider.select(input).then(() => null, (e: unknown) => e);
    expect(offlist).toBeInstanceOf(AskOfflistError);
    expect((offlist as AskOfflistError).servedBy).toBe('openrouter/some-model');
    expect(first.called()).toBe(true); // 이 질문은 실제로 나갔다

    t = 60_000;
    const blocked = guardProvider(provider, state('on'));
    const err = await blocked.provider.answer({ context: '[R1] 제1조', question: '연차는?' }).then(() => null, (e: unknown) => e);
    expect((err as Error).message).toBe(ASK_CHECK_SETUP);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(blocked.called()).toBe(false);

    t = 10 * 60_000 + 1;
    const later = guardProvider(provider, state('on'));
    await later.provider.select(input).catch(() => undefined);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(later.called()).toBe(true);
  });

  it('회사가 꺼져 있으면 키 상태보다 먼저 그 까닭(403)을 알린다 — 역시 세지 않는다 (T-208)', async () => {
    const { provider } = freeProvider({ key: '' });
    const guard = guardProvider(provider, state('off'));
    const err = await guard.provider.select(input).then(() => null, (e: unknown) => e);
    expect((err as HttpException).getStatus()).toBe(403);
    expect(guard.called()).toBe(false);
  });
});

describe('허용 밖 제공사가 답했으면 질문 기록에 답한 곳을 남긴다 (T-208 검토)', () => {
  it('실패 칸은 "offlist:<답한 곳> — 문구", 표시가 없으면 "표시 없음" — 화면 문구는 점검 안내 그대로 (T-208)', () => {
    expect(askFailureText(new AskOfflistError('openrouter/x'))).toBe(`offlist:openrouter/x — ${ASK_CHECK_SETUP}`);
    expect(askFailureText(new AskOfflistError(''))).toBe(`offlist:표시 없음 — ${ASK_CHECK_SETUP}`);
    expect(new AskOfflistError('openrouter/x').getResponse()).toMatchObject({ message: ASK_CHECK_SETUP, statusCode: 503 });
  });

  it('다른 실패는 문구 그대로, 500자까지 (T-208)', () => {
    expect(askFailureText(new ServiceUnavailableException('잠시 후'))).toBe('잠시 후');
    expect(askFailureText(new Error('가'.repeat(600)))).toHaveLength(500);
    expect(askFailureText('문자열 오류')).toBe('문자열 오류');
  });

  it('답한 곳 표시가 없는 응답도 허용 밖으로 막고 그렇게 남긴다 (T-208)', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { provider } = freeProvider({ routed: null });
    const err = await provider.select(input).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(AskOfflistError);
    expect(askFailureText(err)).toBe(`offlist:표시 없음 — ${ASK_CHECK_SETUP}`);
  });
});

const reply = (content: string, o: { routed?: string; status?: number; finish?: string; tokens?: number } = {}) => {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (o.routed) headers.set('x-routed-via', o.routed);
  const body = { choices: [{ finish_reason: o.finish ?? 'stop', message: { content } }], usage: { prompt_tokens: o.tokens ?? 0, completion_tokens: 1 } };
  return new Response(JSON.stringify(body), { status: o.status ?? 200, headers });
};
const twoModels = (fetchImpl: (url: string, init: { body: string }) => Promise<Response>) =>
  new OpenAiCompatAskProvider({ baseUrl: 'http://x/v1', apiKey: () => 'k', models: ['m1', 'm2'], allowedPlatforms: ['google'], fetchImpl: fetchImpl as unknown as typeof fetch });
const answerInput = { context: '[R1] 제1조', question: '연차는?' };

describe('점검 차단과 답한 곳 확인의 빈틈 (T-208 마지막 검토)', () => {
  it('다른 질문이 허용 밖 제공사를 만나 막은 뒤에는 도는 중인 질문도 다음 모델로 보내지 않는다 (T-208)', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const calls: string[] = [];
    const provider: OpenAiCompatAskProvider = twoModels(async (_url, init) => {
      const { model, messages } = JSON.parse(init.body) as { model: string; messages: { content: string }[] };
      const who = messages[1].content.includes('A질문') ? 'A' : 'B';
      calls.push(`${who}:${model}`);
      if (who === 'A') return reply('{"keys":[]}', { routed: 'openrouter/x' });
      // B 의 첫 모델이 한도에 걸리는 사이 A 가 허용 밖 제공사를 만나 막는다
      await provider.select({ toc: 't', question: 'A질문' }).catch(() => undefined);
      return reply('{}', { status: 429, routed: 'google/m1' });
    });
    const err = await provider.select({ toc: 't', question: 'B질문' }, () => Promise.resolve()).then(() => null, (e: unknown) => e);
    expect((err as Error).message).toBe(ASK_CHECK_SETUP);
    expect(calls).toEqual(['B:m1', 'A:m1']);
    expect((err as { usage?: { tried?: string[] } }).usage?.tried).toEqual(['select m1 한도']);
  });

  it('오류 응답에 실린 답한 곳이 허용 밖이어도 멈춘다 — 다음 모델로 넘어가지 않는다 (T-208)', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const fetchImpl = vi.fn(() => Promise.resolve(reply('{}', { status: 429, routed: 'kilo/qwen3.8-27b' })));
    const err = await twoModels(fetchImpl).answer(answerInput).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(AskOfflistError);
    expect((err as AskOfflistError).servedBy).toBe('kilo/qwen3.8-27b');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('답한 곳 헤더가 여러 값이면 하나라도 허용 밖일 때 멈춘다 (T-208)', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    // 허용 밖 값이 앞에 오든 뒤에 오든 — 마지막 값만 보면 앞의 값으로 나간 것을 놓친다
    for (const routed of ['google/m1, kilo/m1', 'kilo/m1, google/m1']) {
      const fetchImpl = vi.fn(() => Promise.resolve(reply('{"keys":[]}', { routed })));
      const err = await twoModels(fetchImpl).select(input).then(() => null, (e: unknown) => e);
      expect(err, routed).toBeInstanceOf(AskOfflistError);
    }
  });
});

describe('실패에도 그때까지의 사용량과 넘어간 시도를 싣는다 — 질문 기록 토큰 합과 실측 로그 (T-207 ⑤·T-208 마지막 검토)', () => {
  const sequence = (...replies: (() => Response)[]) => {
    let i = 0;
    return vi.fn(() => Promise.resolve(replies[Math.min(i++, replies.length - 1)]()));
  };

  it('거절 뒤 서버 오류로 끝나도 앞 시도의 토큰과 넘어간 시도가 실린다 (T-208)', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const fetchImpl = sequence(() => reply('', { routed: 'google/m1', finish: 'content_filter', tokens: 700 }), () => reply('{}', { status: 500 }));
    const err = await twoModels(fetchImpl).answer(answerInput).then(() => null, (e: unknown) => e);
    expect((err as Error).message).toBe('AI 답변을 받지 못했습니다. 잠시 후 다시 물어 주세요.');
    expect((err as { usage?: { inputTokens: number; tried?: string[] } }).usage).toMatchObject({ inputTokens: 700, tried: ['answer m1 거절', 'answer m2 HTTP 500'] });
  });

  it('형식 미달 뒤 허용 밖 제공사가 답하면 그 실패에도 앞 토큰이 실린다 (T-208)', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const fetchImpl = sequence(() => reply('{"answerable":true}', { routed: 'google/m1', tokens: 500 }), () => reply('{}', { routed: 'kilo/m2' }));
    const err = await twoModels(fetchImpl).answer(answerInput, undefined, () => false).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(AskOfflistError);
    expect((err as AskOfflistError).usage).toMatchObject({ inputTokens: 500, tried: ['answer m1 형식 미달', 'answer m2 허용 밖 제공사'] });
  });

  it('다음 모델에서 받으면 넘어간 시도를 사용량에 싣고, 질문 기록 id 와 함께 로그에 남긴다 (T-207)', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    let n = 0;
    const fetchImpl = sequence(() => reply('{"answerable":true}', { routed: 'google/m1', tokens: 300 }), () => reply('{"answerable":true}', { routed: 'google/m2', tokens: 200 }));
    const res = await twoModels(fetchImpl).answer(answerInput, undefined, () => n++ > 0);
    expect(res.usage).toMatchObject({ model: 'google/m2', inputTokens: 500, tried: ['answer m1 형식 미달'] });
    const lines: string[] = [];
    logTried({ log: (m) => lines.push(m) }, 'rec-1', [{ model: 'google/m1', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 }, res.usage]);
    logTried({ log: (m) => lines.push(m) }, 'rec-2', [{ model: 'google/m1', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 }]);
    expect(lines).toEqual(['질문 기록 rec-1 — 넘어간 시도: answer m1 형식 미달', '질문 기록 rec-2 — 넘어간 시도: 없음']);
  });

  it('허용 밖 제공사·목록 밖 모델의 답은 버려도 처리된 호출이라 그 토큰은 센다 (T-208 검토)', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const offlist = await twoModels(sequence(() => reply('{}', { routed: 'kilo/m1', tokens: 400 })))
      .answer(answerInput)
      .then(() => null, (e: unknown) => e);
    expect(offlist).toBeInstanceOf(AskOfflistError);
    expect((offlist as AskOfflistError).usage).toMatchObject({ inputTokens: 400, tried: ['answer m1 허용 밖 제공사'] });
    // 목록 밖 모델이 답했으면 그 답만 버리고 다음 모델로 — 버린 호출의 토큰도 합에 든다
    const fetchImpl = sequence(() => reply('{}', { routed: 'google/m9', tokens: 300 }), () => reply('{"answerable":true}', { routed: 'google/m2', tokens: 200 }));
    const res = await twoModels(fetchImpl).answer(answerInput, undefined, () => true);
    expect(res.usage).toMatchObject({ model: 'google/m2', inputTokens: 500 });
    expect(res.usage.tried).toEqual([expect.stringMatching(/^answer m1 목록 밖 모델/)]);
  });
});
