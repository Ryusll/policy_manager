import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import LawChangeList from '../apps/web/src/components/LawChangeList';
import type { LawChangeListItem, LawImpact } from '../apps/web/src/api/lawChanges';
import { needsTargetChange, targetChangeRow, withTargetChange } from '../apps/web/src/lib/lawChangeTarget';

/**
 * 알림이 가리키는 변경이 법령 화면 목록(최근 30건) 밖일 때 (T-240 검토 반영, SRS LAW-30 — 이동은 법령 화면의 그 변경).
 *
 * 막고 싶은 사고: 변경이 30건을 넘는 판이나 그 뒤로 판이 더 쌓인 법령에서, 알림(`/laws/:id?change=`)을 눌러도 펼칠 줄이 없어
 * 무엇이 바뀌었는지 보이지 않는다. 확인 알림은 그 회사의 추천 연결이 닿는 변경을 가리켜 목록 밖일 수 있다(개정 후보 알림도 같다).
 */
const LAW = 'L1';
const row = (i: number, o: Partial<LawChangeListItem> = {}): LawChangeListItem => ({
  id: `e${i}`,
  lawId: LAW,
  lawName: '근로기준법',
  lawArticleId: `la${i}`,
  nodeKey: `${i}//`,
  label: `제${i}조`,
  changeType: 'modified',
  beforeContent: `옛 문구 ${i}`,
  afterContent: `새 문구 ${i}`,
  promulgatedDate: '2026-12-10',
  lawEffectiveDate: '2027-01-19',
  version: { lawType: '법률', promulgationNo: '302' },
  effectiveNotes: null,
  receivedVia: 'poll',
  detectedAt: '2026-12-19T01:00:00.000Z',
  impact: { confirmed: 0, suggested: 0 },
  ...o,
});
/** 목록 30건(제1조~제30조) — 화면이 받는 상한 */
const LIST = Array.from({ length: 30 }, (_, i) => row(i + 1));
const impactOf = (i: number, o: Partial<LawImpact['event']> = {}, suggestedCount = 1): LawImpact => {
  const { impact: _impact, ...event } = row(i, o);
  return { event: { ...event, revisionReason: null }, asOf: '2027-01-19', impacted: [], suggestedCount, unresolvable: null };
};

function render(opts: { openId?: string | null; impact?: LawImpact; affectedOnly?: boolean; list?: LawChangeListItem[] }) {
  const client = new QueryClient();
  const affected = opts.affectedOnly ?? false;
  client.setQueryData(['law-changes', 'list', LAW, affected, 30], opts.list ?? LIST);
  if (opts.impact) client.setQueryData(['law-changes', 'impact', opts.impact.event.id], opts.impact);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(MemoryRouter, null, createElement(LawChangeList, { lawId: LAW, affectedOnlyDefault: affected, expandable: true, initialOpenId: opts.openId })),
    ),
  );
}
const rowsIn = (html: string) => html.split('<li').length - 1;

describe('법령 화면 개정 내역 — 주소로 들어온 변경이 목록 밖이면 따로 받아 붙인다 (T-240 검토 반영)', () => {
  it('목록에 없는 변경(31번째)도 줄로 그리고 펼친다 — 수는 영향 응답으로, 확인 필요 N', () => {
    const html = render({ openId: 'e31', impact: impactOf(31, {}, 2) });
    expect(rowsIn(html)).toBe(31);
    expect(html).toContain('제31조');
    expect(html).toContain('확인 필요 2');
    // 펼친 줄은 하나 — 들어온 그 변경이고, 변경 전후 문구가 보인다
    expect(html.split('aria-expanded="true"').length - 1).toBe(1);
    expect(html).toContain('새 문구 31');
    // 목록은 최근 순이라 목록 밖의 변경은 끝에 온다
    expect(html.lastIndexOf('제31조')).toBeGreaterThan(html.lastIndexOf('제30조'));
  });

  it('목록에 있는 변경이면 붙이지 않는다 — 그 줄을 펼칠 뿐이다', () => {
    const html = render({ openId: 'e7', impact: impactOf(7) });
    expect(rowsIn(html)).toBe(30);
    expect(html.split('aria-expanded="true"').length - 1).toBe(1);
  });

  it('주소의 법령과 다른 법령의 변경은 이 목록에 붙이지 않는다', () => {
    const html = render({ openId: 'e31', impact: impactOf(31, { lawId: 'L2', lawName: '다른법' }) });
    expect(rowsIn(html)).toBe(30);
    expect(html).not.toContain('제31조');
  });

  it("'우리 회사 조문에 걸린 변경만'으로 거른 목록에는 붙이지 않는다 — 거른 까닭이 흐려진다", () => {
    const html = render({ openId: 'e31', impact: impactOf(31), affectedOnly: true });
    expect(rowsIn(html)).toBe(30);
  });

  it('들어온 변경이 없으면(주소에 change 가 없다) 목록 그대로다', () => {
    expect(rowsIn(render({}))).toBe(30);
    expect(render({})).not.toContain('aria-expanded="true"');
  });
});

describe('목록 밖의 변경을 받을지, 어떻게 한 줄로 만드는지 (T-240 검토 반영)', () => {
  const base = { targetId: 'e31', lawId: LAW, loaded: true, affectedOnly: false, events: LIST };

  it('들어온 변경이 있고 다 받은 목록에 없을 때만 따로 받는다', () => {
    expect(needsTargetChange(base)).toBe(true);
    expect(needsTargetChange({ ...base, targetId: 'e30' })).toBe(false);
    expect(needsTargetChange({ ...base, targetId: null })).toBe(false);
    // 목록을 받기 전에는 없는지 알 수 없다 — 먼저 받으면 목록에 있는 변경을 두 번 받는다
    expect(needsTargetChange({ ...base, loaded: false, events: [] })).toBe(false);
    expect(needsTargetChange({ ...base, affectedOnly: true })).toBe(false);
    // 법령 목록 화면(모든 법령의 변경)은 주소로 들어오는 변경이 없다
    expect(needsTargetChange({ ...base, lawId: undefined })).toBe(false);
  });

  it('한 줄의 수는 목록과 같은 뜻 — 확정 연결이 걸린 조문 수(영향 목록의 줄 수)와 추천 연결이 걸린 조문 수', () => {
    const impact = { ...impactOf(31, {}, 3), impacted: [{}, {}] as LawImpact['impacted'] };
    const made = targetChangeRow(impact, LAW);
    expect(made).toMatchObject({ id: 'e31', lawId: LAW, label: '제31조', impact: { confirmed: 2, suggested: 3 } });
    expect(targetChangeRow(undefined, LAW)).toBeNull();
    expect(targetChangeRow(impact, 'L2')).toBeNull();
    expect(targetChangeRow(impact, undefined)).toBeNull();
  });

  it('끝에 한 번만 붙인다 — 그 사이 목록에 들어왔으면(다시 받은 목록) 겹쳐 그리지 않는다', () => {
    const extra = row(31);
    expect(withTargetChange(LIST, extra).map((e) => e.id).slice(-2)).toEqual(['e30', 'e31']);
    expect(withTargetChange(LIST, null)).toBe(LIST);
    const grown = [...LIST, extra];
    expect(withTargetChange(grown, extra)).toBe(grown);
  });
});
