import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, createTenant, waitForApi } from './helpers';
import { sql } from './race';
import { RegulatorySeed, latestTrendNotice, randomWord, trendNoticeCount } from './regulatory-match-seed';

/**
 * 입법 동향 — 규칙에 닿지 않아도 문서를 담아 둔 회사의 단계 변경, 그리고 맞추기보다 먼저 사람이 항목을 고친 경우 (T-242).
 * `regulatory-match.int.test.ts` 의 단계 변경 시험은 모두 법령 규칙이 살아 있는 회사의 항목이라 아래 갈래를 재지 못한다.
 *
 * 막고 싶은 사고:
 * 1. 문서를 직접 담았거나 키워드를 지운 회사는 그 문서의 단계가 바뀌어도 표시와 알림을 받지 못한다
 * 2. 아직 표시도 알림도 하지 않은 단계 변경이, 맞추기보다 먼저 담당자가 항목을 고쳤다는 까닭으로 사라진다
 *    (회사의 맞추기가 실패해 변경 기록이 다음 실행까지 남은 사이에 메모를 고친 회사)
 * 3. 이미 알린 단계 변경을, 담당자가 표시를 지운 뒤 다시 돌린 맞추기가 또 알린다
 * 4. '해당 없음'으로 두었던 동안의 단계 변경이, 항목을 되살린 뒤 다시 돌린 맞추기에서 뒤늦게 알림으로 나간다
 */

type Tenant = Awaited<ReturnType<typeof createTenant>>;
interface Item {
  id: string;
  state: string;
  matchReasons: unknown[];
  memo: string | null;
  stageChangedAt: string | null;
  updatedAt: string;
  document: { id: string; stage: string; certainty: string };
}

describe('입법 동향 — 담아 둔 회사의 단계 변경과 맞추기 전 수정 (T-242)', () => {
  const seed = new RegulatorySeed();
  const T = seed.tag;
  const KEYWORD = `담아둠${randomWord()}`;
  const title = {
    direct: `직접담기 ${T} 지원법 일부개정법률안(홍길동의원 등 10인)`,
    kw: `${KEYWORD} 육성법 일부개정법률안(이영희의원 등 11인)`,
    early: `먼저고침 ${T} 진흥법 일부개정법률안(박철수의원 등 10인)`,
    away: `해당없음 ${T} 관리법 일부개정법률안(김철수의원 등 12인)`,
    back: `다시담기 ${T} 촉진법 일부개정법률안(최영수의원 등 10인)`,
  };
  const doc = {} as Record<keyof typeof title, string>;

  let manual: Tenant; // 규칙이 하나도 없다 — 전체 동향에서 문서를 직접 담는다
  let dropped: Tenant; // 키워드로 항목이 생긴 뒤 그 키워드를 지웠다
  let pf: Tenant; // 통합 관리자

  const tid = (t: Tenant) => t.user.tenantId as string;
  const match = async () => {
    const res = await api('/platform-admin/regulatory/match', { method: 'POST', token: pf.token });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as { events: number; tenants: number; items: number; notified: number; failed: number };
  };
  const itemOf = async (t: Tenant, documentId: string, state = 'active') => {
    const res = await api(`/regulatory/items?state=${state}&limit=100`, { token: t.token });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.items as Item[]).find((i) => i.document.id === documentId);
  };
  const add = async (t: Tenant, documentId: string, status = 201) => {
    const res = await api('/regulatory/items', { method: 'POST', token: t.token, json: { documentId } });
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body as Item;
  };
  const patch = async (t: Tenant, id: string, json: Record<string, unknown>) => {
    const res = await api(`/regulatory/items/${id}`, { method: 'PATCH', token: t.token, json });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Item;
  };
  const epochMs = (eventId: string) => Number(sql(`SELECT (extract(epoch FROM detected_at) * 1000)::bigint FROM regulatory_change_events WHERE id = '${eventId}';`));

  beforeAll(async () => {
    await waitForApi();
    manual = await createTenant('reg-manual');
    dropped = await createTenant('reg-dropped');
    pf = await createTenant('reg-hold-pf');
    sql(`UPDATE users SET platform_role='global_admin' WHERE id='${pf.user.id}';`);
    await match(); // 남아 있던 변경 기록을 비운다 — 아래 건수는 이 시험이 심은 것만 센다

    doc.direct = seed.bill({ title: title.direct, proposed: -3 });
    doc.kw = seed.bill({ title: title.kw, proposed: -2 });
    doc.early = seed.bill({ title: title.early, stage: 'committee', proposed: -9, stageDay: -2 });
    doc.away = seed.bill({ title: title.away, proposed: -4 });
    doc.back = seed.bill({ title: title.back, proposed: -4 });
    seed.flush();

    // dropped: 키워드를 더해 항목이 생기고(소급 — 알림 없음), 곧 그 키워드를 지운다. 항목은 남는다
    const keyword = await api('/regulatory/keywords', { method: 'POST', token: dropped.token, json: { keyword: KEYWORD } });
    expect(keyword.status, JSON.stringify(keyword.body)).toBe(201);
    expect(keyword.body.matched).toBe(1);
    expect((await api(`/regulatory/keywords/${keyword.body.keyword.id}`, { method: 'DELETE', token: dropped.token })).status).toBe(200);
  }, 180_000);

  afterAll(() => seed.cleanup());

  it('직접 담은 회사 — 규칙이 하나도 없어도 담아 둔 문서의 단계가 바뀌면 표시하고 알린다', async () => {
    const added = await add(manual, doc.direct);
    expect(added).toMatchObject({ state: 'open', matchReasons: [{ type: 'manual' }], stageChangedAt: null });

    const event = seed.stageChange(doc.direct, 'proposed', 'committee');
    seed.flush();
    expect(await match()).toEqual({ events: 1, tenants: 1, items: 0, notified: 1, failed: 0 });

    const item = (await itemOf(manual, doc.direct))!;
    expect(Date.parse(item.stageChangedAt!), '표시한 때는 변경 기록이 감지된 때다').toBe(epochMs(event));
    expect(item.matchReasons, '규칙에 닿지 않았으니 까닭은 그대로다').toEqual([{ type: 'manual' }]);
    expect(item.document).toMatchObject({ stage: 'committee', certainty: 'proposal' });
    expect(trendNoticeCount(tid(manual))).toBe(1);
    const notice = latestTrendNotice(tid(manual))!;
    expect(notice.title).toBe('[입법 동향] 단계가 바뀐 검토 항목 1건');
    expect(notice.body.split('\n').slice(0, 2)).toEqual(['단계가 바뀐 검토 항목 1건', `· [법률안] ${title.direct} — 소관위 심사`]);
    expect(seed.unmatched()).toBe(0);
  });

  it('키워드를 지운 회사 — 그 키워드로 생긴 항목은 남고, 단계가 바뀌면 표시하고 알린다', async () => {
    expect((await api('/regulatory/keywords', { token: dropped.token })).body.keywords).toEqual([]);
    const before = (await itemOf(dropped, doc.kw))!;
    expect(before).toMatchObject({ state: 'open', matchReasons: [{ type: 'keyword', keyword: KEYWORD }], stageChangedAt: null });
    expect(trendNoticeCount(tid(dropped)), '키워드 소급은 알리지 않았다').toBe(0);

    const event = seed.stageChange(doc.kw, 'proposed', 'plenary_passed', { plenary: 0 });
    seed.flush();
    expect(await match()).toEqual({ events: 1, tenants: 1, items: 0, notified: 1, failed: 0 });

    const item = (await itemOf(dropped, doc.kw))!;
    expect(Date.parse(item.stageChangedAt!)).toBe(epochMs(event));
    expect(item.matchReasons, '지운 키워드의 까닭도 남는다').toEqual([{ type: 'keyword', keyword: KEYWORD }]);
    expect(trendNoticeCount(tid(dropped))).toBe(1);
    expect(latestTrendNotice(tid(dropped))!.body).toContain(`· [국회 통과(공포 전)] ${title.kw} — 본회의 의결`);
    expect(trendNoticeCount(tid(manual)), '담지 않은 회사에는 가지 않는다').toBe(1);
  });

  it('맞추기보다 먼저 담당자가 항목을 고쳐도, 아직 알리지 않은 단계 변경은 표시되고 알림이 간다', async () => {
    const added = await add(manual, doc.early);
    // 단계 변경을 수집이 감지했지만 이 회사의 맞추기는 아직 돌지 않았다(실패해 다음 실행을 기다리는 사이)
    const event = seed.stageChange(doc.early, 'committee', 'plenary_passed', { plenary: 0 });
    seed.flush();
    const patched = await patch(manual, added.id, { memo: '통과 여부 확인 중' });
    expect(patched).toMatchObject({ memo: '통과 여부 확인 중', stageChangedAt: null });
    expect(patched.document.stage).toBe('plenary_passed');
    const count = trendNoticeCount(tid(manual));

    expect(await match()).toEqual({ events: 1, tenants: 1, items: 0, notified: 1, failed: 0 });

    const item = (await itemOf(manual, doc.early))!;
    expect(item.stageChangedAt, '한 번도 표시하지 않은 단계 변경이다').not.toBeNull();
    expect(Date.parse(item.stageChangedAt!)).toBe(epochMs(event));
    expect(item).toMatchObject({ memo: '통과 여부 확인 중', updatedAt: patched.updatedAt });
    expect(trendNoticeCount(tid(manual)), '다른 관리자·편집자도 이 알림으로 안다').toBe(count + 1);
    expect(latestTrendNotice(tid(manual))!.body).toContain(`· [국회 통과(공포 전)] ${title.early} — 본회의 의결`);
    expect(seed.unmatched()).toBe(0);
  });

  it('이미 알린 단계 변경은, 담당자가 표시를 지운 뒤 같은 기록을 다시 봐도 또 알리지 않는다', async () => {
    const item = (await itemOf(manual, doc.early))!;
    expect((await patch(manual, item.id, { memo: '본회의 통과 확인' })).stageChangedAt).toBeNull();
    const counts = [trendNoticeCount(tid(manual)), trendNoticeCount(tid(dropped))];

    seed.resetMatched(); // 다른 회사가 실패해 변경 기록이 남은 것처럼 — 같은 기록을 다시 본다
    expect(await match()).toMatchObject({ events: 3, tenants: 0, items: 0, notified: 0, failed: 0 });

    expect((await itemOf(manual, doc.early))!.stageChangedAt).toBeNull();
    expect((await itemOf(manual, doc.direct))!.stageChangedAt, '고치지 않은 항목의 표시는 그대로 남는다').not.toBeNull();
    expect([trendNoticeCount(tid(manual)), trendNoticeCount(tid(dropped))]).toEqual(counts);
  });

  it("'해당 없음'으로 둔 동안의 단계 변경은 되살린 뒤 다시 돌려도 알리지 않는다 — 되살린 뒤의 변경은 알린다", async () => {
    const away = await add(manual, doc.away);
    const back = await add(manual, doc.back);
    await patch(manual, away.id, { state: 'dismissed' });
    await patch(manual, back.id, { state: 'dismissed' });
    seed.stageChange(doc.away, 'proposed', 'committee');
    seed.stageChange(doc.back, 'proposed', 'committee');
    seed.flush();
    const count = trendNoticeCount(tid(manual));

    expect(await match()).toEqual({ events: 2, tenants: 0, items: 0, notified: 0, failed: 0 });
    expect(await itemOf(manual, doc.away, 'dismissed')).toMatchObject({ state: 'dismissed', stageChangedAt: null });

    // 되살린다 — 한 건은 상태를 고쳐서, 한 건은 다시 담아서
    expect((await patch(manual, away.id, { state: 'open' })).state).toBe('open');
    expect((await add(manual, doc.back, 200)).state).toBe('open');
    seed.resetMatched(); // 그 변경 기록이 아직 남아 있었다면
    expect(await match()).toMatchObject({ tenants: 0, items: 0, notified: 0, failed: 0 });
    expect((await itemOf(manual, doc.away))!.stageChangedAt).toBeNull();
    expect((await itemOf(manual, doc.back))!.stageChangedAt).toBeNull();
    expect(trendNoticeCount(tid(manual))).toBe(count);

    const passed = seed.stageChange(doc.away, 'committee', 'plenary_passed', { plenary: 0 });
    const voted = seed.stageChange(doc.back, 'committee', 'committee_passed');
    seed.flush();
    expect(await match()).toEqual({ events: 2, tenants: 1, items: 0, notified: 1, failed: 0 });
    expect(Date.parse((await itemOf(manual, doc.away))!.stageChangedAt!)).toBe(epochMs(passed));
    expect(Date.parse((await itemOf(manual, doc.back))!.stageChangedAt!)).toBe(epochMs(voted));
    expect(trendNoticeCount(tid(manual))).toBe(count + 1);
    expect(latestTrendNotice(tid(manual))!.title).toBe('[입법 동향] 단계가 바뀐 검토 항목 2건');
  });

  it('담아 둔 회사를 문서 id 로만 찾는 조회가 색인을 쓴다 — 회사와 항목이 늘어도 맞추기가 검토 항목 표 전체를 읽지 않게', () => {
    const def = sql(`SELECT indexdef FROM pg_indexes WHERE tablename = 'regulatory_review_items' AND indexname = 'regulatory_review_items_document_id_idx'`);
    expect(def).toContain('(document_id)');
    // 맞추기(regulatory-match-pending 의 collectHits)는 문서 id 로만 찾는다. 시험 DB 의 표는 작아 순차 읽기나 고유 색인을 통째로
    // 훑는 비트맵 읽기가 더 싸게 잡히므로, 둘을 끄고 문서 id 한 값으로 찾는 계획을 본다 — 색인이 없으면 고유 색인 전체 읽기로 간다
    const plan = sql(`SET enable_seqscan = off; SET enable_bitmapscan = off;
      EXPLAIN SELECT tenant_id FROM regulatory_review_items WHERE document_id = '${doc.direct}';`);
    expect(plan).toMatch(/Index (Only )?Scan using regulatory_review_items_document_id_idx/);
  });
});
