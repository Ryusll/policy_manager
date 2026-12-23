import {
  BULK_CONFIRM_MAX,
  type ArticleSuggestResult,
  type ConfirmMethod,
  type PolicySuggestResult,
  type ScannedVersion,
  type SuggestDetail,
  type SuggestSource,
  type SuggestedLinkRow,
  type SuggestedList,
} from '../api/lawLinkFind';
import type { LawRelationType } from '../api/lawLinks';
import { serverMessage } from './apiError';

/**
 * 법령 인용 찾기 화면의 계산 (T-166, SRS LAW-26) — 규정 전체 찾기 창(`components/law-links/PolicyLawFindModal`)과 조문 패널(`LawLinksPanel`)이 함께 쓴다.
 *
 * 화면 밖 순수 함수로 둔 이유: "무엇을 한꺼번에 확정할 수 있나"와 "확정하면 무엇이 생기나"는 잘못 보이면 사람이 확인하지 않은 연결이
 * 확정된다. 미리 선택·묶기·문구 고르기를 시험으로 묶어 둔다. 문구는 키와 값만 돌려주고 글은 화면이 `t` 로 만든다.
 */

/** 문구 한 줄 — messages 의 키와 채울 값 */
export type Line = { key: string; vars?: Record<string, string | number> };

/** 조문 하나에 걸린 추천 묶음 */
export type SuggestionGroup = { articleId: string; articleLabel: string; articleOrder: number; rows: SuggestedLinkRow[] };

/** 조문별 묶음 — 규정 안 순서대로. 같은 조문 안에서는 서버가 준 순서를 지킨다 */
export function groupSuggestions(rows: SuggestedLinkRow[]): SuggestionGroup[] {
  const byArticle = new Map<string, SuggestionGroup>();
  for (const row of rows) {
    const group = byArticle.get(row.articleId);
    if (group) group.rows.push(row);
    else byArticle.set(row.articleId, { articleId: row.articleId, articleLabel: row.articleLabel, articleOrder: row.articleOrder, rows: [row] });
  }
  return [...byArticle.values()].sort((a, b) => a.articleOrder - b.articleOrder || a.articleLabel.localeCompare(b.articleLabel, 'ko'));
}

/**
 * 한꺼번에 확정할 수 있는 줄 — 서버가 찾을 때 적어 둔 explicit 만 본다. 화면이 근거 문구를 다시 읽어 판정하지 않는다
 * (서버도 저장된 값만 보고 확정하므로, 화면이 넓게 잡으면 고른 줄이 건너뛰어진다)
 */
export const isBulkSelectable = (row: Pick<SuggestedLinkRow, 'explicit'>): boolean => row.explicit === true;

/**
 * 선택된 줄의 id — 명시 인용은 미리 선택돼 있고 사용자가 푼 것(unchecked)만 뺀다. 넘겨받은 순서 그대로.
 * 고른 것이 아니라 푼 것을 기억하는 까닭: 다시 찾아 새로 생긴 명시 인용도 미리 선택되고, 사라진 줄은 저절로 빠진다
 */
export function selectedIds(rows: SuggestedLinkRow[], unchecked: ReadonlySet<string>): string[] {
  return rows.filter((row) => isBulkSelectable(row) && !unchecked.has(row.id)).map((row) => row.id);
}

/** 한 줄을 고르거나 푼다 — 고를 수 없는 줄(명시 인용이 아님)은 그대로 둔다 */
export function toggleUnchecked(unchecked: ReadonlySet<string>, row: Pick<SuggestedLinkRow, 'id' | 'explicit'>): Set<string> {
  const next = new Set(unchecked);
  if (!isBulkSelectable(row)) return next;
  if (next.has(row.id)) next.delete(row.id);
  else next.add(row.id);
  return next;
}

/** '선택 모두 해제' — 고를 수 있는 줄을 모두 푼 것으로 적는다 */
export function uncheckAll(rows: SuggestedLinkRow[]): Set<string> {
  return new Set(rows.filter(isBulkSelectable).map((row) => row.id));
}

/** 한 번에 보낼 묶음 — 서버가 받는 수까지만 앞에서부터. rest 는 다음에 이어서 확정할 수 */
export function bulkBatch(ids: string[], max = BULK_CONFIRM_MAX): { ids: string[]; rest: number } {
  return { ids: ids.slice(0, max), rest: Math.max(0, ids.length - max) };
}

/** 목록 머리의 숫자 — 확정 전 추천, 그 가운데 한꺼번에 확정할 수 있는 것, 지금 고른 것, 이번에 새로 생긴 것 */
export function listCounts(rows: SuggestedLinkRow[], unchecked: ReadonlySet<string>) {
  return {
    total: rows.length,
    explicit: rows.filter(isBulkSelectable).length,
    selected: selectedIds(rows, unchecked).length,
    fresh: rows.filter((row) => row.isNew).length,
  };
}

/**
 * 목록을 다시 받은 뒤에도 '새 추천' 표시를 지킨다 — 확정 전 목록 조회(`GET /law-links/suggested`)는 isNew 를 늘 false 로 준다.
 * 이번 찾기가 만든 id 를 기억해 두었다가 덧씌운다
 */
export function withNewFlags(rows: SuggestedLinkRow[], newIds: ReadonlySet<string>): SuggestedLinkRow[] {
  return rows.map((row) => (row.isNew === newIds.has(row.id) ? row : { ...row, isNew: newIds.has(row.id) }));
}

export type ReasonId = 'explicit' | 'abbr' | 'alias' | 'same' | 'range' | 'list' | 'negated' | 'review' | 'unknown';
/** ok: 한꺼번에 확정할 수 있는 근거, warn: 사람이 확인할 까닭, plain: 참고 */
export type ReasonBadge = { id: ReasonId; tone: 'ok' | 'warn' | 'plain' };

/**
 * 추천 한 줄의 까닭 배지 — 왜 추천됐고 왜 한꺼번에 확정할 수 있는지(없는지)를 보인다.
 * 기록이 없으면(이 값을 남기기 전에 만든 추천) '기록 없음' 하나, 아무 표시도 없는데 명시 인용이 아니면 '확인 필요' 하나
 */
export function reasonBadges(detail: SuggestDetail | null | undefined): ReasonBadge[] {
  if (!detail) return [{ id: 'unknown', tone: 'plain' }];
  const badges: ReasonBadge[] = [];
  if (detail.explicit === true) badges.push({ id: 'explicit', tone: 'ok' });
  if (detail.via === 'abbr') badges.push({ id: 'abbr', tone: 'plain' });
  if (detail.via === 'alias') badges.push({ id: 'alias', tone: 'warn' });
  if (detail.via === 'same') badges.push({ id: 'same', tone: 'warn' });
  if (detail.rule === 'range') badges.push({ id: 'range', tone: 'plain' });
  if (detail.rule === 'list') badges.push({ id: 'list', tone: 'plain' });
  if (detail.negated === true) badges.push({ id: 'negated', tone: 'warn' });
  if (detail.explicit !== true && !badges.some((b) => b.tone === 'warn')) badges.push({ id: 'review', tone: 'warn' });
  return badges;
}

const SOURCES: readonly SuggestSource[] = ['pattern', 'person', 'ai'];
const METHODS: readonly ConfirmMethod[] = ['single', 'bulk'];

/**
 * 확정된 연결의 추천 출처와 확정 방식 — 문구 키 둘. 서버가 두 값을 싣지 않았으면(이 기록이 생기기 전의 서버) null 이라 아무것도 그리지 않고,
 * 실었는데 비어 있으면 '기록 없음'으로 보인다
 */
export function originKeys(link: { suggestSource?: SuggestSource | null; confirmMethod?: ConfirmMethod | null }): { source: string; method: string } | null {
  if (link.suggestSource === undefined && link.confirmMethod === undefined) return null;
  const source = SOURCES.find((s) => s === link.suggestSource) ?? 'unknown';
  const method = METHODS.find((m) => m === link.confirmMethod) ?? 'unknown';
  return { source: `lawLinkFind.source.${source}`, method: `lawLinkFind.method.${method}` };
}

/** 자동 찾기가 읽은 버전 한 줄 — 시행 중인 버전인지, 시행 중인 버전이 없어 가장 최근 버전인지. 서버가 싣지 않았으면 null */
export function scannedVersionLine(version: ScannedVersion | null | undefined): Line | null {
  if (version === undefined) return null;
  if (version === null) return { key: 'lawLinkFind.scanned.none' };
  return { key: version.basis === 'latest' ? 'lawLinkFind.scanned.latest' : 'lawLinkFind.scanned.current', vars: { n: version.versionNum } };
}

/**
 * 조문 하나를 찾은 결과 한 줄. 새 추천이 없을 때 까닭을 가른다 — 인용한 법령이 등록되지 않았는지(바로 아래 목록에서 등록한다),
 * 인용은 있는데 이미 연결했거나 맞는 법령 조항이 없는지, 인용 자체가 없는지
 */
export function articleFindNotice(result: Pick<ArticleSuggestResult, 'created' | 'scanned' | 'unregistered'>): { tone: 'ok' | 'info'; line: Line } {
  if (result.created.length > 0) return { tone: 'ok', line: { key: 'lawLinkFind.article.created', vars: { n: result.created.length } } };
  // 등록되지 않은 법령의 인용을 찾은 수에 넣는지와 상관없이 같은 안내가 나오게 먼저 본다
  if ((result.unregistered?.length ?? 0) > 0) return { tone: 'info', line: { key: 'lawLinkFind.article.unregistered' } };
  if (result.scanned > 0) return { tone: 'info', line: { key: 'lawLinkFind.article.noNew', vars: { n: result.scanned } } };
  return { tone: 'info', line: { key: 'lawLinkFind.article.none' } };
}

/**
 * 규정 전체 찾기의 요약 — 읽은 조문·찾은 인용·새 추천·법령 단위 언급 수와 등록되지 않은 법령(찾은 때의 값), 그리고 지금 보이는 목록이
 * 잘렸는지(확정 뒤 목록을 새로 받으면 그 응답의 값으로 바뀐다)
 */
export type FindSummary = Pick<PolicySuggestResult, 'articles' | 'created' | 'scanned' | 'mentions' | 'unregistered' | 'truncated'>;

/** 규정 전체 찾기 창이 보일 것 — 찾는 중 · 찾지 못함 · 결과(요약과 조문 순서로 늘어놓은 확정 전 추천) */
export type FindView = { status: 'loading' } | { status: 'error' } | { status: 'ready'; summary: FindSummary; rows: SuggestedLinkRow[] };

/**
 * 찾기 응답(scan)과 그 뒤에 새로 받은 확정 전 목록(list)에서 창이 보일 것을 정한다.
 * - 목록은 새로 받은 것이 있으면 그것(확정한 줄이 빠져 있다), 없으면 찾기 응답의 것. 조문 순서로 늘어놓는다 — 한꺼번에 확정이 200건을 넘으면 위에서부터 보낸다
 * - '새 추천' 표시는 이번 찾기가 만든 id 로 지킨다(새로 받은 목록에는 그 표시가 없다)
 * - 잘림 안내는 지금 보이는 목록을 준 응답의 것 — 확정으로 줄어 다 보이게 됐으면 내리고, 새로 받은 목록이 잘렸으면 올린다.
 *   목록 응답에 그 칸이 없으면(찾기가 넣어 준 목록, 그 칸을 싣기 전의 서버) 찾기 응답의 값을 따른다
 * - 결과를 한 번 받았으면 다시 찾다 실패해도 앞 결과를 보인다(실패는 창이 따로 알린다)
 * 응답에 목록 칸이 빠져 있어도 화면이 죽지 않게 빈 목록으로 읽는다
 */
export function findView(scan: { data?: PolicySuggestResult; isError: boolean }, list: SuggestedList | undefined): FindView {
  const data = scan.data;
  if (!data) return scan.isError ? { status: 'error' } : { status: 'loading' };
  const found = Array.isArray(data.suggestions) ? data.suggestions : [];
  const newIds = new Set(found.filter((row) => row.isNew).map((row) => row.id));
  const listed = Array.isArray(list?.suggestions) ? list.suggestions : found;
  return {
    status: 'ready',
    summary: {
      articles: data.articles,
      created: data.created,
      scanned: data.scanned,
      mentions: data.mentions,
      unregistered: Array.isArray(data.unregistered) ? data.unregistered : [],
      truncated: typeof list?.truncated === 'boolean' ? list.truncated : data.truncated === true,
    },
    rows: groupSuggestions(withNewFlags(listed, newIds)).flatMap((group) => group.rows),
  };
}

/** 규정 전체 찾기에서 확정 전 추천이 하나도 없을 때의 한 줄 — 등록할 법령이 있는지, 이미 다 처리했는지, 이름만 언급했는지, 인용이 없는지 */
export function policyEmptyLine(scan: Pick<FindSummary, 'scanned' | 'mentions' | 'unregistered'>): Line {
  if (scan.unregistered.length > 0) return { key: 'lawLinkFind.empty.unregistered' };
  if (scan.scanned > 0) return { key: 'lawLinkFind.empty.handled', vars: { n: scan.scanned } };
  if (scan.mentions > 0) return { key: 'lawLinkFind.empty.mentionsOnly' };
  return { key: 'lawLinkFind.empty.none' };
}

/**
 * 실패 문구 — 서버가 사람에게 쓴 글(한글)이면 그대로, 경로나 입력 검증기의 영문 문구면 화면이 정한 글로.
 * 서버가 이 경로를 모르면 답에 경로가 적혀 온다 — 내부 경로를 고객 화면에 그대로 보이지 않는다(SRS NFR-9)
 */
export function findErrorText(err: unknown, fallback: string): string {
  const message = serverMessage(err);
  // 한글 음절(가~힣)이 하나라도 있는가
  return message && /[\uAC00-\uD7A3]/.test(message) ? message : fallback;
}

/** 관계 유형 이름의 문구 키 */
export const relationKey = (type: LawRelationType): string => `lawLinkFind.relation.${type}`;
/** 고르는 순서 — 연결 추가 칸(`LawLinksPanel`)과 같다 */
export const RELATION_TYPES: readonly LawRelationType[] = ['delegation', 'application', 'citation', 'obligation', 'reference'];

/** 적용 범위 길이 상한 — 서버(`law-links.dto.ts` 의 MaxLength)와 같은 값 */
export const SCOPE_MAX = 500;

/**
 * 관계 유형·적용 범위 수정에서 서버로 보낼 값 — 바뀐 것만. 바뀐 것이 없으면 null(저장을 누를 수 없다).
 * 적용 범위는 앞뒤 공백을 떼고 견준다. 비우면 빈 글을 보낸다(서버는 빈 범위를 범위 없음으로 본다)
 */
export function linkEditPatch(
  link: { relationType: LawRelationType; scope: string | null },
  draft: { relationType: LawRelationType; scope: string },
): { relationType?: LawRelationType; scope?: string } | null {
  const patch: { relationType?: LawRelationType; scope?: string } = {};
  if (draft.relationType !== link.relationType) patch.relationType = draft.relationType;
  const scope = draft.scope.trim();
  if (scope !== (link.scope ?? '').trim()) patch.scope = scope;
  return patch.relationType === undefined && patch.scope === undefined ? null : patch;
}
