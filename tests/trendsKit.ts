import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider, type QueryKey } from '@tanstack/react-query';
import { messages } from '../apps/web/src/i18n/messages';
import type { Translate } from '../apps/web/src/lib/regulatoryView';
import type {
  RegulatoryDocument,
  RegulatoryDocumentRow,
  RegulatorySourceCode,
  RegulatorySourceStatus,
  RegulatorySummary,
  ReviewItem,
} from '../apps/web/src/api/regulatory';

/**
 * 입법 동향 화면 시험(T-243)이 함께 쓰는 견본과 그리기 도구 — tests/trends*.test.ts.
 * 화면은 DOM 없이 `renderToStaticMarkup` 으로 그린다. 조회 결과는 캐시에 미리 넣어 둔다(서버 그리기는 조회를 보내지 않는다).
 */

export const ko = messages.ko as Record<string, string>;
export const en = messages.en as Record<string, string>;

/** 한국어 문구 표로 푸는 t — 화면의 useI18n 과 같은 `{이름}` 치환 */
export const t: Translate = (key, vars) => (ko[key] ?? key).replace(/\{(\w+)\}/g, (_m, name: string) => String(vars?.[name] ?? `{${name}}`));
/** 영어 문구 표로 푸는 t — 영어에 없는 키는 화면처럼 한국어로 */
export const tEn: Translate = (key, vars) => (en[key] ?? ko[key] ?? key).replace(/\{(\w+)\}/g, (_m, name: string) => String(vars?.[name] ?? `{${name}}`));

/** 심사 중인 법률안 한 건 */
export function billDoc(over: Partial<RegulatoryDocument> = {}): RegulatoryDocument {
  return {
    id: 'doc-bill-1',
    source: 'assembly_bill',
    sourceName: '열린국회정보',
    docType: 'bill',
    title: '근로기준법 일부개정법률안',
    lawName: '근로기준법',
    revisionType: '일부개정',
    stage: 'committee',
    stageDate: '2026-12-10',
    certainty: 'proposal',
    result: null,
    billNo: '2215001',
    proposerKind: '의원',
    proposer: '홍길동의원 등 10인',
    committee: '환경노동위원회',
    ministry: null,
    lawType: null,
    promulgationNo: null,
    proposedDate: '2026-12-01',
    plenaryDate: null,
    promulgatedDate: null,
    effectiveDate: null,
    officialUrl: 'https://likms.assembly.go.kr/bill/billDetail.do?billId=PRC_T243A',
    firstSeenAt: '2026-12-01T03:00:00.000Z',
    lastChangedAt: '2026-12-10T03:00:00.000Z',
    ...over,
  };
}

/** 공포됐고 아직 시행 전인 법령 한 건 */
export function lawDoc(over: Partial<RegulatoryDocument> = {}): RegulatoryDocument {
  return billDoc({
    id: 'doc-law-1',
    source: 'moleg_law',
    sourceName: '국가법령정보센터',
    docType: 'law',
    title: '개인정보 보호법',
    lawName: '개인정보 보호법',
    stage: 'promulgated',
    stageDate: '2026-12-15',
    certainty: 'enacted',
    billNo: null,
    proposerKind: null,
    proposer: null,
    committee: null,
    ministry: '개인정보보호위원회',
    lawType: '법률',
    promulgationNo: '20123',
    proposedDate: null,
    promulgatedDate: '2026-12-15',
    effectiveDate: '2027-03-15',
    officialUrl: 'https://www.law.go.kr/LSW/lsInfoP.do?lsiSeq=270001',
    ...over,
  });
}

export const docRow = (doc: RegulatoryDocument, itemId: string | null = null): RegulatoryDocumentRow => ({ ...doc, itemId });

const SOURCE_BASE: Record<RegulatorySourceCode, Pick<RegulatorySourceStatus, 'name' | 'attribution'>> = {
  assembly_bill: { name: '열린국회정보', attribution: '출처: 열린국회정보(국회사무처), 의안정보 통합 API' },
  moleg_law: { name: '국가법령정보센터', attribution: '출처: 법제처 국가법령정보센터' },
};

/** 정상으로 수집 중인 원천 */
export function source(code: RegulatorySourceCode, over: Partial<RegulatorySourceStatus> = {}): RegulatorySourceStatus {
  return { code, ...SOURCE_BASE[code], configured: true, lastSuccessAt: '2026-12-19T01:02:00.000Z', stale: false, documents: 1234, ...over };
}

/** 한 번도 성공하지 못한 원천 — 인증키가 없거나 첫 수집 전 */
export const notStarted = (code: RegulatorySourceCode, configured = false) => source(code, { configured, lastSuccessAt: null, stale: false, documents: 0 });

export function summaryOf(over: Partial<RegulatorySummary> = {}): RegulatorySummary {
  return {
    briefing: { days: 7, newBills: 12, plenaryPassed: 3, promulgated: 5, upcoming: 8 },
    sources: [source('assembly_bill'), source('moleg_law')],
    items: { open: 3, reviewing: 2 },
    keywords: 2,
    ...over,
  };
}

export function reviewItem(over: Partial<ReviewItem> = {}): ReviewItem {
  return {
    id: 'item-1',
    state: 'open',
    suggestedAction: 'amend',
    matchReasons: [{ type: 'law', lawId: 'law-1', lawName: '근로기준법', links: 3, mentions: 1 }],
    memo: null,
    stageChangedAt: null,
    createdAt: '2026-12-10T03:10:00.000Z',
    updatedAt: '2026-12-10T03:10:00.000Z',
    updatedBy: null,
    document: billDoc(),
    ...over,
  };
}

/** 다시 읽기가 실패한 조회 — TanStack 은 이전 값이 있으면 남긴 채 error 로 둔다(값이 없는 오류는 서버 그리기에서 '받는 중'으로 그려진다) */
export function failQuery(qc: QueryClient, key: QueryKey, staleData: unknown) {
  qc.getQueryCache().build(qc, { queryKey: key }).setState({ status: 'error', data: staleData, error: new Error('fail'), fetchStatus: 'idle' });
}

/** 화면 조각을 주소·조회 캐시와 함께 그린다 */
export function render(el: ReactElement, opts: { path?: string; seed?: (qc: QueryClient) => void } = {}): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  opts.seed?.(qc);
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: [opts.path ?? '/trends'] }, el)),
  );
}

/** 그 data-testid 를 단 여는 태그 — 속성 순서에 기대지 않고 속성을 본다 */
export const tagOf = (html: string, testId: string) => html.match(new RegExp(`<[a-z0-9]+[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? '';

/** 그 data-testid 를 단 요소의 안쪽 — 여는 태그 뒤부터 처음 나오는 `close` 까지(같은 태그가 안에 겹치지 않는 요소에 쓴다) */
export function inside(html: string, testId: string, close: string): string {
  const open = tagOf(html, testId);
  if (!open) return '';
  const from = html.indexOf(open) + open.length;
  const to = html.indexOf(close, from);
  return to < 0 ? '' : html.slice(from, to);
}

/** 태그를 떼고 보이는 글자만 — 문구가 태그 사이에 나뉘어 있어도 이어서 본다 */
export const textOf = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
