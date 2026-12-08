import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { AskAnswer, ReviewedList } from '../apps/web/src/components/AskAnswer';
import { renderableBlock, renderableBlocks } from '../apps/web/src/lib/askBlocks';
import { renderInline } from '../apps/web/src/lib/inlineBold';
import type { AskResult } from '../apps/web/src/api/ask';

/**
 * T-207 규정 질문 답 화면 — 서버가 고정된 순서로 보낸 블록을 검토 보고서 모양으로 그린다(SRS SEARCH-7).
 * 굵게는 `**` 만 <strong> 으로, AI 문장에 섞인 태그는 글자로만 보인다(HTML 로 바꾸지 않는다).
 */

const result: AskResult = {
  answerable: true,
  blocks: [
    { type: 'paragraph', text: '기본 방향은 **대체로 부합**합니다. <img src=x onerror=alert(1)>' },
    {
      type: 'review',
      rows: [
        { area: '적용 범위', law: '개인정보 보호법 제29조', current: '제2조: 모든 임직원', verdict: '대체로 부합', advice: '현행 유지' },
        { area: '침해사고 대응', law: '정보통신망법', current: '규정에 없음', verdict: '보완 필요', advice: '신고 절차를 둔다' },
      ],
    },
    { type: 'priorities', kind: 'amend', items: [{ title: '침해사고 대응 절차', detail: '**보고 기한**을 정한다.' }] },
    { type: 'paragraph', text: '골격은 갖췄지만 **세부 절차**가 약합니다.' },
    { type: 'paragraph', text: '근거 규정은 정보보안 규정 제2조입니다.' },
  ],
  citations: [
    {
      ref: 'R1',
      articleId: 'a1',
      policyId: 'p1',
      policyTitle: '정보보안 규정',
      policyCode: 'SEC-1',
      label: '제2조',
      joTitle: '적용범위',
      number: 2,
      branchNumber: null,
      clauseNumber: null,
      itemNumber: null,
      content: '이 규정은 모든 임직원에게 적용한다.',
    },
  ],
  lawCitations: [
    {
      ref: 'L1',
      lawId: 'law1',
      lawName: '개인정보 보호법',
      lawArticleId: 'la1',
      label: '제29조',
      title: '안전조치의무',
      content: '개인정보처리자는 …',
      scheduledOn: '2027-03-01',
    },
  ],
  consulted: [{ policyId: 'p1', policyTitle: '정보보안 규정', number: 2, branchNumber: null, label: '제2조(적용범위)' }],
  usage: { used: 1, limit: 300, userUsed: 1, userLimit: 60 },
};

const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AskAnswer, { result, canOpenLaws: true })));

describe('검토 보고서 모양으로 그린다 (T-207)', () => {
  it('직답의 굵게는 <strong>, 별표는 글자로 남지 않는다 (T-207)', () => {
    expect(html).toContain('<strong class="font-semibold text-gray-900">대체로 부합</strong>');
    expect(html).not.toContain('**');
  });

  it('AI 문장에 섞인 태그는 글자로만 보인다 — HTML 로 바꾸지 않는다 (T-207)', () => {
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('검토 표는 다섯 머리(검토 영역·관련 법령·기준·현재 규정 상태·판단·개정·보완 권고)와 판단 표시를 그린다 (T-207)', () => {
    for (const h of ['검토 영역', '관련 법령·기준', '현재 규정 상태', '판단', '개정·보완 권고']) expect(html).toContain(`>${h}</th>`);
    expect(html).toMatch(/class="badge-published">대체로 부합</);
    expect(html).toMatch(/bg-red-50[^"]*">보완 필요</);
  });

  it('우선 개정 권고는 건수 제목과 번호 목록으로 그린다 (T-207)', () => {
    expect(html).toContain('우선 개정 권고 1건');
    expect(html).toContain('<ol');
    expect(html).toContain('침해사고 대응 절차');
    expect(html).toContain('<strong class="font-semibold text-gray-900">보고 기한</strong>');
  });

  it('맨 위 "규정 검토 · 조문 N개", 아래 근거 조문 바로가기와 법령 근거 바로가기(시행 예정 표시)를 붙인다 (T-207·T-209)', () => {
    expect(html).toContain('규정 검토 · 조문 1개');
    expect(html).toContain('href="/policies/p1');
    expect(html).toContain('근거 조문 1건');
    expect(html).toContain('href="/laws/law1"');
    expect(html).toContain('개인정보 보호법 제29조(안전조치의무)');
    expect(html).toContain('2027-03-01 시행 예정 개정 있음');
    expect(html).toContain('판단과 권고는 AI의 참고 의견입니다');
  });

  it('블록 순서를 바꾸지 않는다 — 직답이 표보다, 표가 권고보다, 권고가 종합 의견보다 먼저 (T-207)', () => {
    const at = (s: string) => html.indexOf(s);
    expect(at('대체로 부합</strong>')).toBeLessThan(at('<table'));
    expect(at('<table')).toBeLessThan(at('우선 개정 권고'));
    expect(at('우선 개정 권고')).toBeLessThan(at('세부 절차'));
    expect(at('세부 절차')).toBeLessThan(at('근거 규정은'));
  });
});

describe('굵게 나누기 (T-207)', () => {
  it('짝이 맞는 ** 만 굵게 — 없으면 글자 그대로 (T-207)', () => {
    expect(renderInline('굵게 없음')).toBe('굵게 없음');
    const md = renderToStaticMarkup(createElement('p', null, renderInline('a **b** c **d**')));
    expect(md).toBe('<p>a <strong class="font-semibold text-gray-900">b</strong> c <strong class="font-semibold text-gray-900">d</strong></p>');
  });
});

describe('법령 근거 바로가기는 법령 화면에 들어갈 수 있는 역할만 (T-209)', () => {
  it('열람자에게는 바로가기 없이 글만 — 법령 화면은 열람자 접근 불가 (T-209)', () => {
    const viewerHtml = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AskAnswer, { result })));
    expect(viewerHtml).not.toContain('href="/laws/');
    expect(viewerHtml).toContain('개인정보 보호법 제29조(안전조치의무)');
    expect(viewerHtml).toContain('href="/policies/p1'); // 규정 바로가기는 그대로(열람자도 규정 상세는 본다)
  });
});

describe('맨 위 규정 검토 펼치기와 판단 표시 여섯 가지 (T-207 ③)', () => {
  it('처음에는 접혀 있다 — 단추만 보이고 목록은 없다 (T-207)', () => {
    expect(html).toMatch(/aria-expanded="false"[^>]*>.*규정 검토 · 조문 1개/);
    expect(html).not.toContain('data-testid="ask-reviewed-list"');
  });

  it('펼친 목록은 AI 가 읽은 조문마다 규정 상세의 그 조로 가는 바로가기다 — 가지번호 조까지 (T-207)', () => {
    const list = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(ReviewedList, {
          consulted: [
            { policyId: 'p1', policyTitle: '정보보안 규정', number: 2, branchNumber: null, label: '제2조(적용범위)' },
            { policyId: 'p2', policyTitle: '인사규정', number: 5, branchNumber: 2, label: '제5조의2(휴가)' },
          ],
        }),
      ),
    );
    expect(list).toContain('data-testid="ask-reviewed-list"');
    expect(list).toContain('href="/policies/p1#제2조"');
    expect(list).toContain('정보보안 규정 · 제2조(적용범위)');
    expect(list).toContain('href="/policies/p2#제5조의2"');
    expect(list).toContain('인사규정 · 제5조의2(휴가)');
  });

  it('판단 여섯 가지를 저마다의 글과 색으로 그린다 (T-207)', () => {
    const verdicts = [
      ['부합', 'badge-published'],
      ['대체로 부합', 'badge-published'],
      ['부분 부합', 'badge-review'],
      ['보완 필요', 'bg-red-50'],
      ['추가 확인 필요', 'bg-navy-50'],
      ['해당 없음', 'badge-archived'],
    ] as const;
    const six: AskResult = {
      ...result,
      blocks: [
        { type: 'paragraph', text: '직답' },
        { type: 'review', rows: verdicts.map(([v], i) => ({ area: `영역${i}`, law: '—', current: '—', verdict: v, advice: '—' })) },
        { type: 'priorities', kind: 'summary', items: [{ title: '요점', detail: '' }] },
        { type: 'paragraph', text: '종합' },
      ],
    };
    const out = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AskAnswer, { result: six })));
    for (const [label, cls] of verdicts) {
      expect(out, label).toMatch(new RegExp(`class="[^"]*${cls}[^"]*">${label}</span>`));
    }
  });

  it('고칠 행이 없으면 목록 제목은 "핵심 정리 N건"이다 (T-207)', () => {
    const summary: AskResult = {
      ...result,
      blocks: [
        { type: 'paragraph', text: '직답' },
        { type: 'review', rows: [{ area: '적용 범위', law: '—', current: '—', verdict: '부합', advice: '현행 유지' }] },
        { type: 'priorities', kind: 'summary', items: [{ title: '적용 범위', detail: '현행 유지' }, { title: '보관', detail: '' }] },
        { type: 'paragraph', text: '종합' },
      ],
    };
    const out = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AskAnswer, { result: summary })));
    expect(out).toContain('핵심 정리 2건');
    expect(out).not.toContain('우선 개정 권고');
  });

  it('모르는 블록이나 모양이 틀린 표는 그리지 않고 나머지 답은 그린다 — 지난 답의 표 블록은 그대로 (T-207)', () => {
    const odd = {
      ...result,
      blocks: [
        { type: 'paragraph', text: '직답' },
        { type: 'chart', series: [1, 2] },
        { type: 'table', headers: '구분', rows: [['가']] },
        { type: 'table', headers: ['구분'], rows: ['가'] },
        { type: 'table', headers: ['구분', '내용'], rows: [['휴가', '연 15일']] },
        { type: 'paragraph', text: '종합' },
      ],
    } as unknown as AskResult;
    const out = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AskAnswer, { result: odd })));
    expect(out).toContain('직답');
    expect(out).toContain('종합');
    expect(out.match(/<table/g)).toHaveLength(1);
    expect(out).toContain('<td class="px-3 py-2">연 15일</td>');
  });

  it('블록 하나·행 하나의 모양이 틀려도 그것만 빼고 나머지 답을 그린다 — 지난 질문의 옛 답 (T-207)', () => {
    const odd = {
      ...result,
      blocks: [
        { type: 'paragraph', text: '직답' },
        null,
        { type: 'paragraph', text: { b: 1 } },
        { type: 'review', rows: '표' },
        { type: 'review', rows: [null, {}, { area: '휴가', law: 7, current: '제8조', verdict: '부합', advice: null }] },
        { type: 'priorities', kind: 'amend', items: null },
        { type: 'priorities', kind: 'amend', items: ['x', { detail: '제목 없음' }, { title: '절차를 둔다', detail: 3 }] },
        { type: 'list', items: '첫째' },
        { type: 'list', items: [null, '둘째'] },
        { type: 'paragraph', text: '종합' },
      ],
    } as unknown as AskResult;
    const out = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AskAnswer, { result: odd })));
    for (const s of ['직답', '종합', '>휴가</td>', '>7</td>', '우선 개정 권고 1건', '절차를 둔다', '<li>둘째</li>']) expect(out, s).toContain(s);
    expect(out.match(/<table/g)).toHaveLength(1);
    expect(out.match(/<tr class="border-t/g)).toHaveLength(1);
    expect(out).not.toContain('제목 없음');
    // 블록 목록이 아예 없어도 답의 나머지(근거 조문·법령 근거)는 그린다
    const none = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AskAnswer, { result: { ...result, blocks: null } as unknown as AskResult })));
    expect(none).toContain('정보보안 규정');
  });

  it('블록을 거를 때 순서는 그대로, 숫자 칸은 글로 — 머리·행이 배열인 옛 표만 남긴다 (T-207)', () => {
    expect(renderableBlocks([{ type: 'paragraph', text: '가' }, { type: 'list', items: [1, '나'] }, { type: 'paragraph', text: '다' }])).toEqual([
      { type: 'paragraph', text: '가' },
      { type: 'list', items: ['1', '나'] },
      { type: 'paragraph', text: '다' },
    ]);
    expect(renderableBlocks([{ type: 'priorities', kind: 'other', items: [{ title: '정리' }] }])).toEqual([{ type: 'priorities', kind: 'summary', items: [{ title: '정리', detail: '' }] }]);
    expect(renderableBlock({ type: 'table', headers: ['a', 2], rows: [[1, null]] })).toEqual({ type: 'table', headers: ['a', '2'], rows: [['1', '']] });
    for (const bad of [{ type: 'table', headers: 'a', rows: [] }, { type: 'table', headers: [], rows: ['x'] }, { type: 'chart' }, 'paragraph', [], { type: 'paragraph', text: '' }]) {
      expect(renderableBlock(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(renderableBlocks({ blocks: [] })).toEqual([]);
  });

  it('그릴 블록이 하나도 남지 않으면 빈 자리 대신 보일 수 없다는 말과 할 일을 보인다 — 근거 바로가기는 그대로 (T-207 검토)', () => {
    const render = (blocks: unknown) =>
      renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AskAnswer, { result: { ...result, blocks } as unknown as AskResult })));
    for (const blocks of [[], null, [{ type: 'chart' }, { type: 'paragraph', text: '' }, { type: 'review', rows: [{}] }]]) {
      const out = render(blocks);
      expect(out, JSON.stringify(blocks)).toContain('이 답의 본문을 화면에 보일 수 없습니다.');
      expect(out).toContain('화면을 새로 고쳐도 같으면 같은 질문을 다시 해 주세요.');
      // 보이지 않는 판단·권고에 붙는 'AI 참고 의견' 줄은 빼고, 근거 조문·법령 근거는 그린다
      expect(out).not.toContain('판단과 권고는 AI의 참고 의견입니다');
      expect(out).toContain('근거 조문 1건');
      expect(out).toContain('개인정보 보호법');
    }
    // 하나라도 그릴 수 있으면 안내는 없다
    const one = render([{ type: 'chart' }, { type: 'paragraph', text: '직답' }]);
    expect(one).toContain('직답');
    expect(one).toContain('판단과 권고는 AI의 참고 의견입니다');
    expect(one).not.toContain('이 답의 본문을 화면에 보일 수 없습니다.');
  });
});
