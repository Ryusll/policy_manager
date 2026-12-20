/**
 * 입법 동향 화면의 거르기 조건 ↔ 주소 쿼리(T-243). 조건을 주소에 두어 대시보드·요약 칸·알림에서 조건이 걸린 채로 들어오고,
 * 새로 고침·뒤로 가기에도 남는다. 기본값은 주소에 적지 않는다(`/trends` 가 기본 화면).
 *
 * 요약 칸을 누르면 `preset` 이 걸린다 — 서버가 요약 숫자와 같은 조건식으로 거르므로 숫자와 목록 건수가 어긋나지 않는다.
 * 그때 서버는 종류·기간을 보지 않는다. 종류나 기간을 고르면 preset 을 푼다(두 조건이 함께 걸린 것처럼 보이지 않게).
 */
import {
  DOCUMENT_DAYS,
  DOCUMENT_PRESETS,
  type DocumentDays,
  type DocumentListParams,
  type DocumentPreset,
  type RegulatoryDocType,
} from '../api/regulatory';
import { presetDocType } from './regulatoryView';

export type TrendsTab = 'items' | 'all';
/** 검토 항목의 상태 거르기 — 확인 전·검토 중 / 검토 완료 / 해당 없음 */
export type ItemsFilterState = 'active' | 'done' | 'dismissed';
export type DocsType = 'all' | RegulatoryDocType;

export type TrendsFilter = {
  tab: TrendsTab;
  state: ItemsFilterState;
  type: DocsType;
  days: DocumentDays;
  /** 제목 검색어 */
  q: string;
  preset: DocumentPreset | null;
  /** 지금 탭의 쪽 번호 */
  page: number;
};

export const TRENDS_PAGE_SIZE = 20;
export const TRENDS_SEARCH_MAX = 100;
export const ITEM_FILTER_STATES: readonly ItemsFilterState[] = ['active', 'done', 'dismissed'];
export const DOCS_TYPES: readonly DocsType[] = ['all', 'bill', 'law'];

export const DEFAULT_TRENDS_FILTER: TrendsFilter = { tab: 'items', state: 'active', type: 'all', days: 30, q: '', preset: null, page: 1 };

const oneOf = <T extends string>(list: readonly T[], value: string | null, fallback: T): T =>
  (list as readonly string[]).includes(value ?? '') ? (value as T) : fallback;

/** 주소 쿼리 → 조건. 모르는 값·깨진 값은 기본값으로 읽는다(남이 준 주소로 화면이 깨지지 않게) */
export function parseTrendsQuery(params: URLSearchParams): TrendsFilter {
  const d = DEFAULT_TRENDS_FILTER;
  const days = Number(params.get('days'));
  const page = Number(params.get('page'));
  const preset = params.get('preset');
  return {
    tab: oneOf(['items', 'all'] as const, params.get('tab'), d.tab),
    state: oneOf(ITEM_FILTER_STATES, params.get('state'), d.state),
    type: oneOf(DOCS_TYPES, params.get('type'), d.type),
    days: (DOCUMENT_DAYS as readonly number[]).includes(days) ? (days as DocumentDays) : d.days,
    q: (params.get('q') ?? '').trim().slice(0, TRENDS_SEARCH_MAX),
    preset: (DOCUMENT_PRESETS as readonly string[]).includes(preset ?? '') ? (preset as DocumentPreset) : null,
    page: Number.isInteger(page) && page >= 1 && page <= 100_000 ? page : 1,
  };
}

/** 조건 → 주소 쿼리(앞의 `?` 없이). 기본값은 뺀다 */
export function trendsQuery(f: TrendsFilter): string {
  const d = DEFAULT_TRENDS_FILTER;
  const out = new URLSearchParams();
  if (f.tab !== d.tab) out.set('tab', f.tab);
  if (f.state !== d.state) out.set('state', f.state);
  if (f.preset) out.set('preset', f.preset);
  if (f.type !== d.type) out.set('type', f.type);
  if (f.days !== d.days) out.set('days', String(f.days));
  if (f.q.trim()) out.set('q', f.q.trim());
  if (f.page > 1) out.set('page', String(f.page));
  return out.toString();
}

/**
 * 조건을 고친다. 쪽 번호를 함께 주지 않으면 첫 쪽으로 — 3쪽에서 조건을 바꾸면 빈 화면이 나온다.
 * 종류·기간을 고르면 요약에서 건 preset 을 푼다
 */
export function patchTrendsFilter(prev: TrendsFilter, patch: Partial<TrendsFilter>): TrendsFilter {
  const next = { ...prev, ...patch, page: patch.page ?? 1 };
  if (patch.preset === undefined && (patch.type !== undefined || patch.days !== undefined)) next.preset = null;
  return next;
}

/** 쪽 번호만 빼고 같은 조건인가 */
const sameList = (a: TrendsFilter, b: TrendsFilter) =>
  a.tab === b.tab && a.state === b.state && a.type === b.type && a.days === b.days && a.q === b.q && a.preset === b.preset;

/**
 * 조건이 이렇게 바뀌었을 때 화면을 목록 자리(탭)로 옮기는가.
 * - 요약에서 고른 조건(preset)이 걸린 전체 동향에 들어왔을 때: 조건이 새로 걸렸거나(대시보드에서 조건이 걸린 채 들어온 첫 화면도),
 *   다른 탭에 있다가 왔거나(주소에 조건이 남아 있다), 같은 칸을 다시 눌렀을 때(`again` — 주소는 그대로이고 이동만 다시 일어났다).
 *   목록이 화면 아래에 있어 옮기지 않으면 눌러도 바뀐 것이 보이지 않는다
 * - 같은 목록에서 쪽만 넘겼을 때
 * 상태·종류·기간·검색어를 바꿀 때는 그 단추 앞에 서 있으므로 옮기지 않는다(조건을 바꿔 쪽이 1로 돌아간 것은 쪽 넘김이 아니다)
 */
export function movesToList(before: TrendsFilter | null, now: TrendsFilter, again = false): boolean {
  if (now.tab === 'all' && now.preset && (before?.preset !== now.preset || before?.tab !== 'all' || again)) return true;
  if (!before || before.page === now.page) return false;
  return sameList(before, now);
}

/** 목록 자리로 옮기기의 기억 — 마지막으로 본 조건과 그때의 이동(location.key), 옮길 일이 남았는가 */
export type ListScrollState = { seen: TrendsFilter | null; wanted: boolean; at?: string };

/**
 * 화면을 그린 뒤 한 걸음 — 옮길 일이 생겼으면 기억해 두고, 목록을 받는 중이 아닐 때 옮긴다(`scroll`).
 * 받는 동안에는 '불러오는 중'으로 화면이 짧아져 탭 자리까지 내려갈 수 없으므로 받은 뒤로 미룬다. 한 번 옮기면 잊는다.
 * `at` 은 이번 이동의 이름(location.key)이다 — 조건은 그대로인데 이름만 바뀌었으면 같은 주소로 다시 들어온 것이다
 */
export function listScrollStep(state: ListScrollState, now: TrendsFilter, fetching: boolean, at?: string): ListScrollState & { scroll: boolean } {
  const again = !!state.seen && at !== state.at && sameList(state.seen, now) && state.seen.page === now.page;
  const wanted = state.wanted || movesToList(state.seen, now, again);
  const scroll = wanted && !fetching;
  return { seen: now, wanted: wanted && !scroll, scroll, at };
}

/** 전체 동향 조회에 보낼 값 — preset 이 걸렸으면 종류·기간은 보내지 않는다(서버가 보지 않는다) */
export function documentsParams(f: TrendsFilter): DocumentListParams {
  const q = f.q.trim();
  const base = { page: f.page, limit: TRENDS_PAGE_SIZE, ...(q ? { q } : {}) };
  if (f.preset) return { ...base, preset: f.preset };
  return { ...base, days: f.days, ...(f.type !== 'all' ? { type: f.type } : {}) };
}

/** 지금 조건이 보는 문서 종류 — 둘 다면 null. 빈 목록의 까닭(수집 전)을 가를 때 쓴다 */
export function filterDocType(f: Pick<TrendsFilter, 'preset' | 'type'>): RegulatoryDocType | null {
  if (f.preset) return presetDocType(f.preset);
  return f.type === 'all' ? null : f.type;
}
