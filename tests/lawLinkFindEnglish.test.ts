import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

// 영어 화면으로 그린다. 서버에서 그릴 때는 저장해 둔 언어를 읽지 않아 늘 한국어이므로 언어 저장소를 영어로 바꿔 끼운다
vi.mock('../apps/web/src/stores/localeStore', () => {
  const state = { locale: 'en', setLocale: () => undefined };
  return { useLocaleStore: (select: (s: typeof state) => unknown) => select(state) };
});

import type { SuggestedLinkRow } from '../apps/web/src/api/lawLinkFind';
import type { LawLink } from '../apps/web/src/api/lawLinks';
import { LawLinksPanel } from '../apps/web/src/components/LawLinksPanel';
import { ArticleFindResult } from '../apps/web/src/components/law-links/ArticleFindResult';
import { BulkConfirmDialog } from '../apps/web/src/components/law-links/BulkConfirmDialog';
import { LawLinkEditForm } from '../apps/web/src/components/law-links/LawLinkEdit';
import { LawLinkOrigin } from '../apps/web/src/components/law-links/LawLinkReasonBadges';
import { PolicyLawFindView } from '../apps/web/src/components/law-links/PolicyLawFindView';
import { lawLinkFindMessages } from '../apps/web/src/i18n/messages.lawLinkFind';
import type { BulkPhase } from '../apps/web/src/lib/lawLinkBulk';
import type { FindView } from '../apps/web/src/lib/lawLinkFind';

/*
 * 영어 화면의 법령 인용 찾기 (T-166 검토 반영) — 새 조각에 한국어가 섞여 나오지 않는지, 조문 패널의 관계 유형 이름이 바로 아래 수정 칸의
 * 선택지와 같은 말로 나오는지. 조문 패널의 나머지 기존 문구는 아직 한국어로 박혀 있다(후속 작업) — 여기서는 보지 않는다.
 */
const en = lawLinkFindMessages.en;
const noop = () => undefined;
const html = (el: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: new QueryClient() }, el)));
/** 한글 음절이 든 조각 — 없어야 한다 */
const hangul = (s: string) => s.match(/[^<>]*[가-힣][^<>]*/g) ?? [];

const row = (over: Partial<SuggestedLinkRow> = {}): SuggestedLinkRow => ({
  id: 'L1',
  articleId: 'A1',
  articleLabel: 'Article 1 (Purpose)',
  articleOrder: 1,
  lawId: 'LAW1',
  lawName: 'Labor Standards Act',
  lawArticleId: 'LA60',
  lawArticleLabel: 'Article 60',
  evidenceText: 'under Article 60 of the Labor Standards Act',
  relationType: 'citation',
  scope: 'regular employees only',
  confidence: 0.9,
  suggestSource: 'pattern',
  suggestDetail: { rule: 'range', via: 'abbr', explicit: true },
  explicit: true,
  isNew: true,
  ...over,
});
const ready: FindView = {
  status: 'ready',
  summary: { articles: 12, created: 1, scanned: 4, mentions: 1, unregistered: [{ name: 'Occupational Safety and Health Act', count: 2 }], truncated: true },
  rows: [row(), row({ id: 'L2', explicit: false, isNew: false, evidenceText: null, suggestDetail: { rule: 'list', via: 'same', explicit: false, negated: true } }), row({ id: 'L3', suggestDetail: null, explicit: false })],
};
const findWindow = (view: FindView, over: Partial<Parameters<typeof PolicyLawFindView>[0]> = {}) =>
  html(
    createElement(PolicyLawFindView, {
      policyTitle: 'HR-01 Work rules',
      view,
      error: null,
      rescanning: false,
      listRefreshing: false,
      listFailed: false,
      unchecked: new Set<string>(),
      onToggle: noop,
      onSelectAll: noop,
      onClearAll: noop,
      onRescan: noop,
      onRegister: noop,
      onOpenArticle: noop,
      onBulk: noop,
      onClose: noop,
      locked: false,
      ...over,
    }),
  );

describe('영어 화면 — 법령 인용 찾기의 새 조각에 한국어가 섞이지 않는다 (T-166)', () => {
  it('찾기 창 — 결과(잘림 안내·등록되지 않은 법령·법령 단위 언급·추천 목록), 찾는 중, 실패, 빈 결과', () => {
    const shown = findWindow(ready, { listRefreshing: true, listFailed: true });
    expect(hangul(shown)).toEqual([]);
    expect(shown).toContain(en['lawLinkFind.truncated']);
    expect(shown).toContain(en['lawLinkFind.desc']);
    expect(hangul(findWindow({ status: 'loading' }))).toEqual([]);
    expect(hangul(findWindow({ status: 'error' }, { error: en['lawLinkFind.scanFailed'] }))).toEqual([]);
    const empty = findWindow({ status: 'ready', summary: { ...ready.summary, scanned: 0, mentions: 0, unregistered: [], truncated: false }, rows: [] });
    expect(hangul(empty)).toEqual([]);
    expect(empty).toContain(en['lawLinkFind.empty.none']);
  });

  it('확인 창 — 여섯 단계 모두. 미리 보기를 못 받았을 때는 빠져나갈 길도 영어로 적는다', () => {
    const preview = { confirmable: 2, skipped: 3, skippedDetail: { notExplicit: 1, notSuggested: 1, notFound: 1 }, candidates: 1 };
    const result = { confirmed: 2, skipped: 1, skippedDetail: { notExplicit: 1, notSuggested: 0, notFound: 0 }, candidates: 1, failed: true };
    const dialog = (phase: BulkPhase, error: string | null = null) =>
      html(createElement(BulkConfirmDialog, { phase, preview: phase === 'previewing' || phase === 'previewFailed' ? undefined : preview, result: phase === 'done' ? result : undefined, error, onRetryPreview: noop, onConfirm: noop, onClose: noop }));
    for (const phase of ['previewing', 'ready', 'confirming', 'done'] as const) expect(hangul(dialog(phase)), phase).toEqual([]);
    expect(hangul(dialog('confirmFailed', en['lawLinkFind.confirmFailed']))).toEqual([]);
    const failed = dialog('previewFailed', en['lawLinkFind.preview.failed']);
    expect(hangul(failed)).toEqual([]);
    expect(failed).toContain(en['lawLinkFind.preview.failedHint']);
    expect(dialog('ready')).toContain('not explicit, or no longer cited in the text: 1');
  });

  it('조문 패널에 더한 조각 — 찾기 결과, 출처 줄, 관계·범위 수정 칸', () => {
    const found = { created: [], scanned: 2, scannedVersion: { id: 'V2', versionNum: 2, basis: 'latest' as const }, unregistered: [{ name: 'Occupational Safety and Health Act', count: 1 }], mentions: [{ lawId: 'LAW1', lawName: 'Labor Standards Act', evidenceText: 'as set out in the Labor Standards Act' }] };
    expect(hangul(html(createElement(ArticleFindResult, { result: found, error: null, busy: false, onRescan: noop })))).toEqual([]);
    expect(hangul(html(createElement(ArticleFindResult, { result: undefined, error: new Error('Network Error'), busy: false, onRescan: noop })))).toEqual([]);
    expect(hangul(html(createElement(LawLinkOrigin, { link: { confirmState: 'confirmed', suggestSource: 'pattern', confirmMethod: 'bulk' } })))).toEqual([]);
    expect(hangul(html(createElement(LawLinkOrigin, { link: { confirmState: 'suggested', suggestDetail: null } })))).toEqual([]);
    const form = html(
      createElement(LawLinkEditForm, { idPrefix: 'law-link-edit-K1', draft: { relationType: 'citation', scope: '' }, onChange: noop, canSave: true, busy: false, error: en['lawLinkFind.edit.failed'], onSave: noop, onCancel: noop }),
    );
    expect(hangul(form)).toEqual([]);
  });
});

describe('영어 화면 — 조문 패널의 관계 유형 이름 (T-166)', () => {
  const link = (over: Partial<LawLink>): LawLink => ({
    id: 'K1',
    tenantId: 'T1',
    lawArticleId: 'LA60',
    articleId: 'A1',
    relationType: 'citation',
    scope: null,
    evidenceText: null,
    evidenceVersionId: null,
    evidenceFromBody: true,
    confidence: 0.9,
    confirmState: 'suggested',
    confirmedBy: null,
    confirmedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    lawArticle: { id: 'LA60', label: 'Article 60', title: 'Annual leave', law: { id: 'LAW1', lawName: 'Labor Standards Act' } },
    ...over,
  });

  it('연결 줄의 관계 유형이 바로 아래 수정 칸의 선택지와 같은 말(영어)로 나온다 — 한 줄에 두 언어가 섞이지 않는다', () => {
    const qc = new QueryClient();
    qc.setQueryData(['law-links', 'by-article', 'A1', 'V1'], [link({}), link({ id: 'K2', relationType: 'application', confirmState: 'confirmed' })]);
    const s = renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(LawLinksPanel, { articleId: 'A1', currentVersionId: 'V1', canEdit: true })));
    const rows = s
      .split('<li class="border border-gray-200 rounded px-2 py-1.5 bg-gray-50/60">')
      .slice(1)
      .map((chunk) => chunk.slice(0, chunk.indexOf('</li>')));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain(`>${en['lawLinkFind.relation.citation']}</span>`);
    expect(rows[1]).toContain(`>${en['lawLinkFind.relation.application']}</span>`);
    expect(rows.join('')).not.toMatch(/>(위임|준용|인용|의무|참고)<\/span>/);
  });
});
