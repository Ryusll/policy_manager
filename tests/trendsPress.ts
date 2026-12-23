import { vi, type Mock } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MemoEdit } from '../apps/web/src/lib/trendsWrite';
import type { KeywordsPanel } from '../apps/web/src/hooks/useTrendsLocal';

/**
 * 입법 동향 화면의 '누르기' 시험 도구(T-243) — tests/trendsWiring*.test.ts 가 쓴다.
 *
 * 이 저장소의 단위 시험은 DOM 없이 화면을 한 번 그린다(renderToStaticMarkup). 그래서 버튼이 무엇을 보내는지, 보낸 뒤 무엇을
 * 다시 읽는지는 잴 수 없었다. 이 도구는 그린 요소의 속성을 기록해 두고(JSX 를 만드는 함수를 감싼다) 시험이 그 `onClick`·
 * `onChange`·`onSubmit` 을 직접 부르게 한다. 불린 뒤의 일은 진짜 코드가 한다 — 화면 조각의 `useMutation`·`useQuery` 와
 * api/regulatory 가 그대로 돌고, 맨 끝의 HTTP 클라이언트(api/client)만 가짜다.
 *
 * 한 번 그린 화면은 다시 그려지지 않는다. 그래서 다시 그려져야 보이는 것은 끼워 넣어 본다:
 * - 화면 안 상태(메모 편집 칸, 키워드 입력, 키워드 구역): hooks/useTrendsLocal 을 바꿔 끼워 값을 정하고, 바꾸는 함수를 지켜본다
 * - 요청을 기다리는 중: `waiting(이름, 보낸 값)` 으로 그 이름(mutationKey)의 요청을 기다리는 중으로 그린다
 * - 그린 뒤의 effect: 기록해 두었다가 시험이 돌린다(서버 그리기는 effect 를 돌리지 않는다)
 * - 주소 쿼리: `route(쿼리)` 로 정하고 바꾸는 함수를 지켜본다(그린 뒤의 이동은 라우터가 받지 않는다)
 */

export type Drawn = { type: unknown; props: Record<string, any> };

const box = vi.hoisted(() => ({
  seen: [] as { type: unknown; props: Record<string, any> }[],
  effects: [] as (() => unknown)[],
  queries: [] as Record<string, any>[],
  toasts: [] as unknown[][],
  http: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  pending: new Map<string, unknown>(),
  local: {
    memo: { open: false, text: '' },
    setMemo: vi.fn(),
    draft: '',
    setDraft: vi.fn(),
    panel: { open: false, focus: 0 },
    setPanel: vi.fn(),
  },
  search: null as { query: string; set: Mock } | null,
}));

vi.mock('react/jsx-runtime', async (importOriginal) => {
  const real = await importOriginal<Record<string, (type: unknown, props: Record<string, any>, ...rest: unknown[]) => unknown>>();
  const recorded =
    (name: string) =>
    (type: unknown, props: Record<string, any>, ...rest: unknown[]) => {
      box.seen.push({ type, props });
      return real[name](type, props, ...rest);
    };
  return { ...real, jsx: recorded('jsx'), jsxs: recorded('jsxs') };
});

vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const real = await importOriginal<Record<string, (type: unknown, props: Record<string, any>, ...rest: unknown[]) => unknown>>();
  return {
    ...real,
    jsxDEV: (type: unknown, props: Record<string, any>, ...rest: unknown[]) => {
      box.seen.push({ type, props });
      return real.jsxDEV(type, props, ...rest);
    },
  };
});

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>();
  const useEffect: typeof real.useEffect = (effect, deps) => {
    box.effects.push(effect);
    return real.useEffect(effect, deps);
  };
  return { ...real, useEffect };
});

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const real = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...real,
    useQuery: (options: Record<string, any>) => {
      box.queries.push(options);
      return real.useQuery(options as Parameters<typeof real.useQuery>[0]);
    },
    useMutation: (options: Record<string, any>) => {
      const result = real.useMutation(options);
      const key = JSON.stringify(options.mutationKey ?? null);
      return box.pending.has(key) ? { ...result, isPending: true, isIdle: false, status: 'pending', variables: box.pending.get(key) } : result;
    },
  };
});

vi.mock('react-router-dom', async (importOriginal) => {
  const real = await importOriginal<typeof import('react-router-dom')>();
  return { ...real, useSearchParams: () => (box.search ? [new URLSearchParams(box.search.query), box.search.set] : real.useSearchParams()) };
});

vi.mock('../apps/web/src/api/client', () => ({ default: box.http }));

vi.mock('../apps/web/src/stores/toastStore', () => ({
  toast: (...args: unknown[]) => {
    box.toasts.push(args);
  },
}));

vi.mock('../apps/web/src/hooks/useTrendsLocal', () => ({
  useMemoEdit: () => [box.local.memo, box.local.setMemo],
  useKeywordDraft: () => [box.local.draft, box.local.setDraft],
  useKeywordsPanel: () => [box.local.panel, box.local.setPanel],
}));

/** 가짜 HTTP 클라이언트 — 시험이 `http.patch.mockResolvedValue(...)` 로 답을 정하고 무엇이 불렸는지 본다 */
export const http = box.http;
/** 뜬 알림 — `[문구, 색, 시간]` */
export const toasts = box.toasts;
/** 화면 안 상태를 바꾸는 함수들 — 무엇으로 불렸는지 본다 */
export const local = box.local;

/** 시험마다 처음 상태로 — `beforeEach(resetPress)` */
export function resetPress() {
  box.seen.length = 0;
  box.effects.length = 0;
  box.queries.length = 0;
  box.toasts.length = 0;
  box.pending.clear();
  box.search = null;
  for (const fn of Object.values(box.http)) fn.mockReset();
  box.local.memo = { open: false, text: '' };
  box.local.draft = '';
  box.local.panel = { open: false, focus: 0 };
  box.local.setMemo.mockReset();
  box.local.setDraft.mockReset();
  box.local.setPanel.mockReset();
}

/** 메모 편집 칸을 이 상태로 그린다 */
export const memoEdit = (edit: MemoEdit) => void (box.local.memo = edit);
/** 키워드 입력 칸에 이 글이 쓰여 있는 것으로 그린다 */
export const keywordDraft = (text: string) => void (box.local.draft = text);
/** 키워드 구역을 이 상태로 그린다 */
export const keywordsPanel = (panel: KeywordsPanel) => void (box.local.panel = panel);
/** 그 이름(mutationKey)의 요청을 기다리는 중으로 그린다 — `variables` 는 보낸 값 */
export const waiting = (mutationKey: readonly unknown[], variables?: unknown) => void box.pending.set(JSON.stringify(mutationKey), variables);

/** 주소 쿼리를 정하고, 바꾸는 함수(setSearchParams)를 돌려준다 */
export function route(query: string): Mock {
  box.search = { query, set: vi.fn() };
  return box.search.set;
}

/** 답 만들기 — axios 의 응답·오류 모양 */
export const ok = <T>(data: T, status = 200) => Promise.resolve({ data, status });
export const refused = (status: number, data?: unknown) => Promise.reject(Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, response: { status, data } }));

export type Screen = {
  html: string;
  qc: QueryClient;
  /** 이번에 그린 요소들 */
  seen: Drawn[];
  /** 이번에 등록된 effect — `runEffects` 로 돌린다 */
  effects: (() => unknown)[];
  /** 이번에 쓰인 조회 옵션(useQuery) */
  queries: Record<string, any>[];
  /** `invalidateQueries` 를 지켜본다 */
  invalidate: Mock;
};

/** 화면 조각을 주소·조회 캐시와 함께 그리고, 누를 수 있게 요소를 기록한다 */
export function draw(el: ReactElement, opts: { path?: string; seed?: (qc: QueryClient) => void } = {}): Screen {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  opts.seed?.(qc);
  const invalidate = vi.spyOn(qc, 'invalidateQueries') as unknown as Mock;
  const from = { seen: box.seen.length, effects: box.effects.length, queries: box.queries.length };
  const html = renderToStaticMarkup(
    createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: [opts.path ?? '/trends'] }, el)),
  );
  return { html, qc, invalidate, seen: box.seen.slice(from.seen), effects: box.effects.slice(from.effects), queries: box.queries.slice(from.queries) };
}

/** 그 data-testid 를 단 요소들(HTML 태그만 — 그 속성을 넘겨받은 컴포넌트는 뺀다) */
export const all = (screen: Screen, testId: string): Drawn[] => screen.seen.filter((e) => typeof e.type === 'string' && e.props['data-testid'] === testId);

/** 조건에 맞는 요소 하나 — 없으면 시험이 멈춘다 */
export function one(screen: Screen, match: string | ((e: Drawn) => boolean), nth = 0): Drawn {
  const found = typeof match === 'string' ? all(screen, match) : screen.seen.filter((e) => typeof e.type === 'string' && match(e));
  if (!found[nth]) throw new Error(`그린 화면에 없는 요소: ${typeof match === 'string' ? match : String(match)} [${nth}] (찾은 수 ${found.length})`);
  return found[nth];
}

/** 누른다 — 잠긴(disabled) 버튼은 브라우저처럼 아무 일도 하지 않고 false */
export function press(screen: Screen, match: string | ((e: Drawn) => boolean), nth = 0): boolean {
  const el = one(screen, match, nth);
  if (el.props.disabled) return false;
  el.props.onClick({ preventDefault: () => undefined });
  return true;
}

/** 값을 고르거나 쓴다(select·input·textarea) — 잠겨 있으면 false */
export function choose(screen: Screen, match: string | ((e: Drawn) => boolean), value: string, nth = 0): boolean {
  const el = one(screen, match, nth);
  if (el.props.disabled || el.props.readOnly) return false;
  el.props.onChange({ target: { value } });
  return true;
}

/** 폼을 낸다(Enter·제출 버튼) */
export function submit(screen: Screen, testId: string): void {
  one(screen, testId).props.onSubmit({ preventDefault: () => undefined });
}

/** 그린 뒤의 effect 를 돌린다 */
export const runEffects = (screen: Screen) => screen.effects.forEach((effect) => void effect());

/** 그 조회 키로 쓰인 조회 옵션 */
export function queryOf(screen: Screen, key: readonly unknown[]): Record<string, any> {
  const found = screen.queries.find((q) => JSON.stringify(q.queryKey) === JSON.stringify(key));
  if (!found) throw new Error(`쓰이지 않은 조회 키: ${JSON.stringify(key)}`);
  return found;
}

/** 나중에 답하는 약속 — 요청·다시 읽기가 끝나기 전의 화면을 볼 때 */
export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * 이 화면이 낸 쓰기 요청들의 상태(TanStack 의 mutation 기록). 요청을 내지 않았는지는 이것이 비었는지로 본다 —
 * HTTP 호출은 누른 뒤 한 박자 늦게 나가므로, 누른 직후에 "불리지 않았다"고 견주면 늘 통과한다
 */
export const mutationStates = (screen: Screen) =>
  screen.qc
    .getMutationCache()
    .getAll()
    .map((m) => m.state.status);
