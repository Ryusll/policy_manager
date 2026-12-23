import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import TrendsDocuments from '../apps/web/src/components/trends/TrendsDocuments';
import TrendsKeywords from '../apps/web/src/components/trends/TrendsKeywords';
import TrendsReviewItems from '../apps/web/src/components/trends/TrendsReviewItems';
import Pager from '../apps/web/src/components/trends/Pager';
import {
  REGULATORY_KEYWORDS_KEY,
  regulatoryDocumentsKey,
  regulatoryItemsKey,
  type RegulatoryDocumentRow,
  type RegulatorySourceStatus,
  type ReviewItem,
} from '../apps/web/src/api/regulatory';
import { DEFAULT_TRENDS_FILTER, documentsParams, type TrendsFilter } from '../apps/web/src/lib/trendsFilter';
import { billDoc, docRow, failQuery, inside, lawDoc, notStarted, render, reviewItem, source, tagOf, textOf } from './trendsKit';

/*
 * 입법 동향의 두 목록 탭과 관심 키워드 그리기(T-243, SRS LAW-33·34) — 불러오는 중·오류·빈 상태·수집 전을 모두 본다.
 * 누르는 동작(상태 고치기·담기·키워드 추가)은 서버가 필요해 통합 뒤 실제 화면에서 확인한다.
 */
const noop = () => undefined;
const filterOf = (over: Partial<TrendsFilter> = {}): TrendsFilter => ({ ...DEFAULT_TRENDS_FILTER, ...over });
const SOURCES_OK = [source('assembly_bill'), source('moleg_law')];
const pressed = (html: string, testId: string) => tagOf(html, testId).match(/aria-pressed="(\w+)"/)?.[1];

describe('우리 회사 검토 항목 탭 (T-243, SRS LAW-33·34)', () => {
  const COUNTS = { open: 3, reviewing: 2, done: 4, dismissed: 1 };
  const list = (items: ReviewItem[], total = items.length) => ({ items, total, page: 1, limit: 20, counts: COUNTS });
  const draw = (opts: { filter?: TrendsFilter; sources?: RegulatorySourceStatus[]; seed?: (qc: QueryClient) => void }) =>
    render(createElement(TrendsReviewItems, { filter: opts.filter ?? filterOf(), onChange: noop, sources: opts.sources, onAddKeyword: noop }), { seed: opts.seed });
  const seedActive = (items: ReviewItem[], total?: number) => (qc: QueryClient) => qc.setQueryData(regulatoryItemsKey({ state: 'active', page: 1 }), list(items, total));

  it('상태 거르기 셋에 수를 달고(확인 전·검토 중은 둘을 더한 수) 고른 것을 눌린 것으로 알린다', () => {
    const html = draw({ sources: SOURCES_OK, seed: seedActive([reviewItem(), reviewItem({ id: 'item-2', state: 'reviewing' })]) });
    expect(textOf(inside(html, 'trends-items-filter-active', '</button>'))).toBe('확인 전·검토 중 5');
    expect(textOf(inside(html, 'trends-items-filter-done', '</button>'))).toBe('검토 완료 4');
    expect(textOf(inside(html, 'trends-items-filter-dismissed', '</button>'))).toBe('해당 없음 1');
    expect(['active', 'done', 'dismissed'].map((s) => pressed(html, `trends-items-filter-${s}`))).toEqual(['true', 'false', 'false']);
    expect(html.match(/data-testid="trends-item"/g)).toHaveLength(2);
    // 검토 항목이 알림과 목록일 뿐이라는 안내
    expect(textOf(html)).toContain('규정은 바뀌지 않으며');
    // 좁은 화면에서 '규/정'처럼 낱말 중간에서 줄이 바뀌지 않게
    expect(tagOf(html, 'trends-items-note')).toContain('break-keep');
  });

  it('주소의 상태 거르기대로 그 목록을 읽는다 — 검토 완료', () => {
    const html = draw({
      filter: filterOf({ state: 'done' }),
      sources: SOURCES_OK,
      seed: (qc) => qc.setQueryData(regulatoryItemsKey({ state: 'done', page: 1 }), list([reviewItem({ state: 'done' })])),
    });
    expect(pressed(html, 'trends-items-filter-done')).toBe('true');
    expect(html).toMatch(/<option value="done" selected="">/);
  });

  it('빈 목록은 다음에 할 일을 알려 준다 — 관심 키워드 더하기, 법령 연결, 전체 동향', () => {
    const html = draw({ sources: SOURCES_OK, seed: seedActive([]) });
    const text = textOf(html);
    expect(text).toContain('확인할 검토 항목이 없습니다');
    expect(text).toContain('관심 키워드를 더하거나 법령을 규정 조문과 연결하면, 닿는 법률안과 공포 법령이 여기에 올라옵니다.');
    expect(html).toMatch(/<button[^>]*>관심 키워드 더하기<\/button>/);
    expect(html).toMatch(/<a[^>]*href="\/laws"[^>]*>법령 연결하러 가기<\/a>/);
    expect(html).toMatch(/<button[^>]*>전체 동향 보기<\/button>/);
    expect(text).not.toContain('수집');
  });

  it('수집을 아직 시작하지 않았으면 빈 목록을 "항목 없음"으로 그리지 않는다 — 수집 전이라고 알린다', () => {
    const html = draw({ sources: [notStarted('assembly_bill'), notStarted('moleg_law')], seed: seedActive([]) });
    const text = textOf(html);
    expect(text).toContain('아직 수집을 시작하지 않았습니다');
    expect(text).toContain('아스트룸에 문의해 주세요.');
    expect(text).not.toContain('확인할 검토 항목이 없습니다');
    expect(text).not.toMatch(/소식이 없|새 소식 없|없습니다/);
    expect(html).not.toContain('관심 키워드 더하기');
  });

  it('원천 하나만 수집 전이거나 멈췄으면 빠진 항목이 있을 수 있다고 덧붙인다', () => {
    for (const sources of [
      [source('assembly_bill'), notStarted('moleg_law')],
      [source('assembly_bill', { stale: true }), source('moleg_law')],
    ]) {
      const text = textOf(draw({ sources, seed: seedActive([]) }));
      expect(text).toContain('확인할 검토 항목이 없습니다');
      expect(text).toContain('수집 전이거나 멈춘 원천이 있어 아직 올라오지 않은 항목이 있을 수 있습니다.');
    }
  });

  it('검토 완료·해당 없음의 빈 목록은 그 상태에 맞는 말로 — 수집 안내와 할 일 버튼 없이', () => {
    const html = draw({
      filter: filterOf({ state: 'dismissed' }),
      sources: [notStarted('assembly_bill'), notStarted('moleg_law')],
      seed: (qc) => qc.setQueryData(regulatoryItemsKey({ state: 'dismissed', page: 1 }), list([])),
    });
    expect(textOf(html)).toContain('해당 없음으로 둔 항목이 없습니다');
    expect(html).not.toContain('관심 키워드 더하기');
  });

  it('불러오는 중에는 그렇게 알리고 수는 달지 않는다', () => {
    const html = draw({ sources: SOURCES_OK });
    expect(html).toMatch(/role="status"[^>]*>[\s\S]*검토 항목을 불러오는 중…/);
    expect(textOf(inside(html, 'trends-items-filter-active', '</button>'))).toBe('확인 전·검토 중');
    expect(html).not.toContain('data-testid="trends-item"');
  });

  it('다시 읽기가 실패하면 오류로 알리고, 남은 옛 목록과 수를 지금 것처럼 그리지 않는다', () => {
    const html = draw({ sources: SOURCES_OK, seed: (qc) => failQuery(qc, regulatoryItemsKey({ state: 'active', page: 1 }), list([reviewItem()])) });
    expect(html).toMatch(/<p[^>]*role="alert"[^>]*>검토 항목을 불러오지 못했습니다\. 새로 고침해 보세요\.<\/p>/);
    expect(html).not.toContain('data-testid="trends-item"');
    expect(textOf(inside(html, 'trends-items-filter-active', '</button>'))).toBe('확인 전·검토 중');
  });

  it('한 쪽을 넘으면 쪽 넘기기를 그린다 — 첫 쪽에서는 "이전"이 잠긴다', () => {
    const html = draw({ sources: SOURCES_OK, seed: seedActive([reviewItem()], 45) });
    expect(textOf(inside(html, 'trends-pager', '</div>'))).toContain('1 / 3');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>이전<\/button>/);
    expect(html).toMatch(/<button(?![^>]*disabled="")[^>]*>다음<\/button>/);
    expect(draw({ sources: SOURCES_OK, seed: seedActive([reviewItem()], 20) })).not.toContain('trends-pager');
  });

  it('쪽 넘기기는 주소로 들어온 쪽이 마지막을 넘었을 때도 돌아갈 수 있게 그린다', () => {
    const html = render(createElement(Pager, { page: 4, total: 5, pageSize: 20, onPage: noop }));
    expect(textOf(html)).toContain('4 / 1');
    expect(html).toMatch(/<button(?![^>]*disabled="")[^>]*>이전<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>다음<\/button>/);
  });
});

describe('전체 동향 탭 (T-243, SRS LAW-34)', () => {
  const page = (documents: RegulatoryDocumentRow[], total = documents.length) => ({ documents, total, page: 1, limit: 20 });
  const draw = (opts: { filter?: TrendsFilter; sources?: RegulatorySourceStatus[]; seed?: (qc: QueryClient, filter: TrendsFilter) => void }) => {
    const filter = opts.filter ?? filterOf({ tab: 'all' });
    return render(createElement(TrendsDocuments, { filter, onChange: noop, sources: opts.sources, briefingDays: 7 }), { seed: (qc) => opts.seed?.(qc, filter) });
  };
  const seedDocs = (documents: RegulatoryDocumentRow[], total?: number) => (qc: QueryClient, filter: TrendsFilter) =>
    qc.setQueryData(regulatoryDocumentsKey(documentsParams(filter)), page(documents, total));
  const rows = (html: string) => html.split('data-testid="trends-doc"').slice(1);

  it('종류(전체·법률안·법령)와 기간(7·30·90일), 제목 검색을 그린다 — 기본은 전체·최근 30일', () => {
    const html = draw({ sources: SOURCES_OK, seed: seedDocs([docRow(billDoc())]) });
    expect(['all', 'bill', 'law'].map((v) => textOf(inside(html, `trends-docs-type-${v}`, '</button>')))).toEqual(['전체', '법률안', '법령']);
    expect([7, 30, 90].map((v) => textOf(inside(html, `trends-docs-days-${v}`, '</button>')))).toEqual(['최근 7일', '최근 30일', '최근 90일']);
    expect(['all', 'bill', 'law'].map((v) => pressed(html, `trends-docs-type-${v}`))).toEqual(['true', 'false', 'false']);
    expect([7, 30, 90].map((v) => pressed(html, `trends-docs-days-${v}`))).toEqual(['false', 'true', 'false']);
    expect(html).toMatch(/<form[^>]*role="search"/);
    expect(html).toMatch(/<label[^>]*for="trends-docs-search"[^>]*>제목 검색<\/label>/);
    expect(html).toMatch(/<input[^>]*id="trends-docs-search"[^>]*maxlength="100"/i);
    expect(html).not.toContain('trends-docs-preset');
  });

  it('줄마다 "검토 목록에 담기", 이미 담은 문서는 "담음" — 법률안과 공포 법령을 배지로 가른다', () => {
    const html = draw({ sources: SOURCES_OK, seed: seedDocs([docRow(billDoc()), docRow(lawDoc(), 'item-9')], 2) });
    const [bill, law] = rows(html);
    expect(textOf(inside(html, 'trends-docs-count', '</p>'))).toBe('2건');
    expect(bill).toContain('법률안(확정 아님)');
    expect(bill).toMatch(/<button[^>]*data-testid="trends-doc-add"[^>]*>[\s\S]*검토 목록에 담기<\/button>/);
    expect(bill).not.toContain('trends-doc-added');
    expect(law).toContain('공포(확정)');
    expect(textOf(inside(`<li ${law}`, 'trends-doc-added', '</span>'))).toBe('담음');
    expect(law).not.toContain('trends-doc-add"');
    // 두 줄 모두 원문 링크가 있다
    expect(html.match(/data-testid="trends-doc-original"/g)).toHaveLength(2);
  });

  it('주소의 조건대로 눌린 단추와 검색어를 그린다', () => {
    const filter = filterOf({ tab: 'all', type: 'law', days: 90, q: '개인정보' });
    const html = draw({ filter, sources: SOURCES_OK, seed: seedDocs([docRow(lawDoc())]) });
    expect(pressed(html, 'trends-docs-type-law')).toBe('true');
    expect(pressed(html, 'trends-docs-days-90')).toBe('true');
    expect(html.match(/<input[^>]*id="trends-docs-search"[^>]*>/)?.[0]).toContain('value="개인정보"');
  });

  it('요약에서 건 조건(preset)이 있으면 그 조건을 풀어 적고, 종류·기간 단추는 눌리지 않은 것으로 그린다', () => {
    const filter = filterOf({ tab: 'all', preset: 'plenaryPassed', type: 'law', days: 90 });
    const html = draw({ filter, sources: SOURCES_OK, seed: seedDocs([docRow(billDoc({ certainty: 'passed', stage: 'plenary_passed' }))]) });
    expect(textOf(inside(html, 'trends-docs-preset', '</div>'))).toBe('요약에서 고른 조건 최근 7일에 본회의를 통과한 법률안(공포 전 포함) 조건 풀기');
    for (const id of ['trends-docs-type-all', 'trends-docs-type-bill', 'trends-docs-type-law', 'trends-docs-days-7', 'trends-docs-days-30', 'trends-docs-days-90']) {
      expect(pressed(html, id), id).toBe('false');
    }
    expect(html).toContain('data-testid="trends-doc"');
  });

  it('빈 목록 — 조건에 맞는 문서가 없으면 기간·검색어를 바꿔 보라고 알린다', () => {
    const text = textOf(draw({ sources: SOURCES_OK, seed: seedDocs([]) }));
    expect(text).toContain('조건에 맞는 문서가 없습니다');
    expect(text).toContain('기간을 넓히거나 검색어를 바꿔 보세요.');
    expect(text).not.toContain('수집');
    const preset = textOf(draw({ filter: filterOf({ tab: 'all', preset: 'upcoming' }), sources: SOURCES_OK, seed: seedDocs([]) }));
    expect(preset).toContain('요약에서 고른 조건에 맞는 문서가 지금은 없습니다.');
  });

  it('보는 종류의 원천이 수집 전이면 "문서 없음"이 아니라 수집 전이라고 알린다 — 다른 종류만 수집 전이면 그리지 않는다', () => {
    const lawNotStarted = [source('assembly_bill'), notStarted('moleg_law')];
    const law = textOf(draw({ filter: filterOf({ tab: 'all', type: 'law' }), sources: lawNotStarted, seed: seedDocs([]) }));
    expect(law).toContain('아직 수집을 시작하지 않았습니다');
    expect(law).toContain('아스트룸에 문의해 주세요.');
    expect(law).not.toContain('조건에 맞는 문서가 없습니다');
    // 요약의 '공포' 칸으로 들어와도 같다
    expect(textOf(draw({ filter: filterOf({ tab: 'all', preset: 'promulgated' }), sources: lawNotStarted, seed: seedDocs([]) }))).toContain('아직 수집을 시작하지 않았습니다');
    const bill = textOf(draw({ filter: filterOf({ tab: 'all', type: 'bill' }), sources: lawNotStarted, seed: seedDocs([]) }));
    expect(bill).toContain('조건에 맞는 문서가 없습니다');
    expect(bill).not.toContain('수집');
    // 전체를 볼 때는 빠진 문서가 있을 수 있다고 덧붙인다
    expect(textOf(draw({ sources: lawNotStarted, seed: seedDocs([]) }))).toContain('수집 전이거나 멈춘 원천이 있어 빠진 문서가 있을 수 있습니다.');
  });

  it('불러오는 중·오류를 그린다 — 다시 읽기가 실패하면 옛 목록을 지금 것처럼 보이지 않는다', () => {
    expect(draw({ sources: SOURCES_OK })).toMatch(/role="status"[^>]*>[\s\S]*동향을 불러오는 중…/);
    const failed = draw({
      sources: SOURCES_OK,
      seed: (qc, filter) => failQuery(qc, regulatoryDocumentsKey(documentsParams(filter)), page([docRow(billDoc())])),
    });
    expect(failed).toMatch(/<p[^>]*role="alert"[^>]*>동향을 불러오지 못했습니다\. 새로 고침해 보세요\.<\/p>/);
    expect(failed).not.toContain('data-testid="trends-doc"');
    expect(failed).not.toContain('trends-pager');
  });
});

describe('관심 키워드 구역 (T-243, SRS LAW-33)', () => {
  const keywords = (n: number, max = 30) => ({
    keywords: Array.from({ length: n }, (_, i) => ({ id: `k${i + 1}`, keyword: i === 0 ? '개인정보' : `키워드${i + 1}`, createdAt: '2026-12-01T00:00:00.000Z' })),
    max,
  });
  const draw = (open: boolean, seed?: (qc: QueryClient) => void) => render(createElement(TrendsKeywords, { open, onToggle: noop }), { seed });

  it('접혀 있으면 이름과 개수만, 펼치면 목록·지우기·추가 칸과 규칙을 그린다', () => {
    const closed = draw(false, (qc) => qc.setQueryData(REGULATORY_KEYWORDS_KEY, keywords(2)));
    expect(textOf(closed)).toBe('관심 키워드 2/30개');
    expect(closed).toContain('aria-expanded="false"');
    const open = draw(true, (qc) => qc.setQueryData(REGULATORY_KEYWORDS_KEY, keywords(2)));
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('id="trends-keywords-body"');
    expect(textOf(inside(open, 'trends-keyword-list', '</ul>'))).toBe('개인정보 키워드2');
    expect(open).toContain(`aria-label="&#x27;개인정보&#x27; 키워드 지우기"`);
    expect(textOf(open)).toContain('제목에 키워드가 든 법률안과 공포 법령을 검토 항목으로 올립니다. 키워드를 더하면 최근 90일 문서에 바로 맞춰 봅니다.');
    expect(open).toMatch(/<label[^>]*for="trends-keyword-input"[^>]*>새 키워드<\/label>/);
    expect(open).toMatch(/<input[^>]*id="trends-keyword-input"[^>]*maxlength="30"/i);
    expect(textOf(open)).toContain('2~30자, 30개까지 둘 수 있습니다.');
    // 빈 입력으로는 추가할 수 없다
    expect(open).toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*>[\s\S]*추가<\/button>/);
  });

  it('상한까지 찼으면 입력을 잠그고 먼저 지우라고 알린다', () => {
    const html = draw(true, (qc) => qc.setQueryData(REGULATORY_KEYWORDS_KEY, keywords(30)));
    expect(textOf(html)).toContain('관심 키워드 30/30개');
    expect(html).toMatch(/<input[^>]*id="trends-keyword-input"[^>]*disabled=""/);
    expect(textOf(html)).toContain('키워드는 30개까지 둘 수 있습니다. 더하려면 쓰지 않는 키워드를 먼저 지워 주세요.');
    expect(textOf(html)).not.toContain('2~30자');
  });

  it('키워드가 없으면 더해 보라고 알린다', () => {
    const html = draw(true, (qc) => qc.setQueryData(REGULATORY_KEYWORDS_KEY, keywords(0)));
    expect(textOf(html)).toContain('등록한 키워드가 없습니다. 회사 업무와 닿는 낱말을 더해 보세요.');
    expect(html).not.toContain('trends-keyword-list');
    expect(html).toContain('id="trends-keyword-input"');
  });

  it('불러오는 중·오류 — 다시 읽기가 실패하면 옛 목록과 추가 칸을 그리지 않는다', () => {
    expect(draw(true)).toMatch(/<p[^>]*role="status"[^>]*>키워드를 불러오는 중…<\/p>/);
    const failed = draw(true, (qc) => failQuery(qc, REGULATORY_KEYWORDS_KEY, keywords(2)));
    expect(failed).toMatch(/<p[^>]*role="alert"[^>]*>키워드를 불러오지 못했습니다\. 새로 고침해 보세요\.<\/p>/);
    expect(failed).not.toContain('trends-keyword-list');
    expect(failed).not.toContain('id="trends-keyword-input"');
    // 접힌 머리의 개수도 옛 값으로 적지 않는다
    expect(textOf(draw(false, (qc) => failQuery(qc, REGULATORY_KEYWORDS_KEY, keywords(2))))).toBe('관심 키워드');
  });
});

/*
 * 실제 화면에서 본 것: 빈 상태의 설명 칸은 좁아서(max-w-sm) '…아스트룸/에 문의해 주세요.' 처럼 낱말 가운데서 줄이 바뀌었다.
 */
describe('빈 상태의 줄바꿈 (T-243)', () => {
  const NOT_STARTED = [notStarted('assembly_bill'), notStarted('moleg_law')];
  const emptyBox = (html: string) => html.match(/<div class="([^"]*\btext-center\b[^"]*)">/)?.[1].split(/\s+/) ?? [];
  const items = (filter: TrendsFilter, sources: RegulatorySourceStatus[]) =>
    render(createElement(TrendsReviewItems, { filter, onChange: noop, sources, onAddKeyword: noop }), {
      seed: (qc) => qc.setQueryData(regulatoryItemsKey({ state: filter.state, page: 1 }), { items: [], total: 0, page: 1, limit: 20, counts: { open: 0, reviewing: 0, done: 0, dismissed: 0 } }),
    });
  const docs = (filter: TrendsFilter, sources: RegulatorySourceStatus[]) =>
    render(createElement(TrendsDocuments, { filter, onChange: noop, sources, briefingDays: 7 }), {
      seed: (qc) => qc.setQueryData(regulatoryDocumentsKey(documentsParams(filter)), { documents: [], total: 0, page: 1, limit: 20 }),
    });

  it('검토 항목·전체 동향의 빈 상태는 띄어쓰기에서만 줄을 바꾼다 — 수집 전 안내도, 할 일 안내도', () => {
    const drawn = [
      items(filterOf(), NOT_STARTED),
      items(filterOf(), SOURCES_OK),
      items(filterOf({ state: 'done' }), SOURCES_OK),
      docs(filterOf({ tab: 'all' }), NOT_STARTED),
      docs(filterOf({ tab: 'all' }), SOURCES_OK),
      docs(filterOf({ tab: 'all', preset: 'upcoming' }), SOURCES_OK),
    ];
    for (const html of drawn) expect(emptyBox(html), textOf(html).slice(0, 60)).toContain('break-keep');
  });
});
