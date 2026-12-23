import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import TrendsEntry from '../apps/web/src/components/dashboard/TrendsEntry';
import { REGULATORY_SUMMARY_KEY } from '../apps/web/src/api/regulatory';
import { dashboardMessages } from '../apps/web/src/i18n/messages.dashboard';
import { en, failQuery, inside, ko, notStarted, render, source, summaryOf, tagOf, textOf } from './trendsKit';

/*
 * 대시보드의 입법 동향 입구(T-243, SRS LAW-34) — 확인 전 검토 항목 수와 최근 7일 숫자, /trends 로 가는 링크.
 * 관리자·편집자에게만 그리고, 요약 조회가 실패하면 대시보드의 다른 부분을 건드리지 않고 숨는다.
 */
const ROOT = join(__dirname, '..');
const src = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const draw = (seed?: (qc: QueryClient) => void) => render(createElement(TrendsEntry), { path: '/', seed });

describe('대시보드 입법 동향 입구 그리기 (T-243)', () => {
  it('확인 전 검토 항목 수와 검토 중 수, 최근 7일 숫자 넷, 입법 동향으로 가는 링크를 그린다', () => {
    const html = draw((qc) => qc.setQueryData(REGULATORY_SUMMARY_KEY, summaryOf()));
    expect(html).toMatch(/<h2[^>]*id="dashboard-trends-title"[^>]*>입법 동향<\/h2>/);
    expect(html).toMatch(/<a[^>]*href="\/trends"[^>]*>입법 동향 보기/);
    expect(textOf(inside(html, 'dashboard-trends-items', '</p>'))).toBe('확인 전 검토 항목 3건 · 검토 중 2건');
    expect(inside(html, 'dashboard-trends-items', '</p>')).toMatch(/<a[^>]*href="\/trends"[^>]*>확인 전 검토 항목 3건<\/a>/);
    expect(textOf(inside(html, 'dashboard-trends-briefing', '</p>'))).toBe('최근 7일 새 법률안 12 국회 통과(공포 전 포함) 3 공포 5 30일 안 시행 8');
  });

  it('최근 7일 숫자는 그 조건이 걸린 전체 동향으로 간다 — 입법 동향 화면의 요약 칸과 같은 주소', () => {
    const briefing = inside(draw((qc) => qc.setQueryData(REGULATORY_SUMMARY_KEY, summaryOf())), 'dashboard-trends-briefing', '</p>');
    expect([...briefing.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'))).toEqual([
      '/trends?tab=all&preset=newBills',
      '/trends?tab=all&preset=plenaryPassed',
      '/trends?tab=all&preset=promulgated',
      '/trends?tab=all&preset=upcoming',
    ]);
  });

  it('확인 전 항목이 없으면 그렇게 적는다 — 링크로 만들지 않는다', () => {
    const html = draw((qc) => qc.setQueryData(REGULATORY_SUMMARY_KEY, summaryOf({ items: { open: 0, reviewing: 0 } })));
    expect(inside(html, 'dashboard-trends-items', '</p>')).toBe('확인 전인 검토 항목이 없습니다');
    const reviewingOnly = draw((qc) => qc.setQueryData(REGULATORY_SUMMARY_KEY, summaryOf({ items: { open: 0, reviewing: 4 } })));
    expect(textOf(inside(reviewingOnly, 'dashboard-trends-items', '</p>'))).toBe('확인 전인 검토 항목이 없습니다 · 검토 중 4건');
  });

  it('수집을 아직 시작하지 않았으면 "항목 없음"·0 대신 수집 전이라고 알린다', () => {
    const html = draw((qc) =>
      qc.setQueryData(
        REGULATORY_SUMMARY_KEY,
        summaryOf({ items: { open: 0, reviewing: 0 }, briefing: { days: 7, newBills: 0, plenaryPassed: 0, promulgated: 0, upcoming: 0 }, sources: [notStarted('assembly_bill'), notStarted('moleg_law')] }),
      ),
    );
    expect(textOf(inside(html, 'dashboard-trends-notstarted', '</p>'))).toBe('아직 수집을 시작하지 않았습니다. 아스트룸에 문의해 주세요.');
    expect(html).not.toContain('dashboard-trends-items');
    expect(html).not.toContain('dashboard-trends-briefing');
    expect(textOf(html)).not.toMatch(/없습니다|\b0\b/);
    // 입구 링크는 남는다
    expect(html).toMatch(/<a[^>]*href="\/trends"[^>]*>입법 동향 보기/);
  });

  it('원천 하나만 수집 전이면 그 숫자만 "수집 전"으로 적고 한 줄로 알린다', () => {
    const html = draw((qc) =>
      qc.setQueryData(
        REGULATORY_SUMMARY_KEY,
        summaryOf({ briefing: { days: 7, newBills: 4, plenaryPassed: 1, promulgated: 0, upcoming: 0 }, sources: [source('assembly_bill'), notStarted('moleg_law')] }),
      ),
    );
    expect(textOf(inside(html, 'dashboard-trends-briefing', '</p>'))).toBe('최근 7일 새 법률안 4 국회 통과(공포 전 포함) 1 공포 수집 전 30일 안 시행 수집 전');
    expect(textOf(html)).toContain('수집 전이거나 멈춘 원천이 있습니다. 자세한 것은 입법 동향 화면에서 볼 수 있습니다.');
  });

  it('요약을 받는 중에는 구역 틀과 받는 중 문구만 그린다', () => {
    const html = draw();
    expect(tagOf(html, 'dashboard-trends')).toContain('aria-labelledby="dashboard-trends-title"');
    expect(html).toMatch(/<p[^>]*role="status"[^>]*>입법 동향을 불러오는 중…<\/p>/);
    expect(html).not.toContain('dashboard-trends-items');
  });

  it('요약 조회가 실패하면 구역을 통째로 숨긴다 — 남은 옛 숫자도 그리지 않고 오류 문구도 대시보드에 싣지 않는다', () => {
    expect(draw((qc) => failQuery(qc, REGULATORY_SUMMARY_KEY, summaryOf()))).toBe('');
  });
});

describe('대시보드 입구의 배선과 문구 (T-243)', () => {
  it('대시보드는 관리자·편집자에게만 입구를 그린다 — 법령 개정 구역 다음에', () => {
    const page = src('apps/web/src/pages/DashboardPage.tsx');
    expect(page).toContain("import TrendsEntry from '../components/dashboard/TrendsEntry';");
    expect(page).toContain('{canCreate && <TrendsEntry />}');
    expect(page.match(/<TrendsEntry \/>/g)).toHaveLength(1);
    expect(page).toContain("const canCreate = user?.role === 'admin' || user?.role === 'editor';");
    expect(page.indexOf('{canCreate && <TrendsEntry />}')).toBeGreaterThan(page.indexOf('{canCreate && <LawAmendmentSection />}'));
  });

  it('입구는 입법 동향 화면과 같은 요약 조회를 쓴다 — 상태를 고치거나 담은 뒤 함께 다시 읽힌다', () => {
    const entry = src('apps/web/src/components/dashboard/TrendsEntry.tsx');
    expect(entry).toContain('useQuery({ queryKey: REGULATORY_SUMMARY_KEY, queryFn: regulatoryApi.summary })');
    expect(entry).toContain('if (isError) return null;');
    expect(REGULATORY_SUMMARY_KEY[0]).toBe('regulatory');
  });

  it('입구에 그리는 문구의 키는 모두 dashboard. 로 시작한다 — 대시보드 금지어 검사(tests/dashboardWording.test.ts)가 이 키들을 본다', () => {
    const entry = src('apps/web/src/components/dashboard/TrendsEntry.tsx');
    const keys = [...entry.matchAll(/t\(\s*[`'"]([^`'"]+)[`'"]/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThanOrEqual(9);
    expect(keys.filter((k) => !k.startsWith('dashboard.trends.'))).toEqual([]);
    const own = Object.keys(dashboardMessages.ko).filter((k) => k.startsWith('dashboard.trends.'));
    expect(own).toEqual(expect.arrayContaining(['dashboard.trends.title', 'dashboard.trends.open', 'dashboard.trends.newBills', 'dashboard.trends.notStarted']));
    // 그 검사와 같은 금지어 — 실시간·위험·리스크·등급·자동 매핑·충돌 판정·감시
    for (const k of own) {
      expect(ko[k], k).not.toMatch(/실시간|위험|리스크|등급|자동\s*매핑|충돌\s*판정|감시/);
      expect(en[k], k).not.toMatch(/real-?\s*time|\blive\b|\brisk|rating|\bgrade|auto-?\s*mapping|conflict|monitor/i);
    }
  });

  it('입구의 이름은 메뉴 이름과 같다(ko·en)', () => {
    expect(ko['dashboard.trends.title']).toBe(ko['layout.nav.trends']);
    expect(en['dashboard.trends.title']).toBe(en['layout.nav.trends']);
  });
});
