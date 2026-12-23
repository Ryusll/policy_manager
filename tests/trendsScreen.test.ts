import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { serverMessage } from '../apps/web/src/lib/apiError';
import { writeFailure } from '../apps/web/src/lib/trendsWrite';
import DocumentSummary from '../apps/web/src/components/trends/DocumentSummary';
import ReviewItemCard from '../apps/web/src/components/trends/ReviewItemCard';
import TrendsBriefing from '../apps/web/src/components/trends/TrendsBriefing';
import TrendsSources from '../apps/web/src/components/trends/TrendsSources';
import TrendsPage from '../apps/web/src/pages/TrendsPage';
import {
  REGULATORY_KEYWORDS_KEY,
  REGULATORY_SUMMARY_KEY,
  regulatoryDocumentsKey,
  regulatoryItemsKey,
  type RegulatorySummary,
  type ReviewItem,
} from '../apps/web/src/api/regulatory';
import { billDoc, docRow, failQuery, inside, lawDoc, notStarted, render, reviewItem, source, summaryOf, tagOf, textOf } from './trendsKit';

/*
 * 입법 동향 화면 그리기(T-243, SRS LAW-34·32) — 요약 칸, 원천 상태 줄, 문서 머리(배지·원문 링크), 검토 항목 카드, 화면 틀.
 * 목록 탭과 관심 키워드는 tests/trendsLists.test.ts.
 */

describe('원천 상태 줄 (T-243, SRS LAW-34)', () => {
  it('원천마다 이름, 마지막 수집 시각, 문서 수, 출처 문구를 그린다 — 정상이면 안내가 없다', () => {
    const html = render(createElement(TrendsSources, { sources: [source('assembly_bill'), source('moleg_law', { documents: 87 })] }));
    const text = textOf(html);
    expect(text).toContain('열린국회정보 국회 법률안 마지막 수집 2026-12-19 10:02 문서 1,234건 출처: 열린국회정보(국회사무처), 의안정보 통합 API');
    expect(text).toContain('국가법령정보센터 공포 법령 마지막 수집 2026-12-19 10:02 문서 87건 출처: 법제처 국가법령정보센터');
    expect(html).not.toContain('trends-source-notice');
  });

  it('성공 기록이 없는 원천은 "아직 수집을 시작하지 않았습니다. 아스트룸에 문의해 주세요" — 인증키가 있든 없든, 시각·문서 수 없이', () => {
    for (const configured of [false, true]) {
      const html = render(createElement(TrendsSources, { sources: [notStarted('assembly_bill', configured), source('moleg_law')] }));
      const row = inside(html, 'trends-source-assembly_bill', '</li>');
      expect(tagOf(row, 'trends-source-notice-notStarted'), String(configured)).toContain('role="status"');
      // 좁은 화면에서 '문의해 주세/요'처럼 낱말 중간에서 줄이 바뀌지 않게
      expect(tagOf(row, 'trends-source-notice-notStarted')).toContain('break-keep');
      expect(textOf(row)).toContain('아직 수집을 시작하지 않았습니다. 아스트룸에 문의해 주세요.');
      expect(textOf(row)).not.toMatch(/마지막 수집|문서 0건/);
      // 고객 화면에는 운영 사정을 싣지 않는다
      expect(html).not.toMatch(/설정 필요|인증키/);
      // 정상인 원천에는 안내가 붙지 않는다
      expect(inside(html, 'trends-source-moleg_law', '</li>')).not.toContain('trends-source-notice');
    }
  });

  it('36시간 넘게 성공하지 못한 원천은 멈춤을 알리고 마지막 수집 시각은 그대로 보인다', () => {
    const html = render(createElement(TrendsSources, { sources: [source('assembly_bill'), source('moleg_law', { stale: true, lastSuccessAt: '2026-12-17T01:00:00.000Z' })] }));
    const row = textOf(inside(html, 'trends-source-moleg_law', '</li>'));
    expect(row).toContain('수집이 36시간 넘게 성공하지 못했습니다.');
    expect(row).toContain('마지막 수집 2026-12-17 10:00');
    expect(tagOf(html, 'trends-source-notice-stale')).toContain('role="status"');
  });

  it('자료는 있는데 지금 수집할 수 없는 원천도 알린다', () => {
    const html = render(createElement(TrendsSources, { sources: [source('assembly_bill', { configured: false })] }));
    expect(textOf(inside(html, 'trends-source-assembly_bill', '</li>'))).toContain('지금은 수집이 멈춰 있습니다.');
  });
});

describe('최근 7일 요약 네 칸 (T-243, SRS LAW-34)', () => {
  const cell = (html: string, preset: string) => textOf(inside(html, `trends-briefing-${preset}`, '</a>'));

  it('네 숫자를 그리고, 칸마다 전체 동향이 같은 조건으로 걸리는 주소를 건다', () => {
    const html = render(createElement(TrendsBriefing, { summary: summaryOf() }));
    expect(textOf(html)).toContain('최근 7일 요약');
    expect(cell(html, 'newBills')).toBe('새 법률안 12 제안일 기준 · 확정 아님');
    expect(cell(html, 'plenaryPassed')).toBe('국회 통과 3 본회의 의결일 기준 · 공포 전 포함');
    expect(cell(html, 'promulgated')).toBe('공포 5 공포일 기준 · 확정');
    expect(cell(html, 'upcoming')).toBe('30일 안 시행 8 공포된 법령의 시행일 기준');
    for (const preset of ['newBills', 'plenaryPassed', 'promulgated', 'upcoming']) {
      expect(tagOf(html, `trends-briefing-${preset}`), preset).toContain(`href="/trends?tab=all&amp;preset=${preset}"`);
    }
    expect(tagOf(html, 'trends-briefing-newBills')).toContain('aria-label="새 법률안 12 — 전체 동향에서 보기"');
  });

  it('수집 전인 원천의 칸은 0 대신 줄표와 "수집 전" — 수집한 원천의 0 은 0 으로 그린다', () => {
    const summary = summaryOf({ briefing: { days: 7, newBills: 4, plenaryPassed: 0, promulgated: 0, upcoming: 0 }, sources: [source('assembly_bill'), notStarted('moleg_law')] });
    const html = render(createElement(TrendsBriefing, { summary }));
    expect(cell(html, 'plenaryPassed')).toBe('국회 통과 0 본회의 의결일 기준 · 공포 전 포함');
    expect(cell(html, 'promulgated')).toBe('공포 — 수집 전');
    expect(cell(html, 'upcoming')).toBe('30일 안 시행 — 수집 전');
    expect(tagOf(html, 'trends-briefing-promulgated')).toContain('aria-label="공포 수집 전 — 전체 동향에서 보기"');
  });
});

describe('문서 머리 — 배지와 원문 링크 (T-243, SRS LAW-32)', () => {
  const badge = (html: string) => textOf(inside(html, 'trends-certainty', '</span>'));

  it('법률안은 "법률안(확정 아님)", 공포 법령은 "공포(확정)"로 갈라 그린다', () => {
    const bill = render(createElement(DocumentSummary, { doc: billDoc() }));
    expect(badge(bill)).toBe('법률안(확정 아님)');
    expect(tagOf(bill, 'trends-certainty')).toContain('border-dashed');
    expect(textOf(bill)).toContain('근로기준법 일부개정법률안 소관위 심사 2026-12-10 · 제안 2026-12-01 · 환경노동위원회 · 의안번호 2215001 열린국회정보 · 원문 보기');
    const law = render(createElement(DocumentSummary, { doc: lawDoc() }));
    expect(badge(law)).toBe('공포(확정)');
    expect(tagOf(law, 'trends-certainty')).not.toContain('border-dashed');
    expect(textOf(law)).toContain('공포 2026-12-15 · 시행 예정 2027-03-15');
  });

  it('본회의를 통과한 법률안은 "국회 통과(공포 전)", 폐기된 법률안은 회색 "폐기"와 흐린 제목', () => {
    const passed = render(createElement(DocumentSummary, { doc: billDoc({ stage: 'plenary_passed', certainty: 'passed', stageDate: '2026-12-09', plenaryDate: '2026-12-09' }) }));
    expect(badge(passed)).toBe('국회 통과(공포 전)');
    expect(textOf(passed)).not.toContain('공포(확정)');
    const dropped = render(createElement(DocumentSummary, { doc: billDoc({ stage: 'discarded', certainty: 'dropped', result: '대안반영폐기' }) }));
    expect(badge(dropped)).toBe('폐기');
    expect(tagOf(dropped, 'trends-certainty')).toContain('text-gray-500');
    expect(dropped).toMatch(/<p class="[^"]*text-gray-500[^"]*">근로기준법 일부개정법률안<\/p>/);
    expect(textOf(dropped)).toContain('폐기(대안반영폐기) 2026-12-10');
  });

  it('원문 링크는 서버가 준 공개 주소를 새 창으로 연다 — 열린 창이 이 화면을 건드리지 못하게', () => {
    const link = tagOf(render(createElement(DocumentSummary, { doc: billDoc() })), 'trends-doc-original');
    expect(link).toContain('href="https://likms.assembly.go.kr/bill/billDetail.do?billId=PRC_T243A"');
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(link).toContain('title="열린국회정보 원문을 새 창으로 엽니다"');
  });

  it('https 가 아닌 주소는 링크로 걸지 않는다', () => {
    const html = render(createElement(DocumentSummary, { doc: billDoc({ officialUrl: 'javascript:alert(1)' }) }));
    expect(html).not.toContain('trends-doc-original');
    expect(html).not.toContain('<a ');
    expect(textOf(html)).toContain('열린국회정보');
  });

  it('인증값(OC)이 실린 주소가 내려와도 화면에 싣지 않는다 — 원문 링크 없이 원천 이름만', () => {
    const html = render(createElement(DocumentSummary, { doc: lawDoc({ officialUrl: 'https://www.law.go.kr/DRF/lawService.do?OC=sample&target=law&MST=270001' }) }));
    expect(html).not.toContain('trends-doc-original');
    expect(html).not.toContain('OC=');
    expect(html).not.toContain('<a ');
    expect(textOf(html)).toContain('국가법령정보센터');
  });
});

describe('검토 항목 카드 (T-243, SRS LAW-33·34)', () => {
  const card = (over: Partial<ReviewItem> = {}) => render(createElement('ul', null, createElement(ReviewItemCard, { item: reviewItem(over) })));

  it('배지, 제안 검토, 닿은 까닭, 상태, 원문 링크를 그린다', () => {
    const html = card({
      matchReasons: [{ type: 'law', lawId: 'law-1', lawName: '근로기준법', links: 3, mentions: 1 }, { type: 'keyword', keyword: '개인정보' }, { type: 'manual' }],
    });
    const text = textOf(html);
    expect(text).toContain('법률안(확정 아님) 개정 검토 근로기준법 일부개정법률안');
    expect(textOf(inside(html, 'trends-item-reasons', '</div>'))).toBe('닿은 까닭 연결 3건·언급 1곳: 근로기준법 키워드: 개인정보 직접 담음');
    // 법령 까닭은 그 법령 화면으로 간다
    expect(html).toMatch(/<a[^>]*href="\/laws\/law-1"[^>]*>연결 3건·언급 1곳: 근로기준법<\/a>/);
    expect(html).toContain('trends-doc-original');
    expect(text).toContain('2026-12-10 12:10 올라옴');
    expect(text).not.toContain('수정');
  });

  it('상태는 네 가지에서 고르고 지금 상태가 골라져 있다', () => {
    const html = card({ state: 'reviewing' });
    expect([...html.matchAll(/<option value="(\w+)"[^>]*>([^<]+)<\/option>/g)].map((m) => `${m[1]}:${m[2]}`)).toEqual([
      'open:확인 전',
      'reviewing:검토 중',
      'done:검토 완료',
      'dismissed:해당 없음',
    ]);
    expect(html).toMatch(/<option value="reviewing" selected="">/);
    expect(html).toMatch(/<label[^>]*for="trends-state-item-1"[^>]*>상태<\/label>/);
  });

  it('단계가 바뀐 항목은 표시하고, 고치면 사라진다는 것을 알려 준다 — 바뀌지 않은 항목에는 없다', () => {
    const changed = card({ stageChangedAt: '2026-12-18T02:00:00.000Z' });
    expect(textOf(inside(changed, 'trends-item-stage-changed', '</span>'))).toBe('단계 바뀜');
    expect(tagOf(changed, 'trends-item-stage-changed')).toContain('title="2026-12-18 11:00에 단계가 바뀌었습니다. 상태나 메모를 고치면 이 표시가 사라집니다."');
    expect(card()).not.toContain('trends-item-stage-changed');
  });

  it('메모가 있으면 보이고 "메모 고치기", 없으면 "메모 쓰기" — 고친 사람과 시각을 적는다', () => {
    const withMemo = card({ memo: '인사팀 확인 필요\n1월 회의', updatedBy: { id: 'u1', name: '김담당' }, updatedAt: '2026-12-18T05:00:00.000Z' });
    expect(inside(withMemo, 'trends-item-memo', '</p>')).toBe('인사팀 확인 필요\n1월 회의');
    expect(tagOf(withMemo, 'trends-item-memo')).toContain('whitespace-pre-wrap');
    expect(textOf(withMemo)).toContain('메모 고치기');
    expect(textOf(withMemo)).toContain('2026-12-10 12:10 올라옴 · 김담당 · 2026-12-18 14:00 수정');
    const none = card();
    expect(none).not.toContain('trends-item-memo');
    expect(textOf(none)).toContain('메모 쓰기');
  });

  it("직접 담고 아무도 고치지 않은 항목은 '담음' — 담기만 했는데 고친 것처럼 '수정'으로 적지 않는다", () => {
    // 서버는 사람이 고치기 전까지 updatedAt 을 createdAt 과 같게 두고, 직접 담은 사람을 updatedBy 에 적는다
    const added = textOf(card({ matchReasons: [{ type: 'manual' }], updatedBy: { id: 'u1', name: '박관리' } }));
    expect(added).toContain('2026-12-10 12:10 올라옴 · 박관리 담음');
    expect(added).not.toContain('수정');
    // 맞추기가 만들고 아무도 손대지 않은 항목에는 사람 이름이 없다
    expect(textOf(card())).toMatch(/2026-12-10 12:10 올라옴\s*$/);
  });

  it('제안 검토 셋 — 제정 검토·개정 검토·내용 확인, 까닭을 풀이로 단다', () => {
    expect(textOf(card({ suggestedAction: 'enact' }))).toContain('제정 검토');
    expect(card({ suggestedAction: 'enact' })).toContain('title="새 법률 제정안이나 제정 법령입니다. 새 규정이 필요한지 검토해 보세요."');
    expect(textOf(card({ suggestedAction: 'check' }))).toContain('내용 확인');
  });

  it('카드에는 규정을 바꾸는 동작이 없다 — 규정·개정 검토로 가는 링크나 만들기 버튼을 두지 않는다', () => {
    const html = card({ memo: '메모' });
    expect(html).not.toMatch(/href="\/(policies|amendments)/);
    expect([...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => textOf(m[1]))).toEqual(['메모 고치기']);
  });
});

describe('입법 동향 화면 틀 (T-243)', () => {
  const items = (list: ReviewItem[]) => ({ items: list, total: list.length, page: 1, limit: 20, counts: { open: 3, reviewing: 2, done: 4, dismissed: 1 } });
  const seedAll = (summary: RegulatorySummary) => (qc: QueryClient) => {
    qc.setQueryData(REGULATORY_SUMMARY_KEY, summary);
    qc.setQueryData(regulatoryItemsKey({ state: 'active', page: 1 }), items([reviewItem()]));
    qc.setQueryData(REGULATORY_KEYWORDS_KEY, { keywords: [{ id: 'k1', keyword: '개인정보', createdAt: '2026-12-01T00:00:00.000Z' }], max: 30 });
    qc.setQueryData(regulatoryDocumentsKey({ preset: 'newBills', page: 1, limit: 20 }), { documents: [docRow(billDoc())], total: 1, page: 1, limit: 20 });
  };

  it('제목과 설명, 접힌 관심 키워드, 요약, 원천, 탭 순서로 그린다 — 기본 탭은 우리 회사 검토 항목', () => {
    const html = render(createElement(TrendsPage), { seed: seedAll(summaryOf()) });
    expect(html).toMatch(/<h1[^>]*>입법 동향<\/h1>/);
    expect(textOf(html)).toContain('국회 법률안과 공포된 법령을 모아, 우리 회사 규정과 닿는 것을 검토 항목으로 올립니다.');
    const order = ['trends-keywords', 'trends-briefing', 'trends-sources', 'role="tablist"', 'trends-items'].map((mark) => html.indexOf(mark));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // 관심 키워드는 접혀 있고 개수만 보인다
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-controls="trends-keywords-body"/);
    expect(html).not.toContain('id="trends-keyword-input"');
    expect(textOf(inside(html, 'trends-keywords', '</section>'))).toBe('관심 키워드 1/30개');
    // 탭 — 검토 항목이 골라져 있고 처리할 수(확인 전 3 + 검토 중 2)를 단다
    expect(html).toMatch(/<button[^>]*id="trends-tab-items"[^>]*aria-selected="true"[^>]*>우리 회사 검토 항목<span[^>]*>5<\/span><\/button>/);
    expect(html).toMatch(/<button[^>]*id="trends-tab-all"[^>]*aria-selected="false"[^>]*>전체 동향<\/button>/);
    expect(html).toContain('role="tabpanel" id="trends-tabpanel" aria-labelledby="trends-tab-items"');
    expect(html).toContain('data-testid="trends-item"');
    expect(html).not.toContain('data-testid="trends-docs"');
  });

  it('요약 칸의 주소(?tab=all&preset=newBills)로 들어오면 전체 동향 탭이 그 조건으로 열린다', () => {
    const html = render(createElement(TrendsPage), { path: '/trends?tab=all&preset=newBills', seed: seedAll(summaryOf()) });
    expect(html).toMatch(/<button[^>]*id="trends-tab-all"[^>]*aria-selected="true"/);
    expect(html).toContain('aria-labelledby="trends-tab-all"');
    expect(textOf(inside(html, 'trends-docs-preset', '</div>'))).toBe('요약에서 고른 조건 최근 7일에 제안된 법률안 조건 풀기');
    expect(html).toContain('data-testid="trends-doc"');
    expect(html).not.toContain('data-testid="trends-items"');
  });

  it('요약을 받는 중에는 그렇게 알리고, 목록 탭은 그대로 그린다', () => {
    const html = render(createElement(TrendsPage), {
      seed: (qc) => qc.setQueryData(regulatoryItemsKey({ state: 'active', page: 1 }), items([reviewItem()])),
    });
    expect(html).toMatch(/<p[^>]*role="status"[^>]*>요약과 수집 상태를 불러오는 중…<\/p>/);
    expect(html).not.toContain('trends-briefing');
    expect(html).toContain('data-testid="trends-item"');
    // 받기 전에는 탭에 수를 달지 않는다
    expect(html).toMatch(/aria-selected="true"[^>]*>우리 회사 검토 항목<\/button>/);
  });

  it('요약을 받지 못하면 오류로 알리고 옛 숫자·원천 상태를 지금 것처럼 그리지 않는다 — 빈 목록의 까닭도 수집 탓으로 돌리지 않는다', () => {
    const html = render(createElement(TrendsPage), {
      seed: (qc) => {
        failQuery(qc, REGULATORY_SUMMARY_KEY, summaryOf({ sources: [notStarted('assembly_bill'), notStarted('moleg_law')] }));
        qc.setQueryData(regulatoryItemsKey({ state: 'active', page: 1 }), items([]));
      },
    });
    expect(tagOf(html, 'trends-summary-error')).toContain('role="alert"');
    expect(textOf(inside(html, 'trends-summary-error', '</p>'))).toBe('요약과 수집 상태를 불러오지 못했습니다. 수집이 멈췄는지도 알 수 없으니 새로 고침해 보세요.');
    expect(html).not.toContain('trends-briefing');
    expect(html).not.toContain('trends-sources');
    expect(textOf(html)).toContain('확인할 검토 항목이 없습니다');
    expect(textOf(html)).not.toContain('아직 수집을 시작하지 않았습니다');
  });
});

describe('고치기·담기·키워드의 실패 알림 (T-243)', () => {
  const part = (name: string) => readFileSync(join(__dirname, '..', 'apps/web/src/components/trends', name), 'utf8');

  it("서버가 사람에게 준 문구만 그대로 보인다 — 서버 기본 문구('Internal server error')는 정해 둔 안내로 바꾼다", () => {
    // 세 화면 조각이 같은 판정(lib/trendsWrite 의 writeFailure)을 쓴다 — 문구·색·다시 읽기를 제각기 정하지 않는다.
    // 화면마다 실제로 뜨는 알림은 tests/trendsWiring*.test.ts 가 버튼을 눌러 본다
    for (const name of ['TrendsKeywords.tsx', 'ReviewItemCard.tsx', 'TrendsDocuments.tsx']) {
      expect(part(name), name).toContain("from '../../lib/trendsWrite'");
      expect(part(name), name).not.toMatch(/apiErrorMessage|serverMessage/);
    }
    const duplicate = '이미 등록한 관심 키워드입니다(개인정보). 공백과 기호는 무시하고 견줍니다.';
    expect(writeFailure({ response: { status: 500, data: { statusCode: 500, message: 'Internal server error' } } }, { fallback: '정해 둔 안내' }).message).toBe('정해 둔 안내');
    expect(writeFailure({ response: { status: 409, data: { statusCode: 409, code: 'KEYWORD_DUPLICATE', message: duplicate } } }, { fallback: '정해 둔 안내' }).message).toBe(duplicate);
    // 그 판정은 lib/apiError 의 serverMessage 가 한다(tests/apiError.test.ts)
    expect(serverMessage({ response: { data: { statusCode: 500, message: 'Internal server error' } } })).toBeNull();
    expect(serverMessage({ response: { data: { statusCode: 409, code: 'KEYWORD_DUPLICATE', message: duplicate } } })).toBe(duplicate);
  });
});
