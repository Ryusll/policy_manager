import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { SuggestedLinkRow } from '../apps/web/src/api/lawLinkFind';
import type { FindView } from '../apps/web/src/lib/lawLinkFind';
import { PolicyLawFindView } from '../apps/web/src/components/law-links/PolicyLawFindView';
import { BulkConfirmDialog } from '../apps/web/src/components/law-links/BulkConfirmDialog';
import { LawFindNotes } from '../apps/web/src/components/law-links/LawFindNotes';
import { lawLinkFindMessages } from '../apps/web/src/i18n/messages.lawLinkFind';

/*
 * 규정 전체 법령 인용 찾기 창과 한꺼번에 확정 확인 창의 그림 (T-166, SRS LAW-26) — 받은 상태만 그리는 부품이라 조회 없이 그려 본다.
 * 화면 시험 환경(브라우저)이 없어 서버 쪽 그리기(renderToStaticMarkup)로 본다 — 누르기는 `lawLinkFind.test.ts` 의 계산 시험이 맡는다.
 */
const ko = lawLinkFindMessages.ko;
const noop = () => undefined;
const html = (el: ReactElement) => renderToStaticMarkup(el);
/** 그린 글 안의 따옴표·부등호는 바뀌어 나온다 */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
/** 단추 — 여는 태그와 글(아이콘은 뺀다) */
const buttons = (s: string) =>
  [...s.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map((m) => ({ tag: m[0].slice(0, m[0].indexOf('>') + 1), text: m[0].replace(/<[^>]*>/g, '') }));
const button = (s: string, text: string) => {
  const found = buttons(s).filter((b) => b.text === text);
  expect(found, `단추 '${text}'`).toHaveLength(1);
  return found[0].tag;
};
const disabled = (tag: string) => tag.includes('disabled=""');
/** 추천 한 줄씩 — 고를 수 있는 줄인지, 체크 칸, 줄의 글 */
const rowsOf = (s: string) =>
  s
    .split('data-testid="law-find-row"')
    .slice(1)
    .map((chunk) => {
      const body = chunk.slice(0, chunk.indexOf('</li>'));
      return { explicit: body.startsWith(' data-explicit="true"'), input: body.match(/<input[^>]*>/)?.[0] ?? '', body };
    });
const groupsOf = (s: string) => s.split('data-testid="law-find-group"').slice(1);
const piece = (s: string, testid: string) => {
  const at = s.indexOf(`data-testid="${testid}"`);
  return at < 0 ? '' : s.slice(at);
};

let seq = 0;
const row = (over: Partial<SuggestedLinkRow> = {}): SuggestedLinkRow => ({
  id: `L${++seq}`,
  articleId: 'A1',
  articleLabel: '제1조(목적)',
  articleOrder: 1,
  lawId: 'LAW1',
  lawName: '근로기준법',
  lawArticleId: 'LA60',
  lawArticleLabel: '제60조',
  evidenceText: '「근로기준법」 제60조에 따라 연차를 준다.',
  relationType: 'citation',
  scope: null,
  confidence: 0.9,
  suggestSource: 'pattern',
  suggestDetail: { rule: 'article', via: 'name', explicit: true },
  explicit: true,
  isNew: false,
  ...over,
});
const loose = (over: Partial<SuggestedLinkRow> = {}) => row({ explicit: false, suggestDetail: { rule: 'article', via: 'same', explicit: false }, ...over });

type Summary = Extract<FindView, { status: 'ready' }>['summary'];
const ready = (rows: SuggestedLinkRow[], summary: Partial<Summary> = {}): FindView => ({
  status: 'ready',
  summary: { articles: 12, created: 3, scanned: 7, mentions: 0, unregistered: [], truncated: false, ...summary },
  rows,
});
const base = {
  policyTitle: 'HR-01 취업규칙',
  error: null as string | null,
  rescanning: false,
  listRefreshing: false,
  listFailed: false,
  unchecked: new Set<string>() as ReadonlySet<string>,
  onToggle: noop,
  onSelectAll: noop,
  onClearAll: noop,
  onRescan: noop,
  onRegister: noop,
  onBulk: noop,
  onClose: noop,
  locked: false,
};
const find = (view: FindView, over: Partial<Parameters<typeof PolicyLawFindView>[0]> = {}) => html(createElement(PolicyLawFindView, { ...base, view, ...over }));

describe('규정 전체 법령 인용 찾기 창 — 상태 (T-166)', () => {
  it('찾는 중 — 이름 붙은 창, 찾는 중 안내만 있고 요약·목록·확정 단추는 없다. 다시 찾기는 눌리지 않고 닫기는 눌린다', () => {
    const s = find({ status: 'loading' });
    expect(s).toMatch(/<div tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="law-find-title"/);
    expect(s).toContain('<h2 id="law-find-title"');
    expect(s).toContain('법령 인용 찾기');
    expect(s).toContain('HR-01 취업규칙');
    expect(s).toContain(ko['lawLinkFind.scanning']);
    expect(s).not.toContain('data-testid="law-find-summary"');
    expect(s).not.toContain('data-testid="law-find-bulk"');
    expect(s).not.toContain('role="alert"');
    expect(disabled(button(s, '다시 찾기'))).toBe(true);
    expect(disabled(button(s, '닫기'))).toBe(false);
  });

  it('찾지 못함 — 무엇을 하면 되는지를 알림(role=alert)으로, 다시 찾기가 눌린다', () => {
    const s = find({ status: 'error' }, { error: ko['lawLinkFind.scanFailed'] });
    expect(s).toMatch(new RegExp(`<p role="alert"[^>]*>${ko['lawLinkFind.scanFailed']}</p>`));
    expect(s).not.toContain(ko['lawLinkFind.scanning']);
    expect(s).not.toContain('data-testid="law-find-summary"');
    expect(disabled(button(s, '다시 찾기'))).toBe(false);
  });

  it('결과 — 요약 줄에 읽은 조문 수·찾은 인용·새 추천 수·법령만 언급한 곳 수', () => {
    const s = piece(find(ready([row()], { articles: 12, scanned: 7, created: 3, mentions: 2 })), 'law-find-summary');
    const items = [...s.slice(0, s.indexOf('</ul>')).matchAll(/<li[^>]*>([^<]*)<\/li>/g)].map((m) => m[1]);
    expect(items).toEqual(['읽은 조문 12개', '찾은 인용 7곳', '새 추천 3건', '법령 이름만 언급한 곳 2곳']);
  });

  it('조문이 많아 잘렸으면 알린다 — 잘리지 않았으면 없다', () => {
    expect(find(ready([row()], { truncated: true }))).toContain(ko['lawLinkFind.truncated']);
    expect(find(ready([row()]))).not.toContain('data-testid="law-find-truncated"');
  });

  it('다시 찾는 중 — 앞 결과를 그대로 보이고 단추는 찾는 중…으로 막힌다, 고르기·확정도 막힌다', () => {
    const s = find(ready([row()]), { rescanning: true });
    expect(s).toContain('data-testid="law-find-summary"');
    expect(disabled(button(s, '찾는 중…'))).toBe(true);
    expect(disabled(rowsOf(s)[0].input)).toBe(true);
    expect(disabled(button(s, '선택한 1건 확정'))).toBe(true);
    expect(disabled(button(s, '닫기'))).toBe(false);
  });

  it('결과를 본 채 다시 찾다 실패 — 앞 결과 위에 알림을 보인다', () => {
    const s = find(ready([row()]), { error: ko['lawLinkFind.scanFailed'] });
    expect(s).toContain('role="alert"');
    expect(rowsOf(s)).toHaveLength(1);
  });

  it("확정하는 중(locked) — 닫기 둘·다시 찾기·고르기·확정·'조문 열기'가 모두 막힌다", () => {
    const s = find(ready([row()]), { locked: true, onOpenArticle: noop });
    expect(s).toMatch(/<button type="button" disabled="" aria-label="닫기"/);
    expect(disabled(button(s, '닫기'))).toBe(true);
    expect(disabled(button(s, '다시 찾기'))).toBe(true);
    expect(disabled(rowsOf(s)[0].input)).toBe(true);
    expect(disabled(button(s, '선택한 1건 확정'))).toBe(true);
    // 창이 내려가면 확정 결과(생긴 개정 후보·실패 안내)를 볼 곳이 없다 — 키보드로도 가지 못하게 막는다
    expect(disabled(button(s, '조문 열기'))).toBe(true);
    expect(disabled(button(find(ready([row()]), { onOpenArticle: noop }), '조문 열기'))).toBe(false);
    // 다시 찾는 중에는 막지 않는다 — 떠나도 잃는 것이 없다
    expect(disabled(button(find(ready([row()]), { rescanning: true, onOpenArticle: noop }), '조문 열기'))).toBe(false);
  });

  it('확정 뒤 목록을 새로 받는 중·받지 못함 — 받는 중에는 확정을 막고, 못 받았으면 알린다', () => {
    const refreshing = find(ready([row()]), { listRefreshing: true });
    expect(refreshing).toMatch(new RegExp(`<p role="status"[^>]*>${ko['lawLinkFind.list.refreshing']}</p>`));
    expect(disabled(button(refreshing, '선택한 1건 확정'))).toBe(true);
    const failed = find(ready([row()]), { listFailed: true });
    expect(failed).toMatch(new RegExp(`<p role="alert"[^>]*>${ko['lawLinkFind.list.refreshFailed']}</p>`));
    expect(find(ready([row()]))).toMatch(/<p role="status"[^>]*><\/p>/);
  });

  it('이 창 위에 뜨는 창(확정 확인·법령 등록)을 함께 그린다', () => {
    expect(find(ready([row()]), { children: createElement('div', { id: 'over' }) })).toContain('<div id="over"></div>');
  });
});

describe('규정 전체 법령 인용 찾기 창 — 추천 목록과 미리 선택 (T-166)', () => {
  const a2 = { articleId: 'A2', articleLabel: '제2조(정의)', articleOrder: 2 };
  const a7 = { articleId: 'A7', articleLabel: '제7조(연차휴가)', articleOrder: 7 };
  const rows = [
    row({ id: 'e1', ...a2 }),
    loose({ id: 'n1', ...a2, lawArticleLabel: '제61조', evidenceText: '같은 법 제61조' }),
    row({ id: 'e2', ...a7, lawName: '남녀고용평등법', lawArticleLabel: '제19조', isNew: true, relationType: 'obligation', scope: ' 정규직에 한함 ' }),
  ];

  it('조문별로 묶어 조문 표기와 추천 수를 보인다', () => {
    const groups = groupsOf(find(ready(rows)));
    expect(groups).toHaveLength(2);
    expect(groups[0]).toContain('제2조(정의)');
    expect(groups[0]).toContain('추천 2건');
    expect(groups[1]).toContain('제7조(연차휴가)');
    expect(groups[1]).toContain('추천 1건');
    expect(rowsOf(groups[0])).toHaveLength(2);
  });

  it("명시 인용은 미리 선택돼 있다. 아닌 줄은 선택되지 않고 고를 수 없으며 '하나씩 확인해 확정'이라고 적는다", () => {
    const [e1, n1, e2] = rowsOf(find(ready(rows)));
    expect(e1.explicit).toBe(true);
    expect(e1.input).toContain('checked=""');
    expect(disabled(e1.input)).toBe(false);
    expect(e1.body).not.toContain('하나씩 확인해 확정');

    expect(n1.explicit).toBe(false);
    expect(n1.input).not.toContain('checked');
    expect(disabled(n1.input)).toBe(true);
    expect(n1.body).toContain('하나씩 확인해 확정');
    // 흐리게 — 법령 이름이 회색으로 낮아진다(고를 수 있는 줄은 짙은 글)
    expect(n1.body).toContain('font-medium break-words text-gray-500');
    expect(e1.body).toContain('font-medium break-words text-gray-900');

    expect(e2.input).toContain('checked=""');
  });

  it('한 줄에 법령 이름과 조항, 근거 문구, 관계 유형, 까닭 배지, 적용 범위, 새 추천 표시', () => {
    const [e1, n1, e2] = rowsOf(find(ready(rows)));
    expect(e1.body).toContain('근로기준법 제60조');
    expect(e1.body).toContain('「근로기준법」 제60조에 따라 연차를 준다.');
    expect(e1.body).toContain('>인용<');
    expect(e1.body).toMatch(/<span data-reason="explicit"[^>]*>명시 인용<\/span>/);
    expect(e1.body).not.toContain('data-testid="law-find-new"');
    expect(e1.input).toContain('aria-label="근로기준법 제60조 추천 선택"');

    expect(n1.body).toMatch(/<span data-reason="same"[^>]*>같은 법<\/span>/);
    expect(n1.body).not.toContain('data-reason="explicit"');

    expect(e2.body).toContain('남녀고용평등법 제19조');
    expect(e2.body).toContain('>의무<');
    expect(e2.body).toContain('적용 범위: 정규직에 한함');
    expect(e2.body).toMatch(/data-testid="law-find-new">새 추천</);
  });

  it('근거 문구가 없는 줄은 없다고 적는다', () => {
    expect(rowsOf(find(ready([row({ evidenceText: null })])))[0].body).toContain(ko['lawLinkFind.row.noEvidence']);
  });

  it("확정 단추는 고른 수를 적는다 — '선택한 N건 확정'. 사용자가 푼 줄은 빠지고, 다 풀면 눌리지 않는다", () => {
    const all = find(ready(rows));
    expect(disabled(button(all, '선택한 2건 확정'))).toBe(false);
    expect(all).toContain(ko['lawLinkFind.bulk.note']);

    const one = find(ready(rows), { unchecked: new Set(['e1']) });
    expect(rowsOf(one)[0].input).not.toContain('checked');
    expect(disabled(rowsOf(one)[0].input)).toBe(false);
    expect(disabled(button(one, '선택한 1건 확정'))).toBe(false);

    const none = find(ready(rows), { unchecked: new Set(['e1', 'e2']) });
    const tag = button(none, '선택한 0건 확정');
    expect(disabled(tag)).toBe(true);
    expect(tag).toContain(`title="${ko['lawLinkFind.bulk.none']}"`);
  });

  it('명시 인용이 하나도 없으면 확정 단추가 눌리지 않고 모두 선택·해제도 없다 — 하나씩 확정하라는 안내는 남는다', () => {
    const s = find(ready([loose(), loose()]));
    expect(disabled(button(s, '선택한 0건 확정'))).toBe(true);
    expect(buttons(s).map((b) => b.text)).not.toContain(ko['lawLinkFind.list.selectAll']);
    expect(s).toContain(ko['lawLinkFind.bulk.note']);
    expect(s).toContain('확정 전 추천 2건');
    expect(s).toContain('한꺼번에 확정할 수 있는 명시 인용 0건');
  });

  it('모두 선택·모두 해제 — 이미 그 상태면 눌리지 않는다', () => {
    const all = find(ready(rows));
    expect(disabled(button(all, ko['lawLinkFind.list.selectAll']))).toBe(true);
    expect(disabled(button(all, ko['lawLinkFind.list.clearAll']))).toBe(false);
    const none = find(ready(rows), { unchecked: new Set(['e1', 'e2']) });
    expect(disabled(button(none, ko['lawLinkFind.list.selectAll']))).toBe(false);
    expect(disabled(button(none, ko['lawLinkFind.list.clearAll']))).toBe(true);
  });

  it('한 번에 200건까지 — 넘으면 단추는 200건을 적고 남은 수를 알린다', () => {
    const many = Array.from({ length: 201 }, (_, i) => row({ id: `m${i}` }));
    const s = find(ready(many));
    expect(disabled(button(s, '선택한 200건 확정'))).toBe(false);
    expect(piece(s, 'law-find-bulk-note')).toContain('한 번에 200건까지 확정합니다. 앞의 200건을 먼저 확정하고, 남은 1건은 이어서 확정하세요.');
  });

  it("'조문 열기'는 갈 곳을 넘겨받았을 때만 조문마다 둔다", () => {
    expect(buttons(find(ready(rows), { onOpenArticle: noop })).filter((b) => b.text === '조문 열기')).toHaveLength(2);
    expect(buttons(find(ready(rows))).filter((b) => b.text === '조문 열기')).toHaveLength(0);
  });
});

describe('규정 전체 법령 인용 찾기 창 — 빈 상태와 등록되지 않은 법령·법령 단위 언급 (T-166)', () => {
  it('추천이 하나도 없으면 빈 상태 — 까닭을 가려 적고 확정 단추·안내는 없다', () => {
    const none = find(ready([], { scanned: 0, created: 0 }));
    expect(none).toContain(ko['lawLinkFind.empty.title']);
    expect(none).toContain(ko['lawLinkFind.empty.none']);
    expect(none).not.toContain('data-testid="law-find-bulk"');
    expect(none).not.toContain(ko['lawLinkFind.bulk.note']);
    expect(none).not.toContain('data-testid="law-find-groups"');

    expect(find(ready([], { scanned: 4, created: 0 }))).toContain('찾은 인용 4곳 가운데 새로 확인할 추천은 없습니다.');
    expect(find(ready([], { scanned: 0, mentions: 2 }))).toContain(ko['lawLinkFind.empty.mentionsOnly']);
    expect(find(ready([], { scanned: 3, unregistered: [{ name: '산업안전보건법', count: 3 }] }))).toContain(ko['lawLinkFind.empty.unregistered']);
  });

  it('등록되지 않은 법령 — 이름과 인용 수, 법령마다 등록 단추(이름을 읽어 준다)', () => {
    const s = piece(find(ready([row()], { unregistered: [{ name: '산업안전보건법', count: 3 }, { name: '중대재해 처벌 등에 관한 법률', count: 1 }] })), 'law-find-unregistered');
    const list = s.slice(0, s.indexOf('</section>'));
    expect(list).toContain('등록되지 않은 법령 2개');
    expect(list).toContain(ko['lawLinkFind.unregistered.desc']);
    expect(list).toContain('산업안전보건법');
    expect(list).toContain('인용 3곳');
    expect(list).toContain('중대재해 처벌 등에 관한 법률');
    expect(list).toContain('인용 1곳');
    const register = buttons(list).filter((b) => b.text === '법령 등록');
    expect(register.map((b) => b.tag.match(/aria-label="([^"]*)"/)?.[1])).toEqual(['산업안전보건법 등록', '중대재해 처벌 등에 관한 법률 등록']);
    expect(register.every((b) => !disabled(b.tag))).toBe(true);
  });

  it('찾는 중·확정하는 중에는 법령 등록을 열지 않는다', () => {
    const s = find(ready([row()], { unregistered: [{ name: '산업안전보건법', count: 3 }] }), { rescanning: true });
    expect(disabled(button(s, '법령 등록'))).toBe(true);
  });

  it("법령 단위 언급 — '법령 이름만 언급한 조문 N곳 — 그 법령이 개정되면 확인 알림을 받습니다'", () => {
    const s = find(ready([row()], { mentions: 2 }));
    expect(piece(s, 'law-find-mentions')).toContain('법령 이름만 언급한 조문 2곳 — 그 법령이 개정되면 확인 알림을 받습니다.');
    expect(find(ready([row()], { mentions: 0 }))).not.toContain('data-testid="law-find-mentions"');
  });

  it('조문 패널에서는 같은 조각이 어느 법령을 어떤 문구로 언급했는지까지 보인다 — 둘 다 없으면 아무것도 그리지 않는다', () => {
    const s = html(
      createElement(LawFindNotes, {
        scope: 'article',
        unregistered: [{ name: '산업안전보건법', count: 1 }],
        mentionCount: 1,
        mentions: [{ lawId: 'LAW1', lawName: '근로기준법', evidenceText: '근로기준법에 준하여 정한다.' }],
        onRegister: noop,
      }),
    );
    expect(s).toContain('조 번호 없이 이름만 언급한 법령 1개 — 그 법령이 개정되면 확인 알림을 받습니다.');
    expect(s).toContain('근로기준법');
    expect(s).toContain('근로기준법에 준하여 정한다.');
    expect(s).toContain('산업안전보건법');
    expect(html(createElement(LawFindNotes, { scope: 'article', unregistered: [], mentionCount: 0, mentions: [], onRegister: noop }))).toBe('');
  });
});

describe('한꺼번에 확정 확인 창 (T-166)', () => {
  const none = { notExplicit: 0, notSuggested: 0, notFound: 0 };
  const handlers = { onRetryPreview: noop, onConfirm: noop, onClose: noop };
  const dialog = (over: Partial<Parameters<typeof BulkConfirmDialog>[0]>) =>
    html(createElement(MemoryRouter, null, createElement(BulkConfirmDialog, { phase: 'ready', ...handlers, ...over })));

  it('미리 보기를 받는 중 — 세는 중 안내만 있고 확정 단추는 없다, 취소는 눌린다', () => {
    const s = dialog({ phase: 'previewing' });
    expect(s).toMatch(/<div tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="law-find-bulk-title"/);
    expect(s).toContain('data-phase="previewing"');
    expect(s).toContain(ko['lawLinkFind.preview.loading']);
    expect(buttons(s).map((b) => b.text)).toEqual(['취소']);
    expect(disabled(button(s, '취소'))).toBe(false);
  });

  it("여러 건 — '확정하면 개정 후보 N건이 생깁니다'와 승인해야 반영된다는 안내, 확정이 눌린다", () => {
    const s = dialog({ preview: { confirmable: 3, skipped: 0, skippedDetail: none, candidates: 2 } });
    expect(s).toContain('추천 연결 3건을 확정합니다.');
    expect(s).toMatch(/data-testid="law-find-preview-candidates">확정하면 개정 후보 2건이 생깁니다\.<\/p>/);
    expect(s).toContain(ko['lawLinkFind.preview.candidatesHint']);
    expect(s).not.toContain('data-testid="law-find-skipped"');
    expect(disabled(button(s, '확정'))).toBe(false);
    expect(disabled(button(s, '취소'))).toBe(false);
  });

  it("0건 — '지금 생길 개정 후보는 없습니다'와 언제 생기는지, 확정은 눌린다", () => {
    const s = dialog({ preview: { confirmable: 3, skipped: 0, skippedDetail: none, candidates: 0 } });
    expect(s).toMatch(/data-testid="law-find-preview-candidates">지금 생길 개정 후보는 없습니다\.<\/p>/);
    expect(s).toContain(ko['lawLinkFind.preview.noCandidatesHint']);
    expect(s).not.toContain('생깁니다');
    expect(disabled(button(s, '확정'))).toBe(false);
  });

  it('건너뛰는 건수와 까닭별 수를 보인다', () => {
    const s = dialog({ preview: { confirmable: 1, skipped: 3, skippedDetail: { notExplicit: 2, notSuggested: 1, notFound: 0 }, candidates: 0 } });
    expect(piece(s, 'law-find-skipped')).toContain('건너뛰는 추천 3건');
    // 첫 까닭에는 추천을 만든 뒤 본문에서 인용이 사라진 것도 들어간다 — 명시 인용만 골랐는데 왜 건너뛰었는지 알 수 있게 적는다
    expect(piece(s, 'law-find-skipped')).toContain('(명시 인용이 아니거나 본문에서 인용이 사라짐 2건 · 이미 확정했거나 반려함 1건)');
  });

  it('확정할 수 있는 것이 없으면 확정이 눌리지 않고 후보 수를 말하지 않는다 — 닫기만 남는다', () => {
    const s = dialog({ preview: { confirmable: 0, skipped: 2, skippedDetail: { notExplicit: 0, notSuggested: 2, notFound: 0 }, candidates: 0 } });
    expect(s).toContain(ko['lawLinkFind.preview.nothing']);
    expect(s).not.toContain('data-testid="law-find-preview-candidates"');
    expect(disabled(button(s, '확정'))).toBe(true);
    expect(disabled(button(s, '닫기'))).toBe(false);
  });

  it('확정하는 중 — 확정하는 중…으로 막히고 닫지 못한다', () => {
    const s = dialog({ phase: 'confirming', preview: { confirmable: 3, skipped: 0, skippedDetail: none, candidates: 2 } });
    expect(disabled(button(s, '확정하는 중…'))).toBe(true);
    expect(disabled(button(s, '취소'))).toBe(true);
  });

  it('실패 — 미리 보기를 못 받았으면 다시 시도, 확정에 실패했으면 알림과 함께 다시 확정할 수 있다', () => {
    const noPreview = dialog({ phase: 'previewFailed', error: ko['lawLinkFind.preview.failed'] });
    expect(noPreview).toMatch(new RegExp(`<p role="alert"[^>]*>${ko['lawLinkFind.preview.failed']}</p>`));
    expect(buttons(noPreview).map((b) => b.text)).toEqual(['다시 시도', '취소']);

    const noConfirm = dialog({ phase: 'confirmFailed', preview: { confirmable: 3, skipped: 0, skippedDetail: none, candidates: 2 }, error: ko['lawLinkFind.confirmFailed'] });
    expect(noConfirm).toMatch(new RegExp(`<p role="alert"[^>]*>${ko['lawLinkFind.confirmFailed']}</p>`));
    expect(disabled(button(noConfirm, '확정'))).toBe(false);
  });

  it('미리 보기가 계속 실패할 때 빠져나갈 길을 알린다 — 서버가 쓴 실패 글이 보일 때도, 하나씩 확정할 수 있다고 따로 적는다', () => {
    const hint = ko['lawLinkFind.preview.failedHint'];
    expect(hint).toContain('하나씩 확정');
    // 서버는 후보 수를 세다 멈추면 한글 문구로 500 을 낸다 — 그 글이 화면이 정한 글을 대신하므로 안내는 알림 밖에 따로 둔다
    const told = dialog({ phase: 'previewFailed', error: '확정하면 생길 개정 후보를 세지 못했습니다 — 잠시 뒤 다시 시도하세요.' });
    expect(told).toMatch(/<p role="alert"[^>]*>확정하면 생길 개정 후보를 세지 못했습니다 — 잠시 뒤 다시 시도하세요\.<\/p>/);
    expect(told).toMatch(new RegExp(`<p [^>]*data-testid="law-find-preview-failed-hint"[^>]*>${hint}</p>`));
    expect(dialog({ phase: 'previewFailed', error: ko['lawLinkFind.preview.failed'] })).toContain(hint);
    // 미리 보기를 받았거나 확정이 실패한 때에는 없다(그때는 다시 확정하면 된다)
    for (const phase of ['previewing', 'ready', 'confirming', 'confirmFailed'] as const) {
      expect(dialog({ phase, preview: { confirmable: 3, skipped: 0, skippedDetail: none, candidates: 2 }, error: '실패' }), phase).not.toContain('law-find-preview-failed-hint');
    }
  });

  it('결과 — 확정 N건, 생긴 개정 후보 N건과 개정 검토로 가는 길. 확정 단추는 없고 닫기만 있다', () => {
    const s = dialog({
      phase: 'done',
      preview: { confirmable: 3, skipped: 0, skippedDetail: none, candidates: 2 },
      result: { confirmed: 3, skipped: 1, skippedDetail: { notExplicit: 0, notSuggested: 1, notFound: 0 }, candidates: 2, failed: false },
      error: '앞 단계의 실패 글',
    });
    expect(s).toContain('>확정 결과</h3>');
    const result = piece(s, 'law-find-result');
    expect(result).toContain('추천 연결 3건을 확정했습니다.');
    expect(result).toContain('개정 후보 2건이 생겼습니다.');
    expect(result).toMatch(/<a [^>]*href="\/amendments"[^>]*>개정 검토에서 보기<\/a>/);
    expect(result).toContain('건너뛴 추천 1건');
    expect(s).not.toContain('role="alert"');
    expect(s).not.toContain('앞 단계의 실패 글');
    expect(s).not.toContain('data-testid="law-find-preview"');
    expect(buttons(s).map((b) => b.text)).toEqual(['닫기']);
  });

  it('결과 — 생긴 개정 후보가 없으면 그렇다고 적고 개정 검토 링크는 없다', () => {
    const s = dialog({ phase: 'done', result: { confirmed: 3, skipped: 0, skippedDetail: none, candidates: 0, failed: false } });
    expect(s).toContain(ko['lawLinkFind.result.noCandidates']);
    expect(s).not.toContain('href="/amendments"');
  });

  it("결과 — 연결은 확정했지만 개정 후보를 만들지 못했으면 무엇을 하면 되는지 알린다('없습니다'라고 하지 않는다)", () => {
    const s = dialog({ phase: 'done', result: { confirmed: 3, skipped: 0, skippedDetail: none, candidates: 0, failed: true } });
    expect(s).toContain('추천 연결 3건을 확정했습니다.');
    expect(s).toMatch(new RegExp(`<p role="alert"[^>]*>${esc(ko['lawLinkFind.result.failed'])}</p>`));
    expect(ko['lawLinkFind.result.failed']).toContain("'개정 후보 만들기'");
    expect(s).not.toContain(ko['lawLinkFind.result.noCandidates']);
  });

  it('결과 — 확정한 것이 하나도 없으면 그렇다고 적는다', () => {
    const s = dialog({ phase: 'done', result: { confirmed: 0, skipped: 2, skippedDetail: { notExplicit: 0, notSuggested: 2, notFound: 0 }, candidates: 0, failed: false } });
    expect(s).toContain(ko['lawLinkFind.result.none']);
    expect(s).not.toContain('개정 후보');
  });
});
