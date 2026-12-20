import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { regulatoryMessages } from '../apps/web/src/i18n/messages.regulatory';
import { dashboardMessages } from '../apps/web/src/i18n/messages.dashboard';
import { messages } from '../apps/web/src/i18n/messages';

/*
 * 입법 동향 문구(T-243, SRS LAW-34·32) — ko·en 짝, 화면이 쓰는 키가 모두 있는지, 법률안을 확정된 것처럼 적지 않는지,
 * 고객 화면에 운영 사정(설정 필요·인증키)을 싣지 않는지. 대시보드 입구 키의 금지어는 tests/dashboardWording.test.ts 가
 * `dashboard.` 로 시작하는 키 전부에 건다(tests/trendsDashboardEntry.test.ts 가 입구 키가 그 안에 드는지 본다).
 */
const ROOT = join(__dirname, '..');
const WEB_SRC = join(ROOT, 'apps/web/src');
const ko = regulatoryMessages.ko;
const en = regulatoryMessages.en;
const allKo = messages.ko as Record<string, string>;
const allEn = messages.en as Record<string, string>;

/** 입법 동향이 쓰는 키 — 화면 문구(regulatory.*), 대시보드 입구(dashboard.trends.*), 메뉴 이름 */
const isTrendsKey = (k: string) => k.startsWith('regulatory.') || k.startsWith('dashboard.trends.') || k === 'layout.nav.trends';
const trendsKeys = Object.keys(allKo).filter(isTrendsKey);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'i18n' ? [] : walk(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

/** 주석을 뺀 원문 — 주석의 설명글을 문구로 세지 않는다 */
const code = (file: string) =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

const sources = walk(WEB_SRC).map((file) => ({ file: file.slice(ROOT.length + 1), text: code(file) }));
const KEY_HEAD = '(?:regulatory|dashboard\\.trends)\\.';
/** 원문에 그대로 적힌 키 */
const literalKeys = sources.flatMap(({ file, text }) => [...text.matchAll(new RegExp(`['"](${KEY_HEAD}[A-Za-z0-9_.]+)['"]`, 'g'))].map((m) => ({ file, key: m[1] })));
/** `regulatory.state.${state}` 처럼 조립하는 키 — `${…}` 자리에 낱말 하나가 오는 꼴로 본다 */
const templateKeys = sources.flatMap(({ file, text }) => [...text.matchAll(new RegExp(`\`(${KEY_HEAD}[^\`]*)\``, 'g'))].map((m) => ({ file, template: m[1] })));
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const patternOf = (template: string) => new RegExp(`^${template.split(/\$\{[^}]*\}/).map(escapeRe).join('[A-Za-z0-9_]+')}$`);

describe('입법 동향 문구 — ko·en 짝 (T-243)', () => {
  it('화면 문구 파일의 키는 두 언어가 같고, 빈 문구가 없다', () => {
    expect(Object.keys(ko).length).toBeGreaterThan(150);
    expect(Object.keys(en).sort()).toEqual(Object.keys(ko).sort());
    for (const table of [ko, en]) for (const [k, v] of Object.entries(table)) expect(v.trim(), k).not.toBe('');
  });

  it('키는 모두 regulatory. 로 시작한다 — 메뉴 이름과 대시보드 입구는 제 파일에 있다', () => {
    expect(Object.keys(ko).filter((k) => !k.startsWith('regulatory.'))).toEqual([]);
    expect(Object.keys(dashboardMessages.ko).filter((k) => k.startsWith('dashboard.trends.')).length).toBeGreaterThanOrEqual(12);
    expect(allKo['layout.nav.trends']).toBe('입법 동향');
    expect(allEn['layout.nav.trends']).toBe('Legislation');
  });

  it('messages.ts 가 펼쳐 넣은 키를 뒤에서 다시 정의해 덮지 않는다', () => {
    for (const [k, v] of Object.entries(ko)) expect(allKo[k], k).toBe(v);
    for (const [k, v] of Object.entries(en)) expect(allEn[k], k).toBe(v);
  });

  it('두 언어의 `{이름}` 자리가 같다 — 한쪽에서만 값이 빠지지 않는다', () => {
    const slots = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of trendsKeys) expect(slots(allEn[k] ?? ''), k).toEqual(slots(allKo[k]));
  });
});

describe('화면이 쓰는 키와 문구 표가 맞는다 (T-243)', () => {
  it('원문에서 키를 뽑아 낸다 — 뽑기가 고장 나면 아래 대조가 헛돈다', () => {
    expect(literalKeys.length).toBeGreaterThan(120);
    expect(templateKeys.length).toBeGreaterThan(12);
    expect(literalKeys.map((l) => l.key)).toEqual(expect.arrayContaining(['regulatory.subtitle', 'regulatory.certainty.passed', 'dashboard.trends.open', 'regulatory.admin.runTimeout']));
    expect(templateKeys.map((l) => l.template)).toEqual(expect.arrayContaining(['regulatory.state.${state}', 'dashboard.trends.${c.preset}']));
  });

  it('화면에 그대로 적힌 키는 ko·en 에 모두 있다 — 없는 키는 키 이름이 화면에 그대로 나온다', () => {
    const missing = literalKeys.filter(({ key }) => typeof allKo[key] !== 'string' || typeof allEn[key] !== 'string');
    expect(missing).toEqual([]);
  });

  it('조립하는 키는 맞는 문구가 하나 이상 있다', () => {
    const orphan = templateKeys.filter(({ template }) => !trendsKeys.some((k) => patternOf(template).test(k)));
    expect(orphan).toEqual([]);
  });

  it('쓰이지 않는 문구가 남아 있지 않다', () => {
    const used = new Set(literalKeys.map((l) => l.key));
    const patterns = templateKeys.map((l) => patternOf(l.template));
    const dead = trendsKeys.filter((k) => k !== 'layout.nav.trends' && !used.has(k) && !patterns.some((p) => p.test(k)));
    expect(dead).toEqual([]);
  });

  it('새 화면 파일에는 한국어 문구를 직접 적지 않는다 — 모두 키로 부른다', () => {
    const mine = sources.filter(({ file }) =>
      /components\/trends\/|components\/platform\/Regulatory|components\/dashboard\/TrendsEntry|pages\/TrendsPage|hooks\/useTrends|lib\/(regulatoryView|regulatoryIngest|trendsFilter|trendsWrite)|api\/regulatory/.test(file),
    );
    expect(mine.length).toBeGreaterThanOrEqual(21);
    expect(mine.map((m) => m.file)).toEqual(expect.arrayContaining(['apps/web/src/lib/trendsWrite.ts', 'apps/web/src/hooks/useTrendsLocal.ts', 'apps/web/src/hooks/useTrendsListScroll.ts']));
    for (const { file, text } of mine) expect(text.match(/[가-힣]+/g) ?? [], file).toEqual([]);
  });
});

describe('법률안을 확정된 것처럼 적지 않는다 (T-243, SRS LAW-32)', () => {
  it("입법 동향 문구 어디에도 '개정된다'·'시행된다' 같은 단정 표현이 없다", () => {
    for (const k of trendsKeys) {
      expect(allKo[k], k).not.toMatch(/개정된다|시행된다|개정됩니다|시행됩니다|개정될 예정|시행될 예정/);
      expect(allEn[k], k).not.toMatch(/will be amended|will take effect|will come into force/i);
    }
  });

  it('법률안을 가리키는 문구는 확정·의무로 읽히는 말을 쓰지 않는다 — 확정이 아니라는 표시만 둔다', () => {
    const billKeys = trendsKeys.filter((k) =>
      /^regulatory\.(certainty\.(proposal|passed)|briefing\.(newBills|plenaryPassed)|docs\.preset\.(newBills|plenaryPassed)|docs\.type\.bill|sources\.kind\.bill|stage\.(proposed|committee|committee_passed|judiciary|plenary_passed|transferred))|^dashboard\.trends\.(newBills|plenaryPassed)$/.test(k),
    );
    expect(billKeys.length).toBeGreaterThanOrEqual(16);
    for (const k of billKeys) {
      expect(allKo[k].replace(/확정 아님/g, ''), k).not.toMatch(/확정|의무|시행|개정됨|바뀝니다/);
      expect(allEn[k].replace(/not final/gi, ''), k).not.toMatch(/\bfinal\b|mandatory|must|in force|takes effect/i);
    }
  });

  it('국회를 통과한 법률안에는 공포 전이라는 것을 함께 적는다', () => {
    expect(ko['regulatory.certainty.passed']).toBe('국회 통과(공포 전)');
    expect(ko['regulatory.briefing.plenaryPassedSub']).toContain('공포 전');
    expect(ko['regulatory.docs.preset.plenaryPassed']).toContain('공포 전');
    expect(en['regulatory.certainty.passed']).toContain('not yet promulgated');
    expect(en['regulatory.briefing.plenaryPassedSub']).toContain('not yet promulgated');
  });

  it('검토 항목은 알림과 목록일 뿐이라는 것을 화면에 적는다 — 규정이 저절로 바뀌는 것으로 읽히지 않게', () => {
    expect(ko['regulatory.items.note']).toContain('규정은 바뀌지 않으며');
    expect(en['regulatory.items.note']).toContain('do not change any policy');
  });
});

describe('고객 화면과 통합 관리의 말 (T-243, SRS LAW-34)', () => {
  const customer = trendsKeys.filter((k) => !k.startsWith('regulatory.admin.'));

  it("고객 화면 문구에는 운영 사정을 싣지 않는다 — '설정 필요'·인증키·서버 로그는 통합 관리 패널에만", () => {
    for (const k of customer) {
      expect(allKo[k], k).not.toMatch(/설정 필요|인증키|환경 변수|서버 로그|예약 작업/);
      expect(allEn[k], k).not.toMatch(/setup needed|credential|environment|server log|scheduled/i);
    }
    expect(ko['regulatory.admin.state.needsConfig']).toBe('설정 필요');
    expect(ko['regulatory.admin.needsConfigHint']).toContain('인증키');
  });

  it("수집 전 안내는 '아스트룸에 문의'로 맺는다(임시 운영 방침 T-125 의 말투) — 원천 줄·검토 항목·전체 동향·대시보드", () => {
    for (const k of ['regulatory.sources.notStarted', 'regulatory.items.empty.notCollected.desc', 'regulatory.docs.empty.notCollected.desc', 'dashboard.trends.notStarted']) {
      expect(allKo[k], k).toContain('아스트룸에 문의');
      expect(allEn[k], k).toContain('contact Astrum');
    }
    expect(ko['regulatory.sources.notStarted']).toBe('아직 수집을 시작하지 않았습니다. 아스트룸에 문의해 주세요.');
  });

  it("수집 전 안내는 '없습니다'로 끝맺지 않는다 — 빈 목록이 '소식 없음'으로 읽히지 않게", () => {
    for (const k of trendsKeys.filter((key) => /notCollected|notStarted/.test(key))) expect(allKo[k], k).not.toMatch(/없습니다/);
  });

  it('멈춤 안내에는 서버와 같은 기준 시간(36시간)이 들어갈 자리가 있다', () => {
    expect(ko['regulatory.sources.stale']).toContain('{hours}시간 넘게 성공하지 못했습니다');
    expect(ko['regulatory.admin.staleHint']).toContain('{hours}시간');
  });

  it('빈 검토 목록은 다음에 할 일을 알려 준다 — 키워드를 더하거나 법령을 연결한다', () => {
    expect(ko['regulatory.items.empty.active.desc']).toMatch(/관심 키워드를 더하거나 법령을 규정 조문과 연결하면/);
    expect(ko['regulatory.keywords.added']).toContain('최근 {days}일 문서 {count}건을 검토 항목에 올렸습니다');
  });
});
