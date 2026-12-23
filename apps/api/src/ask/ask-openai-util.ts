import type { AiUsage } from './ask-provider';

/**
 * 무료 제공사 묶음(freellmapi) 호출의 설정·시도 타입, 순수 도우미와 기본 허용 목록 — VEDA T-208, ADR-0028. DB·네트워크를
 * 부르지 않는다. 호출은 `ask-openai-compat.ts`.
 */

export interface OpenAiCompatConfig {
  /** `/v1` 까지(끝의 `/` 없이) */
  baseUrl: string;
  /** 부를 때마다 읽는다 — 통합 키 파일이 api 보다 늦게 생겨도 다시 띄우지 않고 쓰게 */
  apiKey: () => string;
  models: string[];
  /** 허용 제공사 — null 이면 `X-Routed-Via` 를 보지 않는다(제공사를 알려 주지 않는 일반 OpenAI 호환 주소) */
  allowedPlatforms: string[] | null;
  timeoutMs?: { select: number; answer: number };
  /** 한 단계 안에서 모델을 바꿔 가며 쓰는 시간 상한 — 웹 서버의 질문 대기(180초) 안에 두 단계가 끝나게 */
  budgetMs?: { select: number; answer: number };
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export type Step = 'select' | 'answer';
export type Tokens = Omit<AiUsage, 'model' | 'tried'>;
export type Attempt =
  | { kind: 'ok'; raw: unknown; tokens: Tokens; servedBy: string }
  | {
      kind: 'auth' | 'offlist' | 'limit' | 'unavailable' | 'error' | 'format' | 'refused' | 'schema-unsupported';
      reason: string;
      tokens?: Tokens;
      servedBy?: string;
    };

/**
 * 답한 곳(`X-Routed-Via: <제공사>/<모델>`) 판정 — 제공사가 허용 밖이거나 표시가 없으면 'offlist'(멈춘다), 모델만 목록 밖이면
 * 그 모델 이름(그 답만 버린다), 문제없으면 null. 헤더가 여러 번 실리면 값이 쉼표로 이어진다 — 하나라도 허용 밖이면 멈추고,
 * 모델은 마지막 값으로 본다(T-208 마지막 검토)
 */
export function routeProblem(servedBy: string, requested: string, allowedPlatforms: string[], models: string[]): 'offlist' | { model: string } | null {
  const values = servedBy.split(',').map((v) => v.trim());
  const platformOf = (v: string) => (v.indexOf('/') > 0 ? v.slice(0, v.indexOf('/')) : '');
  if (values.some((v) => !platformOf(v) || !allowedPlatforms.includes(platformOf(v)))) return 'offlist';
  const last = values[values.length - 1];
  const model = last.slice(last.indexOf('/') + 1);
  const served = baseModel(model);
  return served !== baseModel(requested) && !models.some((m) => baseModel(m) === served) ? { model } : null;
}

/**
 * 기본 허용 모델 — freellmapi 카탈로그 지능 순위 상위(2026-10-19 스냅숏, r25~r41). 바꿀 때는 `AI_QA_MODELS`.
 * freellmapi 의 공통 이름(같은 모델을 여러 제공사가 줄 때 묶는 이름)으로 부른다 — 답한 곳 표시는 제공사 이름
 * (`groq/qwen/qwen3.8-27b`)으로 오므로 마지막 경로 조각끼리 견준다(`baseModel`).
 */
export const FREE_DEFAULT_MODELS = ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'qwen3.8-27b'];

/** 'qwen/qwen3.8-27b'·'@cf/qwen/qwen3.8-27b' → 'qwen3.8-27b' */
export const baseModel = (id: string) => id.split('/').pop()?.trim().toLowerCase() ?? '';

/** 기본 허용 제공사 — 고지 판 2 에 적은 곳(`AI_QA_ALLOWED_PLATFORMS`) */
export const FREE_DEFAULT_PLATFORMS = ['google', 'groq'];

/** 코드 펜스·앞뒤 군말이 붙어 와도 가장 바깥 JSON 객체를 읽는다. 못 읽으면 undefined */
export function parseJsonLoose(text: string): unknown {
  let t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1].trim();
  try {
    return JSON.parse(t);
  } catch {
    // 아래에서 가장 바깥 중괄호만 다시 읽어 본다 — 그래도 안 되면 undefined(형식 미달)로 알린다
  }
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return undefined;
  try {
    return JSON.parse(t.slice(a, b + 1));
  } catch {
    return undefined;
  }
}

export const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** OpenAI 형식 응답 본문의 usage → 토큰(없으면 0) */
export interface UsageBody {
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } };
}
export function tokensOf(body: UsageBody | null | undefined): Tokens {
  const u = body?.usage;
  return { inputTokens: num(u?.prompt_tokens), outputTokens: num(u?.completion_tokens), cacheReadTokens: num(u?.prompt_tokens_details?.cached_tokens) };
}

/** OpenAI 형식 오류 본문의 `error.code` — 없거나 JSON 이 아니면 빈 값 */
export function errorCode(body: string): string {
  const parsed = parseJsonLoose(body) as { error?: { code?: unknown } } | undefined;
  return typeof parsed?.error?.code === 'string' ? parsed.error.code : '';
}
