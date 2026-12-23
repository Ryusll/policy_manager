import { numberWithBranch } from '../laws/law-rows';
import { parseNodeKey } from '../laws/law-node-key';
import { INLINE_SPACE } from './law-citation-text';

/**
 * 법령 이름 뒤의 조 번호 읽기(T-165, SRS LAW-25) — 조 하나, 열거('제3조, 제5조 및 제7조'·'제3조·제5조'), 범위('제10조부터 제12조까지'·
 * '제10조 내지 제12조'). DB 를 모르는 순수 함수다.
 *
 * 이름 바로 뒤의 첫 조 번호는 읽기가 갈리지 않는다(`article`). 뒤따르는 번호는 회사 규정의 조일 수도 있어('근로기준법 제60조와 제23조')
 * 열거·범위로 따로 적는다 — 한꺼번에 확정할 수 있는 것은 첫 번호뿐이다(law-citation-resolve).
 */

export interface LawRef {
  articleNo: number;
  articleBranch: number | null;
  clauseNo: number | null;
  itemNo: number | null;
  itemBranch: number | null;
}

/** 조 하나(이름 바로 뒤) / 열거로 이어진 번호 / 범위의 끝 */
export type RefRule = 'article' | 'list' | 'range';

export interface ParsedRef {
  ref: LawRef;
  rule: RefRule;
  /** 범위의 끝일 때 그 범위가 시작한 번호 — 시작 번호는 따로 한 건으로 나온다 */
  from?: LawRef;
  /** 이 번호까지의 표현이 끝나는 원문 위치('까지' 포함) */
  end: number;
}

/** 인용을 `LawArticle.nodeKey` 형식으로 — `law-rows.ts` 와 같은 규칙(`3의2/1/2`, `5//`) */
export function refNodeKey(ref: LawRef): string {
  const article = numberWithBranch(ref.articleNo, ref.articleBranch);
  const item = ref.itemNo !== null ? numberWithBranch(ref.itemNo, ref.itemBranch) : '';
  return `${article}/${ref.clauseNo ?? ''}/${item}`;
}

const S = INLINE_SPACE;
/** 제N조(의M)(제N항)(제N호(의M)) — 가지번호는 붙여 쓴 것만('제60조의 3년'의 3 을 가지번호로 읽지 않게) */
const FULL = new RegExp(`^${S}제(\\d{1,4})조(?:의(\\d{1,3}))?(?:${S}제(\\d{1,3})항)?(?:${S}제(\\d{1,3})호(?:의(\\d{1,3}))?)?`);
/** 조 번호 없이 이어 쓴 항·호('제60조제1항 및 제2항') — 앞 번호의 조(와 항)를 물려받는다 */
const SUB_CLAUSE = new RegExp(`^${S}제(\\d{1,3})항(?:${S}제(\\d{1,3})호(?:의(\\d{1,3}))?)?`);
const SUB_ITEM = new RegExp(`^${S}제(\\d{1,3})호(?:의(\\d{1,3}))?`);
/** '같은 조 제2항'·'동조 제2항' 은 앞 번호의 조를, '같은 항 제2호' 는 앞 번호의 항까지 가리킨다 */
const SAME_ARTICLE = new RegExp(`^${S}(?:같은|동)${S}조`);
const SAME_CLAUSE = new RegExp(`^${S}(?:같은|동)${S}항`);
/** 조 번호에 붙여 쓴 조 제목 — '제60조(연차 유급휴가) 및 제61조' 의 이음을 찾으려고 건너뛴다(근거 문구에는 넣지 않는다) */
const TITLE = /^[(（][^()（）\n]{1,40}[)）]/;
const LIST_SEP = new RegExp(`^${S}(?:[,，、]${S}(?:및|또는|그리고)?|및|또는|와|과|[·ㆍ‧∙])${S}`);
const RANGE_SEP = new RegExp(`^${S}(?:부터|내지|[~∼～])${S}`);
const UNTIL = new RegExp(`^${S}까지`);
/** 한 이름 뒤에 읽는 번호 수의 상한 — 표처럼 길게 늘어선 번호에서 멈춘다 */
const MAX_REFS = 40;

const num = (s: string | undefined): number | null => (s ? Number(s) : null);

function readRef(text: string, pos: number, prev: LawRef | null): { ref: LawRef; end: number } | null {
  const rest = text.slice(pos, pos + 60);
  const full = FULL.exec(rest);
  if (full) {
    const ref = { articleNo: Number(full[1]), articleBranch: num(full[2]), clauseNo: num(full[3]), itemNo: num(full[4]), itemBranch: num(full[5]) };
    return { ref, end: pos + full[0].length };
  }
  if (!prev) return null;
  const sameArticle = SAME_ARTICLE.exec(rest);
  const sameClause = sameArticle ? null : SAME_CLAUSE.exec(rest);
  const skip = (sameArticle ?? sameClause)?.[0].length ?? 0;
  const sub = rest.slice(skip);
  const clause = sameClause ? null : SUB_CLAUSE.exec(sub);
  if (clause) {
    const ref = { ...prev, clauseNo: Number(clause[1]), itemNo: num(clause[2]), itemBranch: num(clause[3]) };
    return { ref, end: pos + skip + clause[0].length };
  }
  const item = SUB_ITEM.exec(sub);
  if (!item) return null;
  // '같은 조 제2호' 는 항 없이 조에 바로 달린 호다 — 앞 번호의 항을 물려받지 않는다
  const base = sameArticle ? { ...prev, clauseNo: null } : prev;
  return { ref: { ...base, itemNo: Number(item[1]), itemBranch: num(item[2]) }, end: pos + skip + item[0].length };
}

/**
 * `pos` 에서 시작하는 조 번호들. 첫 번호는 조 번호가 있어야 한다. 없으면 null.
 * 이음 뒤에 번호가 오지 않으면('제60조와 같이') 이음을 먹지 않고 거기서 끝낸다
 */
export function parseRefs(text: string, pos: number): { refs: ParsedRef[]; end: number } | null {
  const first = readRef(text, pos, null);
  if (!first) return null;
  const refs: ParsedRef[] = [{ ref: first.ref, rule: 'article', end: first.end }];
  let end = first.end;
  while (refs.length < MAX_REFS) {
    const last = refs[refs.length - 1];
    const title = TITLE.exec(text.slice(end, end + 44));
    const at = end + (title ? title[0].length : 0);
    const rest = text.slice(at, at + 24);
    const range = RANGE_SEP.exec(rest);
    const sep = range ?? LIST_SEP.exec(rest);
    if (!sep) break;
    const next = readRef(text, at + sep[0].length, last.ref);
    if (!next) break;
    if (range) {
      const until = UNTIL.exec(text.slice(next.end, next.end + 6));
      end = next.end + (until ? until[0].length : 0);
      refs.push({ ref: next.ref, rule: 'range', from: last.ref, end });
    } else {
      end = next.end;
      refs.push({ ref: next.ref, rule: 'list', end });
    }
  }
  return { refs, end };
}

/** 범위 하나가 펼칠 수 있는 조항 수의 상한 — 넘으면 끝점만 잇는다('제10조부터 제80조까지'로 추천 수십 건이 쌓이지 않게) */
export const RANGE_LIMIT = 20;

type Level = 'article' | 'clause' | 'item';
const levelOf = (r: LawRef): Level => (r.itemNo !== null ? 'item' : r.clauseNo !== null ? 'clause' : 'article');
const sameArticle = (a: LawRef, b: LawRef) => a.articleNo === b.articleNo && (a.articleBranch ?? 0) === (b.articleBranch ?? 0);
const order = (no: number, branch: number | null) => no * 1000 + (branch ?? 0);

interface Spot {
  key: string;
  /** 같은 단계 안에서의 번호 순서 */
  at: number;
}

/**
 * 한 법령의 조항을 단계마다 번호 순으로 줄 세운 것 — 조, 조마다 그 항, 항마다 그 호. 범위를 펼 때마다 법령의 조항을 처음부터
 * 훑지 않으려고 한 번 만들어 둔다(범위가 수천 개인 글에서 범위 수 × 조항 수만큼 걸린다)
 */
export interface RangeIndex {
  articles: Spot[];
  clauses: Map<string, Spot[]>;
  items: Map<string, Spot[]>;
}

const articleSlot = (no: number, branch: number | null) => `${no}/${branch ?? 0}`;

export function rangeIndexOf(nodeKeys: Iterable<string>): RangeIndex {
  const index: RangeIndex = { articles: [], clauses: new Map(), items: new Map() };
  const put = (map: Map<string, Spot[]>, slot: string, spot: Spot) => {
    const list = map.get(slot);
    if (list) list.push(spot);
    else map.set(slot, [spot]);
  };
  for (const key of nodeKeys) {
    const p = parseNodeKey(key);
    if (!p) continue;
    const article = articleSlot(p.joNo, p.joBranch);
    if (!p.clause && !p.item) index.articles.push({ key, at: order(p.joNo, p.joBranch) });
    if (p.clause && !p.item) put(index.clauses, article, { key, at: order(Number(p.clause), null) });
    if (p.itemNo !== null) put(index.items, `${article}/${p.clause}`, { key, at: order(p.itemNo, p.itemBranch) });
  }
  // 번호가 같으면 받은 순서 그대로(정렬이 순서를 지킨다)
  const sorted = (list: Spot[]) => list.sort((a, b) => a.at - b.at);
  sorted(index.articles);
  for (const list of index.clauses.values()) sorted(list);
  for (const list of index.items.values()) sorted(list);
  return index;
}

/** `at` 이 `value` 보다 큰 첫 자리 */
function firstAbove(list: Spot[], value: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].at <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 범위('제10조부터 제12조까지')가 가리키는 조항의 nodeKey — 시작 번호 다음부터 끝 번호까지, 그 법령에 실제 있는 조항만.
 * 사이의 가지 조(제10조의2)도 든다. 번호로 견준다(sortOrder 가 아니라) — 끝점 행이 법령에서 사라졌어도 사이 조항을 고를 수 있다.
 *
 * 양 끝의 단계가 같아야 한다(조–조, 같은 조의 항–항, 같은 항의 호–호). 다르거나 거꾸로면 빈 배열 — 부르는 쪽이 끝 번호만 잇는다.
 * `limit` 을 넘게 펼쳐지면 끝 번호만 돌려준다
 */
export function expandRangeIn(index: RangeIndex, from: LawRef, to: LawRef, limit = RANGE_LIMIT): string[] {
  const level = levelOf(from);
  if (level !== levelOf(to)) return [];
  if (level !== 'article' && !sameArticle(from, to)) return [];
  if (level === 'item' && from.clauseNo !== to.clauseNo) return [];

  const [lo, hi] =
    level === 'article'
      ? [order(from.articleNo, from.articleBranch), order(to.articleNo, to.articleBranch)]
      : level === 'clause'
        ? [order(from.clauseNo ?? 0, null), order(to.clauseNo ?? 0, null)]
        : [order(from.itemNo ?? 0, from.itemBranch), order(to.itemNo ?? 0, to.itemBranch)];
  if (lo >= hi) return [];

  const article = articleSlot(from.articleNo, from.articleBranch);
  const list = level === 'article' ? index.articles : level === 'clause' ? index.clauses.get(article) : index.items.get(`${article}/${from.clauseNo ?? ''}`);
  if (!list) return [];
  // 번호가 lo 보다 크고 hi 이하인 조항
  const start = firstAbove(list, lo);
  const end = firstAbove(list, hi);
  const found = end - start > limit ? list.slice(Math.max(firstAbove(list, hi - 1), start), end).filter((f) => f.at === hi) : list.slice(start, end);
  return found.map((f) => f.key);
}

/** 조항 목록에서 바로 편다 — 범위가 여럿이면 `rangeIndexOf` 로 한 번 줄 세워 `expandRangeIn` 을 부른다 */
export function expandRange(from: LawRef, to: LawRef, nodeKeys: Iterable<string>, limit = RANGE_LIMIT): string[] {
  return expandRangeIn(rangeIndexOf(nodeKeys), from, to, limit);
}
