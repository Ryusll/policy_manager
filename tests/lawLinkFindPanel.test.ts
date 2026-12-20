import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { ArticleSuggestResult } from '../apps/web/src/api/lawLinkFind';
import type { LawLink } from '../apps/web/src/api/lawLinks';
import { ArticleFindResult } from '../apps/web/src/components/law-links/ArticleFindResult';
import { LawLinkEdit, LawLinkEditForm } from '../apps/web/src/components/law-links/LawLinkEdit';
import { LawLinkOrigin } from '../apps/web/src/components/law-links/LawLinkReasonBadges';
import { LawLinksPanel } from '../apps/web/src/components/LawLinksPanel';
import RegisterLawModal from '../apps/web/src/components/RegisterLawModal';
import { lawLinkFindMessages } from '../apps/web/src/i18n/messages.lawLinkFind';
import { messages } from '../apps/web/src/i18n/messages';

/*
 * 조문 패널(걸린 법)에 더한 것 (T-166·T-165·T-156, SRS LAW-26) — 자동 찾기 결과(읽은 버전, 등록되지 않은 법령, 법령 단위 언급),
 * 추천의 까닭 배지와 확정된 연결의 출처·확정 방식, 관계 유형·적용 범위 수정. 그리고 법령 등록 창을 이름으로 여는 것.
 */
const ko = lawLinkFindMessages.ko;
const noop = () => undefined;
const html = (el: ReactElement) => renderToStaticMarkup(el);
const withQuery = (el: ReactElement, qc = new QueryClient()) => html(createElement(QueryClientProvider, { client: qc }, el));
const buttons = (s: string) =>
  [...s.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map((m) => ({ tag: m[0].slice(0, m[0].indexOf('>') + 1), text: m[0].replace(/<[^>]*>/g, '') }));
const piece = (s: string, testid: string) => {
  const at = s.indexOf(`data-testid="${testid}"`);
  return at < 0 ? '' : s.slice(at);
};

const found = (over: Partial<ArticleSuggestResult> = {}): ArticleSuggestResult => ({ created: [], scanned: 0, ...over });
const findResult = (result: ArticleSuggestResult | undefined, error: unknown = null, busy = false) =>
  withQuery(createElement(ArticleFindResult, { result, error, busy, onRescan: noop }));

describe('조문 패널의 자동 찾기 결과 (T-166·T-165)', () => {
  it('아직 찾지 않았으면 아무것도 그리지 않는다', () => {
    expect(findResult(undefined)).toBe('');
  });

  it('훑은 버전 — 시행 중인 버전을 읽었는지, 시행 중인 버전이 없어 가장 최근 버전을 읽었는지', () => {
    const current = findResult(found({ scanned: 2, scannedVersion: { id: 'V3', versionNum: 3, basis: 'current' } }));
    expect(piece(current, 'article-find-version')).toMatch(/^data-testid="article-find-version">시행 중인 버전\(v3\)을 읽었습니다\.</);
    const latest = findResult(found({ scanned: 2, scannedVersion: { id: 'V2', versionNum: 2, basis: 'latest' } }));
    expect(piece(latest, 'article-find-version')).toMatch(/^data-testid="article-find-version">시행 중인 버전이 없어 가장 최근 버전\(v2\)을 읽었습니다\.</);
    expect(findResult(found({ scannedVersion: null }))).toContain(ko['lawLinkFind.scanned.none']);
    // 이 값을 싣지 않는 서버의 응답에는 버전 줄이 없다
    expect(findResult(found({ scanned: 2 }))).not.toContain('data-testid="article-find-version"');
  });

  it('새 추천이 생겼으면 그 수를, 없으면 까닭을 알린다(role=status)', () => {
    const made = findResult(found({ created: [{}, {}] as LawLink[], scanned: 2 }));
    expect(made).toMatch(/<div role="status"[^>]*emerald[^>]*><p>추천 2건을 새로 만들었습니다\./);
    expect(findResult(found({ scanned: 3 }))).toContain('법령 인용 3곳을 찾았지만 새 추천은 없습니다.');
    expect(findResult(found())).toContain(ko['lawLinkFind.article.none']);
  });

  it('등록되지 않은 법령과 법령 단위 언급을 규정 전체 찾기와 같은 조각으로 보인다', () => {
    const s = findResult(
      found({
        scanned: 1,
        unregistered: [{ name: '산업안전보건법', count: 2 }],
        mentions: [{ lawId: 'LAW1', lawName: '근로기준법', evidenceText: '근로기준법에 준하여 정한다.' }],
      }),
    );
    const notes = piece(s, 'law-find-notes');
    expect(piece(notes, 'law-find-unregistered')).toContain('산업안전보건법');
    expect(piece(notes, 'law-find-unregistered')).toContain('인용 2곳');
    expect(buttons(notes).map((b) => b.tag.match(/aria-label="([^"]*)"/)?.[1])).toEqual(['산업안전보건법 등록']);
    expect(piece(notes, 'law-find-mentions')).toContain('조 번호 없이 이름만 언급한 법령 1개 — 그 법령이 개정되면 확인 알림을 받습니다.');
    expect(piece(notes, 'law-find-mentions')).toContain('근로기준법에 준하여 정한다.');
    // 둘 다 없거나 서버가 싣지 않았으면 그리지 않는다
    expect(findResult(found({ scanned: 1 }))).not.toContain('data-testid="law-find-notes"');
  });

  it('새 추천이 없고 등록되지 않은 법령이 있으면 찾지 못했다고 하지 않고 등록하라고 알린다', () => {
    const s = findResult(found({ scanned: 0, unregistered: [{ name: '산업안전보건법', count: 2 }] }));
    expect(s).toContain(ko['lawLinkFind.article.unregistered']);
    expect(s).not.toContain(ko['lawLinkFind.article.none']);
  });

  it('찾는 중에는 법령 등록을 열지 않는다', () => {
    const s = findResult(found({ unregistered: [{ name: '산업안전보건법', count: 2 }] }), null, true);
    expect(buttons(s)[0].tag).toContain('disabled=""');
  });

  it('찾지 못했으면 알림(role=alert) — 서버가 사람에게 쓴 글이면 그 글, 아니면 무엇을 하면 되는지', () => {
    const fallback = findResult(undefined, { response: { status: 404, data: { message: 'Cannot POST /api/law-links/suggest' } } });
    expect(fallback).toMatch(new RegExp(`<p role="alert"[^>]*>${ko['lawLinkFind.article.failed']}</p>`));
    expect(fallback).not.toContain('/api/');
    const told = findResult(undefined, { response: { status: 404, data: { message: '조문을 찾을 수 없습니다.' } } });
    expect(told).toMatch(/<p role="alert"[^>]*>조문을 찾을 수 없습니다\.<\/p>/);
  });
});

describe('연결 한 줄의 출처 표시 (T-166)', () => {
  const origin = (link: Parameters<typeof LawLinkOrigin>[0]['link']) => html(createElement(LawLinkOrigin, { link }));

  it('추천 — 까닭 배지를 보인다. 기록이 없는 옛 추천은 기록 없음, 서버가 값을 싣지 않았으면 아무것도 없다', () => {
    const same = origin({ confirmState: 'suggested', suggestDetail: { rule: 'article', via: 'same', explicit: false } });
    expect(same).toContain('data-testid="law-link-reasons"');
    expect(same).toMatch(/<span data-reason="same"[^>]*>같은 법<\/span>/);
    expect(same).not.toContain('data-testid="law-link-origin"');
    expect(origin({ confirmState: 'suggested', suggestDetail: { rule: 'range', via: 'abbr', explicit: true } })).toMatch(
      /data-reason="explicit"[^>]*>명시 인용<\/span><span data-reason="abbr"[^>]*>약칭<\/span><span data-reason="range"[^>]*>범위 인용<\/span>/,
    );
    expect(origin({ confirmState: 'suggested', suggestDetail: null })).toMatch(/data-reason="unknown"[^>]*>찾은 방식 기록 없음</);
    expect(origin({ confirmState: 'suggested' })).toBe('');
  });

  it('확정 — 추천 출처와 확정 방식을 보인다(자동 찾기·직접 연결 / 하나씩·한꺼번에)', () => {
    const bulk = origin({ confirmState: 'confirmed', suggestSource: 'pattern', confirmMethod: 'bulk', suggestDetail: { rule: 'article', via: 'name', explicit: true } });
    expect(piece(bulk, 'law-link-origin')).toContain('자동 찾기 · 한꺼번에 확정');
    expect(bulk).toContain(`<span class="sr-only">${ko['lawLinkFind.origin.label']} </span>`);
    expect(bulk).not.toContain('data-reason='); // 확정된 연결에는 까닭 배지를 달지 않는다
    expect(origin({ confirmState: 'confirmed', suggestSource: 'person', confirmMethod: 'single' })).toContain('직접 연결 · 하나씩 확정');
    expect(origin({ confirmState: 'confirmed', suggestSource: null, confirmMethod: null })).toContain('연결 경로 기록 없음 · 확정 방식 기록 없음');
    expect(origin({ confirmState: 'confirmed' })).toBe('');
  });

  it("연결 경로 줄은 바로 위 근거 판 줄('출처 v1')과 같은 낱말을 쓰지 않는다 — 한 연결에서 '출처'가 두 뜻으로 읽히지 않게", () => {
    const en = lawLinkFindMessages.en;
    expect(messages.ko['evidenceSource.label']).toContain('출처');
    expect(messages.en['evidenceSource.label']).toContain('Source');
    for (const key of ['lawLinkFind.origin.label', 'lawLinkFind.source.unknown'] as const) {
      expect(ko[key]).not.toContain('출처');
      expect(en[key]).not.toMatch(/source/i);
    }
  });

  it('반려한 연결에는 아무것도 보이지 않는다', () => {
    expect(origin({ confirmState: 'rejected', suggestSource: 'pattern', confirmMethod: null, suggestDetail: { rule: 'article', via: 'name', explicit: true } })).toBe('');
  });
});

describe('관계 유형·적용 범위 수정 칸 (T-166)', () => {
  const form = (over: Partial<Parameters<typeof LawLinkEditForm>[0]> = {}) =>
    html(
      createElement(LawLinkEditForm, {
        idPrefix: 'law-link-edit-K1',
        draft: { relationType: 'obligation', scope: '정규직에 한함' },
        onChange: noop,
        canSave: true,
        busy: false,
        error: null,
        onSave: noop,
        onCancel: noop,
        ...over,
      }),
    );

  it('접혀 있을 때는 적용 범위(있으면)와 여는 단추만 — 반려한 연결에는 두지 않는다', () => {
    const closed = (over: Partial<Pick<LawLink, 'scope' | 'confirmState'>> = {}) =>
      withQuery(createElement(LawLinkEdit, { link: { id: 'K1', relationType: 'citation', scope: null, confirmState: 'suggested', ...over }, onSaved: noop }));
    const plain = closed();
    expect(buttons(plain).map((b) => b.text)).toEqual(['관계·범위 수정']);
    expect(plain).not.toContain('적용 범위:');
    expect(plain).not.toContain('data-testid="law-link-edit"');
    expect(closed({ scope: ' 정규직에 한함 ', confirmState: 'confirmed' })).toContain('적용 범위: 정규직에 한함');
    expect(closed({ confirmState: 'rejected' })).toBe('');
  });

  it('관계 유형은 다섯 가지에서 고르고 지금 값이 골라져 있다, 적용 범위는 서버 상한(500자)까지', () => {
    const s = form();
    expect([...s.matchAll(/<option value="([^"]*)"( selected="")?>([^<]*)<\/option>/g)].map((m) => [m[1], m[3], Boolean(m[2])])).toEqual([
      ['delegation', '위임', false],
      ['application', '준용', false],
      ['citation', '인용', false],
      ['obligation', '의무', true],
      ['reference', '참고', false],
    ]);
    expect(s).toMatch(/<label[^>]*for="law-link-edit-K1-relation">관계 유형<\/label>/);
    expect(s).toMatch(/<label[^>]*for="law-link-edit-K1-scope">적용 범위<\/label>/);
    expect(s).toMatch(/<input id="law-link-edit-K1-scope"[^>]*value="정규직에 한함"/);
    expect(s).toMatch(/<input id="law-link-edit-K1-scope"[^>]*maxLength="500"/);
  });

  it("'참고'이거나 범위를 적으면 개정 후보 본문을 자동으로 고치지 않는다는 것을 적어 둔다", () => {
    expect(ko['lawLinkFind.edit.hint']).toContain('자동으로 고치지 않습니다');
    expect(form()).toContain('자동으로 고치지 않습니다');
  });

  it('바뀐 것이 없으면 저장이 눌리지 않고, 저장 중에는 저장 중…으로 막힌다. 실패는 칸 안 알림', () => {
    const tag = (s: string, text: string) => buttons(s).find((b) => b.text === text)?.tag ?? '';
    expect(tag(form(), '저장')).not.toContain('disabled=""');
    expect(tag(form({ canSave: false }), '저장')).toContain('disabled=""');
    const busy = form({ busy: true });
    expect(tag(busy, '저장 중…')).toContain('disabled=""');
    expect(tag(busy, '취소')).toContain('disabled=""');
    expect(busy).toMatch(/<select[^>]*disabled=""/);
    expect(form()).not.toContain('role="alert"');
    expect(form({ error: ko['lawLinkFind.edit.failed'] })).toMatch(new RegExp(`<p role="alert"[^>]*>${ko['lawLinkFind.edit.failed']}</p>`));
  });
});

describe('조문 패널(걸린 법) — 연결 목록 (T-166)', () => {
  const link = (over: Partial<LawLink>): LawLink => ({
    id: 'K1',
    tenantId: 'T1',
    lawArticleId: 'LA60',
    articleId: 'A1',
    relationType: 'citation',
    scope: null,
    evidenceText: '「근로기준법」 제60조에 따라',
    evidenceVersionId: null,
    evidenceFromBody: true,
    confidence: 0.9,
    confirmState: 'suggested',
    confirmedBy: null,
    confirmedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    lawArticle: { id: 'LA60', label: '제60조', title: '연차 유급휴가', law: { id: 'LAW1', lawName: '근로기준법' } },
    ...over,
  });
  const panel = (links: LawLink[], props: Partial<Parameters<typeof LawLinksPanel>[0]> = {}) => {
    const qc = new QueryClient();
    qc.setQueryData(['law-links', 'by-article', 'A1', 'V1'], links);
    return withQuery(createElement(LawLinksPanel, { articleId: 'A1', currentVersionId: 'V1', canEdit: true, ...props }), qc);
  };
  /** 연결 한 줄씩 */
  const linkRows = (s: string) =>
    s
      .split('<li class="border border-gray-200 rounded px-2 py-1.5 bg-gray-50/60">')
      .slice(1)
      .map((chunk) => chunk.slice(0, chunk.indexOf('</li>')));

  it('추천에는 까닭 배지, 확정된 연결에는 출처·확정 방식, 반려한 연결에는 둘 다 없다 — 수정 칸은 반려가 아닌 줄에만', () => {
    const rows = linkRows(
      panel([
        link({ id: 'K1', suggestSource: 'pattern', suggestDetail: { rule: 'article', via: 'same', explicit: false }, confirmMethod: null }),
        link({ id: 'K2', confirmState: 'confirmed', suggestSource: 'pattern', suggestDetail: { rule: 'article', via: 'name', explicit: true }, confirmMethod: 'bulk', scope: '정규직에 한함' }),
        link({ id: 'K3', confirmState: 'rejected', suggestSource: 'pattern', suggestDetail: null, confirmMethod: null }),
      ]),
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/data-testid="law-link-reasons"><span data-reason="same"[^>]*>같은 법<\/span>/);
    expect(rows[0]).not.toContain('data-testid="law-link-origin"');
    expect(rows[0]).toContain('관계·범위 수정');

    expect(piece(rows[1], 'law-link-origin')).toContain('자동 찾기 · 한꺼번에 확정');
    expect(rows[1]).not.toContain('data-testid="law-link-reasons"');
    expect(rows[1]).toContain('적용 범위: 정규직에 한함');
    expect(rows[1]).toContain('관계·범위 수정');

    expect(rows[2]).not.toContain('data-testid="law-link-reasons"');
    expect(rows[2]).not.toContain('data-testid="law-link-origin"');
    expect(rows[2]).not.toContain('관계·범위 수정');
  });

  it('이 값을 싣지 않는 서버의 응답에도 목록은 그대로 그린다 — 배지·출처만 없다', () => {
    const rows = linkRows(panel([link({ id: 'K1' }), link({ id: 'K2', confirmState: 'confirmed' })]));
    expect(rows).toHaveLength(2);
    expect(rows.join('')).not.toContain('data-testid="law-link-reasons"');
    expect(rows.join('')).not.toContain('data-testid="law-link-origin"');
    expect(rows[0]).toContain('근로기준법 제60조');
  });

  it("'규정 전체 찾기'는 여는 길을 넘겨받았을 때만 둔다. 열람자에게는 패널 자체가 없다", () => {
    const names = (s: string) => buttons(s).map((b) => b.text);
    expect(names(panel([], { onFindPolicy: noop }))).toContain('규정 전체 찾기');
    expect(names(panel([]))).not.toContain('규정 전체 찾기');
    expect(panel([link({})], { canEdit: false, onFindPolicy: noop })).toBe('');
  });
});

describe('법령 등록 창을 이름으로 연다 (T-166)', () => {
  const modal = (props: Partial<Parameters<typeof RegisterLawModal>[0]> = {}) => withQuery(createElement(RegisterLawModal, { onClose: noop, ...props }));
  const searchInput = (s: string) => s.match(/<input[^>]*class="input w-full pl-8 text-sm"[^>]*>/)?.[0] ?? '';

  it('받은 법령 이름이 검색 칸에 들어 있다 — 앞뒤 공백은 뗀다. 이름 없이 열면 빈 칸이다', () => {
    expect(searchInput(modal({ initialQuery: ' 산업안전보건법 ' }))).toContain('value="산업안전보건법"');
    expect(searchInput(modal())).toContain('value=""');
  });

  it('검색 칸 상한(200자)을 넘는 이름은 잘라 넣는다 — 넘으면 서버가 검색을 거절한다', () => {
    const value = searchInput(modal({ initialQuery: '가'.repeat(250) })).match(/value="([^"]*)"/)?.[1] ?? '';
    expect(value).toHaveLength(200);
  });
});
