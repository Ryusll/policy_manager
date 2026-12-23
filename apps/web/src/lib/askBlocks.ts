import type { AskBlock, AskReviewRow, AskVerdict } from '../api/ask';

/**
 * T-207 규정 질문 답의 블록을 그릴 수 있는 모양으로 거른다. 새 답은 서버가 모양을 검사해 보내지만, 지난 질문(T-218)은 그때 저장한
 * 답을 그대로 다시 받아 옛 모양이 올 수 있고, 새 서버가 더한 블록을 옛 화면이 받을 수도 있다. 블록 하나·행 하나의 모양이 틀려도
 * 답 전체가 깨지지 않게 그릴 수 없는 블록·행만 빼고 나머지를 그린다. 글 칸에 글이 아닌 값이 오면 숫자는 글로, 그 밖은 빈 글로 둔다.
 */

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');

/** 검토 표의 행 — 칸이 모두 비었으면 뺀다. 판단이 여섯 값 밖이면 표가 '추가 확인 필요'로 보인다(AskAnswer) */
function reviewRow(r: unknown): AskReviewRow | null {
  if (!isObject(r)) return null;
  const row = { area: text(r.area), law: text(r.law), current: text(r.current), verdict: text(r.verdict) as AskVerdict, advice: text(r.advice) };
  return Object.values(row).some(Boolean) ? row : null;
}

/** 블록 하나 — 그릴 수 없으면 null(모르는 종류, 필요한 칸이 없거나 비었음) */
export function renderableBlock(b: unknown): AskBlock | null {
  if (!isObject(b)) return null;
  if (b.type === 'paragraph') {
    const t = text(b.text);
    return t ? { type: 'paragraph', text: t } : null;
  }
  if (b.type === 'list') {
    const items = Array.isArray(b.items) ? b.items.map(text).filter(Boolean) : [];
    return items.length ? { type: 'list', items } : null;
  }
  if (b.type === 'review') {
    const rows = Array.isArray(b.rows) ? b.rows.map(reviewRow).filter((r): r is AskReviewRow => r !== null) : [];
    return rows.length ? { type: 'review', rows } : null;
  }
  if (b.type === 'priorities') {
    const items = (Array.isArray(b.items) ? b.items : []).filter(isObject).map((it) => ({ title: text(it.title), detail: text(it.detail) })).filter((it) => it.title);
    return items.length ? { type: 'priorities', kind: b.kind === 'amend' ? 'amend' : 'summary', items } : null;
  }
  // T-207 전의 표 블록 — 머리와 행이 배열이고 행마다 배열일 때만
  if (b.type === 'table' && Array.isArray(b.headers) && Array.isArray(b.rows) && b.rows.every(Array.isArray)) {
    return { type: 'table', headers: b.headers.map(text), rows: (b.rows as unknown[][]).map((row) => row.map(text)) };
  }
  return null;
}

/** 답의 블록 목록 — 순서는 그대로, 그릴 수 없는 블록만 뺀다. 목록이 아니면 빈 목록 */
export function renderableBlocks(blocks: unknown): AskBlock[] {
  return Array.isArray(blocks) ? blocks.map(renderableBlock).filter((b): b is AskBlock => b !== null) : [];
}
