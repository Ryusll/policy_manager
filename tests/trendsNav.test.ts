import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { ROUTE_SECTIONS, breadcrumbFor, navItemsFor, type NavContext } from '../apps/web/src/lib/routeSections';
import { privateRouteRedirect, roleCanOpen, viewerCanOpen } from '../apps/web/src/lib/viewerAccess';
import { DesktopNavView, MobileNavView } from '../apps/web/src/components/TopNav';

/*
 * 입법 동향 메뉴와 경로(T-243 완료 정의 ①, SRS NFR-10) — 관리자·편집자의 업무 메뉴, 열람자는 메뉴에도 주소로도 열리지 않는다.
 * 역할·플랜·규정 질문 설정 72가지 조합의 대조는 tests/topNav.test.ts 가 한다.
 */
const ROOT = join(__dirname, '..');
const src = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const ctx = (role: string, over: Partial<NavContext> = {}): NavContext => ({ role, platformRole: null, canUseApi: false, askConfigured: false, askEnabled: false, ...over });
const mainPaths = (c: NavContext) => navItemsFor(c).main.map((i) => i.path);

function renderNav(view: 'desktop' | 'mobile', c: NavContext, path = '/') {
  const el = view === 'desktop' ? createElement(DesktopNavView, { ctx: c }) : createElement(MobileNavView, { ctx: c, onNavigate: () => undefined });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: [path] }, el)));
}

describe('입법 동향 메뉴 (T-243)', () => {
  it('경로 표에 업무 메뉴로 있다 — 개정 검토 바로 다음, 통합검색 앞', () => {
    const row = ROUTE_SECTIONS.find((s) => s.segment === 'trends');
    expect(row).toEqual({ segment: 'trends', labelKey: 'layout.nav.trends', nav: { id: 'nav-trends', group: 'main' } });
    const segments = ROUTE_SECTIONS.map((s) => s.segment);
    expect(segments.indexOf('trends')).toBe(segments.indexOf('amendments') + 1);
    expect(segments.indexOf('trends')).toBe(segments.indexOf('search') - 1);
  });

  it('관리자·편집자에게 보이고 열람자에게는 보이지 않는다', () => {
    expect(mainPaths(ctx('admin'))).toEqual(['/', '/policies', '/laws', '/amendments', '/trends', '/search']);
    expect(mainPaths(ctx('editor'))).toEqual(['/', '/policies', '/laws', '/amendments', '/trends', '/search']);
    expect(mainPaths(ctx('viewer'))).toEqual(['/search']);
    expect(mainPaths(ctx('viewer', { platformRole: 'global_admin', canUseApi: true, askConfigured: true, askEnabled: true }))).not.toContain('/trends');
  });

  it('플랜·규정 질문 설정·플랫폼 역할과 상관없이 보인다 — 따로 노출 조건을 두지 않았다', () => {
    expect(ROUTE_SECTIONS.find((s) => s.segment === 'trends')?.nav?.show).toBeUndefined();
    for (const role of ['admin', 'editor']) {
      for (const over of [{}, { canUseApi: true }, { askConfigured: true, askEnabled: true }, { platformRole: 'global_admin' }]) {
        expect(mainPaths(ctx(role, over)), `${role} ${JSON.stringify(over)}`).toContain('/trends');
      }
    }
  });

  it('열람자가 주소로 들어오면 통합검색으로 돌려보낸다 — 대소문자·끝 슬래시를 바꿔도, 관리자·편집자는 연다', () => {
    for (const path of ['/trends', '/trends/', '/Trends', '/TRENDS', '/trends?tab=all']) {
      expect(privateRouteRedirect({ role: 'viewer' }, path.split('?')[0]), path).toBe('/search');
      expect(viewerCanOpen(path.split('?')[0]), path).toBe(false);
    }
    expect(privateRouteRedirect({ role: 'viewer', platformRole: 'global_admin' }, '/trends')).toBe('/search');
    for (const role of ['admin', 'editor']) {
      expect(privateRouteRedirect({ role }, '/trends'), role).toBeNull();
      expect(roleCanOpen(role, '/trends'), role).toBe(true);
    }
  });

  it('열람자 허용 목록에 넣지 않았다', () => {
    expect(src('apps/web/src/lib/viewerAccess.ts')).not.toContain('trends');
  });

  it('App.tsx 에 화면 경로가 있고, 경로 표시는 메뉴와 같은 이름을 쓴다', () => {
    const app = src('apps/web/src/App.tsx');
    expect(app).toContain("import TrendsPage from './pages/TrendsPage';");
    expect(app).toContain('<Route path="trends" element={<TrendsPage />} />');
    expect(breadcrumbFor('/trends')).toEqual([{ kind: 'section', labelKey: 'layout.nav.trends', to: '/trends' }]);
  });
});

describe('입법 동향 메뉴 그리기 (T-243)', () => {
  const ids = (html: string) => [...html.matchAll(/id="(nav-[\w-]+)"/g)].map((m) => m[1]);
  const link = (html: string, id: string) => html.match(new RegExp(`<a[^>]*id="${id}"[^>]*>[\\s\\S]*?</a>`))?.[0] ?? '';

  it('데스크톱 상단 메뉴 — 개정 검토 다음에 아이콘과 이름으로 그리고 /trends 로 간다', () => {
    const html = renderNav('desktop', ctx('editor'));
    expect(ids(html)).toEqual(['nav-dashboard', 'nav-policies', 'nav-laws', 'nav-amendments', 'nav-trends', 'nav-search', 'nav-admin-group']);
    const trends = link(html, 'nav-trends');
    expect(trends).toContain('href="/trends"');
    expect(trends).toMatch(/<svg[\s\S]*<\/svg>입법 동향<\/a>$/);
  });

  it('메뉴에 숫자 배지를 달지 않는다 — 입구의 숫자는 대시보드에만 둔다', () => {
    const topNav = src('apps/web/src/components/TopNav.tsx');
    expect(topNav).toContain("'nav-trends': Landmark,");
    expect(topNav.match(/path === '\/amendments' && <AmendmentsNavBadge \/>/g)).toHaveLength(2);
    expect(topNav).not.toMatch(/path === '\/trends'/);
    // 그린 결과도 아이콘과 이름뿐이다
    expect(link(renderNav('desktop', ctx('admin')), 'nav-trends')).toMatch(/<\/svg>입법 동향<\/a>$/);
    expect(link(renderNav('mobile', ctx('admin')), 'nav-trends-mobile')).toMatch(/<\/svg>입법 동향<\/a>$/);
  });

  it('입법 동향 화면에 있으면 그 메뉴가 현재 위치로 보인다', () => {
    expect(link(renderNav('desktop', ctx('admin'), '/trends'), 'nav-trends')).toContain('aria-current="page"');
    expect(link(renderNav('desktop', ctx('admin'), '/Trends'), 'nav-trends')).toContain('border-gold-500');
    expect(link(renderNav('desktop', ctx('admin'), '/amendments'), 'nav-trends')).not.toContain('aria-current');
    expect(link(renderNav('mobile', ctx('admin'), '/trends'), 'nav-trends-mobile')).toContain('aria-current="page"');
  });

  it('열람자의 메뉴에는 그리지 않는다 — 데스크톱·모바일', () => {
    const viewer = ctx('viewer', { askConfigured: true, askEnabled: true });
    expect(ids(renderNav('desktop', viewer))).toEqual(['nav-search', 'nav-ask']);
    expect(renderNav('mobile', viewer)).not.toContain('nav-trends');
  });

  /*
   * 실제 화면에서 잰 값(Chrome, 업무 메뉴 일곱 + 관리 묶음, 개정 검토 배지 99+): 항목 좌우 px-5 면 메뉴 끝이 한국어 989px·영어 1025px 이라
   * 영어에서 1024px 화면이 가로로 밀렸다. lg~xl 사이에서 px-4 로 줄이면 925px·961px 이다.
   */
  it('좁은 데스크톱 폭(lg)에서는 항목 사이를 줄인다 — 업무 메뉴 일곱과 관리 묶음이 1024px 에 들게, 넓은 화면(xl)은 그대로', () => {
    const html = renderNav('desktop', ctx('admin', { askConfigured: true, askEnabled: true, platformRole: 'global_admin', canUseApi: true }));
    const main = ['nav-dashboard', 'nav-policies', 'nav-laws', 'nav-amendments', 'nav-trends', 'nav-search', 'nav-ask'];
    expect(ids(html)).toEqual([...main, 'nav-admin-group']);
    for (const id of main) {
      const classes = (link(html, id).match(/class="([^"]*)"/)?.[1] ?? '').split(/\s+/);
      expect(classes, id).toContain('px-4');
      expect(classes, id).toContain('xl:px-5');
      expect(classes, id).not.toContain('px-5');
    }
    // '관리' 묶음 버튼도 같은 간격을 쓴다
    const group = html.match(/<button[^>]*id="nav-admin-group"[^>]*>/)?.[0] ?? '';
    expect(group).toMatch(/class="[^"]*\bpx-4 xl:px-5\b[^"]*"/);
  });
});
