import { MutationObserver, QueryClient, QueryObserver } from '@tanstack/react-query';
import type { Mock } from 'vitest';
import client from '../apps/web/src/api/client';
import type { BulkConfirmResult, BulkPreview, PolicySuggestResult, SuggestedLinkRow } from '../apps/web/src/api/lawLinkFind';
import { lawLinkFindMessages } from '../apps/web/src/i18n/messages.lawLinkFind';
import { bulkConfirmMutation, bulkPreviewMutation, findModalModel, policyScanQuery, suggestedListQuery } from '../apps/web/src/lib/lawLinkFindFlow';

/*
 * 규정 전체 찾기 창의 흐름을 재는 도구 (T-166 검토 반영) — 가짜 서버와 '창 흉내'.
 *
 * 쓰는 시험 파일이 `vi.mock('../apps/web/src/api/client', …)` 로 서버 호출을 가짜로 바꿔 두어야 한다(여기서 가져오는 client 가 그 가짜다).
 * 조회 저장소(QueryClient)와 관찰자(QueryObserver·MutationObserver)는 진짜를 쓴다 — 창이 쓰는 것과 같은 설정으로 건다.
 */
export const api = client as unknown as { get: Mock; post: Mock };
export const ko = lawLinkFindMessages.ko;
const t = (key: string, vars?: Record<string, string | number>) => (ko[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? `{${name}}`));
export const noop = () => undefined;
export const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
/** 요청의 답과 그 뒤처리(무효화·다시 받기)가 끝나기를 기다린다 */
export const flush = async () => {
  for (let i = 0; i < 6; i++) await wait();
};

export const SCAN = '/law-links/suggest-policy';
export const LIST = '/law-links/suggested';
export const PREVIEW = '/law-links/confirm-bulk/preview';
export const CONFIRM = '/law-links/confirm-bulk';

export const row = (over: Partial<SuggestedLinkRow> = {}): SuggestedLinkRow => ({
  id: 'x',
  articleId: 'A1',
  articleLabel: '제1조(목적)',
  articleOrder: 1,
  lawId: 'LAW1',
  lawName: '근로기준법',
  lawArticleId: 'LA60',
  lawArticleLabel: '제60조',
  evidenceText: '「근로기준법」 제60조에 따라',
  relationType: 'citation',
  scope: null,
  confidence: 0.9,
  suggestSource: 'pattern',
  suggestDetail: { rule: 'article', via: 'name', explicit: true },
  explicit: true,
  isNew: false,
  ...over,
});
/** 명시 인용이 아닌 줄 — 한꺼번에 확정할 수 없다 */
export const loose = row({ id: 'n', explicit: false, suggestDetail: { rule: 'article', via: 'same', explicit: false } });
/** 찾기 응답 — 명시 인용 둘(x 는 새 추천, y)과 명시 인용이 아닌 줄 하나(n) */
export const scanResult = (over: Partial<PolicySuggestResult> = {}): PolicySuggestResult => ({
  policyId: 'P1',
  articles: 12,
  created: 1,
  scanned: 4,
  mentions: 0,
  unregistered: [],
  suggestions: [row({ id: 'x', isNew: true }), row({ id: 'y', lawArticleLabel: '제61조' }), loose],
  truncated: false,
  ...over,
});
const NONE_SKIPPED = { notExplicit: 0, notSuggested: 0, notFound: 0 };
export const previewOf = (over: Partial<BulkPreview> = {}): BulkPreview => ({ confirmable: 2, skipped: 0, skippedDetail: NONE_SKIPPED, candidates: 1, ...over });
export const resultOf = (over: Partial<BulkConfirmResult> = {}): BulkConfirmResult => ({ confirmed: 2, skipped: 0, skippedDetail: NONE_SKIPPED, candidates: 1, failed: false, ...over });
/** 서버가 사람에게 쓴 글로 거절한 것 */
export const refusal = (message: string, status = 500) => Object.assign(new Error(message), { response: { status, data: { message } } });
/** 답을 붙잡아 두었다가 푼다 — 요청이 가 있는 동안의 화면을 본다 */
export function held() {
  let release!: (value: unknown) => void;
  let fail!: (reason: Error) => void;
  const promise = new Promise<unknown>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { promise, release, fail };
}

type Replies = { scan: () => unknown; list: () => unknown; preview: () => unknown; confirm: () => unknown };
const defaults = (): Replies => ({ scan: () => scanResult(), list: () => ({ suggestions: [] }), preview: () => previewOf(), confirm: () => resultOf() });
/** 가짜 서버가 경로마다 줄 답 — 시험이 바꿔 끼운다. 거절된 약속(Promise.reject)을 돌려주면 실패한 요청이다 */
export const server: Replies = defaults();
const reply = (make: (() => unknown) | undefined, path: string) =>
  new Promise((resolve) => resolve(make ? make() : Promise.reject(new Error(`가짜 서버가 모르는 경로: ${path}`)))).then((data) => ({ data }));
/** 가짜 서버를 처음 상태로 — 시험마다 먼저 부른다 */
export function startServer(): void {
  Object.assign(server, defaults());
  api.post.mockReset().mockImplementation((path: string) => reply({ [SCAN]: () => server.scan(), [PREVIEW]: () => server.preview(), [CONFIRM]: () => server.confirm() }[path], path));
  api.get.mockReset().mockImplementation((path: string) => reply({ [LIST]: () => server.list() }[path], path));
}
/** 그 경로로 나간 요청들 — [경로, 보낸 값] */
export const posts = (path: string) => api.post.mock.calls.filter(([p]) => p === path);
export const gets = (path: string) => api.get.mock.calls.filter(([p]) => p === path);

/** 앱의 조회 저장소처럼 실패하면 한 번 더 보내는 것이 기본값이다(lib/queryClient.ts) — 다시 보내는 사이만 줄였다 */
export const appLike = () => new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 1, staleTime: 30_000 } } });

let openSeq = 0;
/**
 * 창이 하는 일을 흉내 낸다 — `PolicyLawFindModal` 과 같은 설정으로 조회 둘·요청 둘을 걸고, 상태 셋을 들고, 흐름(`findModalModel`)에 넘긴다.
 * `model()` 은 그 순간 창이 그릴 것이다(창이 다시 그릴 때마다 흐름을 다시 부르는 것과 같다).
 */
export function openWindow(qc: QueryClient, props: { onClose?: () => void; onOpenArticle?: (articleId: string) => void } = {}) {
  const state = { unchecked: new Set<string>() as ReadonlySet<string>, batch: null as string[] | null, registerName: null as string | null };
  const scan = new QueryObserver(qc, policyScanQuery(qc, 'P1', ++openSeq));
  const list = new QueryObserver(qc, suggestedListQuery('P1', false));
  const preview = new MutationObserver(qc, bulkPreviewMutation());
  const confirm = new MutationObserver(qc, bulkConfirmMutation(qc));
  // 창은 다시 그릴 때마다 목록 조회의 설정을 새로 건다 — 찾기 결과를 받았는지에 따라 켜진다
  const rewire = () => list.setOptions(suggestedListQuery('P1', scan.getCurrentResult().data !== undefined));
  const stops = [scan.subscribe(rewire), list.subscribe(noop), preview.subscribe(noop), confirm.subscribe(noop)];
  const model = () => {
    rewire();
    return findModalModel({
      qc,
      policyId: 'P1',
      policyTitle: 'HR-01 취업규칙',
      t,
      scan: scan.getCurrentResult(),
      list: list.getCurrentResult(),
      // useMutation 이 주는 mutate 처럼 실패를 삼킨다 — 실패는 상태로 읽는다
      preview: { ...preview.getCurrentResult(), mutate: (ids) => void preview.mutate(ids).catch(noop) },
      confirm: { ...confirm.getCurrentResult(), mutate: (ids) => void confirm.mutate(ids).catch(noop) },
      unchecked: state.unchecked,
      setUnchecked: (update) => {
        state.unchecked = update(state.unchecked);
      },
      batch: state.batch,
      setBatch: (ids) => {
        state.batch = ids;
      },
      registerName: state.registerName,
      setRegisterName: (name) => {
        state.registerName = name;
      },
      onClose: props.onClose ?? noop,
      onOpenArticle: props.onOpenArticle,
    });
  };
  return { qc, state, model, unmount: () => stops.forEach((stop) => stop()) };
}
export type FindWindow = ReturnType<typeof openWindow>;

/** 찾기 결과까지 받은 창 */
export async function opened(props: Parameters<typeof openWindow>[1] = {}): Promise<FindWindow> {
  const w = openWindow(appLike(), props);
  await flush();
  return w;
}
/** 창이 보이는 추천 줄의 id — 찾는 중·실패면 그 상태 이름 */
export const shownIds = (w: FindWindow) => {
  const { view } = w.model().view;
  return view.status === 'ready' ? view.rows.map((r) => r.id) : view.status;
};
