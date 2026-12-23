import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, createTenant, waitForApi } from './helpers';
import { sql } from './race';
import { RegulatorySeed, latestTrendNotice, reviewItemCount, trendNoticeCount } from './regulatory-match-seed';

/**
 * 입법 동향 — 변경 기록이 많을 때의 맞추기 (T-242). 맞추기는 변경 기록을 1,000건씩, 한 차례에 20묶음(2만 건)까지 읽는다.
 * 처음 수집이나 국회 임기 끝의 일괄 폐기처럼 한꺼번에 많이 생기거나, 실패가 이어져 밀린 기록이 쌓인 때를 본다.
 *
 * 막고 싶은 사고:
 * 1. 오래된 변경 기록 2만 건이 계속 실패하는 회사에 닿아 있으면, 그 뒤에 감지된 기록은 어느 회사 것이든 영영 읽히지 않는다
 * 2. 2만 건을 넘는 나머지를 다음 실행(하루 뒤)으로 미뤄, 한 수집분에 회사가 알림을 두 번 받는다
 * 3. 차례를 나눠 읽는 탓에 같은 문서의 단계 변경을 두 번 세어 알림의 건수가 부푼다
 * 4. 1,000건을 넘는 묶음을 이어 읽다가 빠뜨리거나 두 번 읽는다(감지 시각이 모두 같은 기록 포함)
 */

type Tenant = Awaited<ReturnType<typeof createTenant>>;
type MatchResult = { events: number; tenants: number; items: number; notified: number; failed: number };

/** 한 차례에 읽는 상한(1,000건 × 20묶음)을 넘는 수 */
const BULK = 21_000;
const LONG = 300_000;

describe('입법 동향 — 변경 기록이 많을 때의 맞추기 (T-242)', () => {
  const seed = new RegulatorySeed();
  const T = seed.tag;
  const WIDE = `대량${T}`;
  const LATE = `뒤늦은${T}`;
  const lateTitle = `${LATE} 지원법 일부개정법률안(홍길동의원 등 10인)`;

  let wide: Tenant; // 키워드가 대량으로 심은 문서 전부에 닿는다
  let late: Tenant; // 그 뒤에 감지된 문서 한 건에만 닿는다
  let pf: Tenant; // 통합 관리자
  let lateDoc = '';

  const tid = (t: Tenant) => t.user.tenantId as string;
  const match = async (): Promise<MatchResult> => {
    const res = await api('/platform-admin/regulatory/match', { method: 'POST', token: pf.token });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as MatchResult;
  };
  const marked = () =>
    sql(`SELECT count(*) || '|' || count(DISTINCT stage_changed_at) FROM regulatory_review_items WHERE tenant_id = '${tid(wide)}' AND stage_changed_at IS NOT NULL;`);
  const dropFailure = () => sql(`DROP TRIGGER IF EXISTS t242_bulk_fail ON regulatory_review_items; DROP FUNCTION IF EXISTS t242_bulk_fail();`);

  beforeAll(async () => {
    await waitForApi();
    wide = await createTenant('reg-bulk-wide');
    late = await createTenant('reg-bulk-late');
    pf = await createTenant('reg-bulk-pf');
    sql(`UPDATE users SET platform_role='global_admin' WHERE id='${pf.user.id}';`);
    await match(); // 남아 있던 변경 기록을 비운다 — 아래 건수는 이 시험이 심은 것만 센다

    for (const [tenant, keyword] of [[wide, WIDE], [late, LATE]] as const) {
      const res = await api('/regulatory/keywords', { method: 'POST', token: tenant.token, json: { keyword } });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.matched).toBe(0);
    }
    seed.bulkBills(BULK, WIDE); // 변경 기록의 감지 시각은 한 시간 전
    lateDoc = seed.bill({ title: lateTitle, proposed: 0 });
    seed.newEvent(lateDoc); // 감지 시각은 지금 — 대량 기록보다 뒤에 읽힌다
    seed.flush();
  }, LONG);

  afterAll(() => {
    dropFailure();
    seed.cleanup();
  }, LONG);

  it('한 회사가 계속 실패해도 상한 너머의 변경 기록까지 읽는다 — 뒤에 감지된 다른 회사의 문서가 묻히지 않는다', async () => {
    // wide 의 항목 쓰기만 실패하게 한다 — 오래된 변경 기록 21,000건이 모두 이 회사에 닿아 있다
    sql(`
      CREATE OR REPLACE FUNCTION t242_bulk_fail() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        IF NEW.tenant_id = '${tid(wide)}' THEN RAISE EXCEPTION 't242 대량 시험용 실패'; END IF;
        RETURN NEW;
      END $f$;
      DROP TRIGGER IF EXISTS t242_bulk_fail ON regulatory_review_items;
      CREATE TRIGGER t242_bulk_fail BEFORE INSERT ON regulatory_review_items FOR EACH ROW EXECUTE FUNCTION t242_bulk_fail();
    `);
    try {
      expect(await match()).toEqual({ events: BULK + 1, tenants: 1, items: 1, notified: 1, failed: 1 });
      expect([reviewItemCount(tid(late)), trendNoticeCount(tid(late))]).toEqual([1, 1]);
      expect(latestTrendNotice(tid(late))!.body).toContain(`· [법률안] ${lateTitle}`);
      expect([reviewItemCount(tid(wide)), trendNoticeCount(tid(wide))]).toEqual([0, 0]);
      expect(seed.unmatched(), '실패한 회사에 닿는 기록만 남는다').toBe(BULK);

      // 실패가 이어지는 동안 다시 돌려도 같다 — 남은 기록은 그대로이고, 이미 받은 회사에는 다시 가지 않는다
      expect(await match()).toEqual({ events: BULK, tenants: 0, items: 0, notified: 0, failed: 1 });
      expect([reviewItemCount(tid(late)), trendNoticeCount(tid(late))]).toEqual([1, 1]);
      expect(seed.unmatched()).toBe(BULK);
    } finally {
      dropFailure();
    }
  }, LONG);

  it('상한을 넘는 변경 기록도 한 번의 호출로 끝까지 맞추고, 회사에는 알림이 한 건만 간다', async () => {
    expect(await match()).toEqual({ events: BULK, tenants: 1, items: BULK, notified: 1, failed: 0 });
    expect(reviewItemCount(tid(wide))).toBe(BULK);
    expect(trendNoticeCount(tid(wide)), '한 수집분에 알림 한 건').toBe(1);
    const notice = latestTrendNotice(tid(wide))!;
    expect(notice.title).toBe(`[입법 동향] 새 검토 항목 ${BULK}건`);
    const lines = notice.body.split('\n');
    expect(lines[0]).toBe(`새 검토 항목 ${BULK}건(법률안 ${BULK}건)`);
    expect(lines.slice(1, 4).every((l) => l.startsWith(`· [법률안] ${WIDE} 대량 법률안 `))).toBe(true);
    expect(lines[4]).toBe(`외 ${BULK - 3}건`);
    expect(seed.unmatched()).toBe(0);
  }, LONG);

  it('다시 돌려도 항목·알림이 늘지 않는다 — 2만 건을 넘는 기록을 다시 볼 때도', async () => {
    seed.resetMatched();
    expect(await match()).toEqual({ events: BULK + 1, tenants: 0, items: 0, notified: 0, failed: 0 });
    expect([reviewItemCount(tid(wide)), trendNoticeCount(tid(wide))]).toEqual([BULK, 1]);
    expect([reviewItemCount(tid(late)), trendNoticeCount(tid(late))]).toEqual([1, 1]);
    expect(seed.unmatched()).toBe(0);
  }, LONG);

  it('같은 문서의 단계 변경이 두 차례에 나뉘어 읽혀도 한 번만 세고, 알림은 한 건으로 묶인다', async () => {
    const CHANGED = 500;
    // 항목은 세 시간 전에 만들어져 있었다. 그 뒤 같은 문서 500건의 단계가 두 번 바뀌었다(90분 전, 30분 전) —
    // 그 사이(한 시간 전)에 감지된 기록 21,000건이 끼어 있어 두 단계 변경은 서로 다른 차례에 읽힌다
    sql(`UPDATE regulatory_review_items SET created_at = now() - interval '3 hours' WHERE tenant_id = '${tid(wide)}';`);
    seed.bulkStageChange(CHANGED, 'proposed', 'committee', 90);
    seed.bulkStageChange(CHANGED, 'committee', 'plenary_passed', 30);
    seed.resetMatched();
    const latest = sql(`SELECT max(detected_at) FROM regulatory_change_events WHERE kind = 'stage' AND document_id IN (SELECT id FROM regulatory_documents WHERE external_id LIKE '${seed.prefix}bulk-%');`);

    expect(await match()).toEqual({ events: BULK + 1 + CHANGED * 2, tenants: 1, items: 0, notified: 1, failed: 0 });

    expect(trendNoticeCount(tid(wide)), '차례마다 한 건씩이 아니라 호출에 한 건').toBe(2);
    const notice = latestTrendNotice(tid(wide))!;
    expect(notice.title, '같은 문서를 차례마다 세면 1000건이 된다').toBe(`[입법 동향] 단계가 바뀐 검토 항목 ${CHANGED}건`);
    const lines = notice.body.split('\n');
    expect(lines[0]).toBe(`단계가 바뀐 검토 항목 ${CHANGED}건`);
    expect(lines.slice(1, 4).every((l) => /^· \[국회 통과\(공포 전\)\] .+ — 본회의 의결$/.test(l)), lines.slice(1, 4).join(' / ')).toBe(true);
    expect(lines[4]).toBe(`외 ${CHANGED - 3}건`);
    expect(marked(), '표시는 문서마다 가장 늦은 변경의 감지 시각 하나다').toBe(`${CHANGED}|1`);
    expect(sql(`SELECT max(stage_changed_at) FROM regulatory_review_items WHERE tenant_id = '${tid(wide)}';`)).toBe(latest);
    expect(trendNoticeCount(tid(late))).toBe(1);
    expect(seed.unmatched()).toBe(0);
  }, LONG);

  it('단계 변경이 한꺼번에 1,000건 넘게 생겨도 담아 둔 항목마다 표시하고 알림은 한 건이다', async () => {
    const CHANGED = 2_500;
    seed.bulkStageChange(CHANGED, 'plenary_passed', 'transferred');
    expect(await match()).toEqual({ events: CHANGED, tenants: 1, items: 0, notified: 1, failed: 0 });
    expect(marked()).toBe(`${CHANGED}|1`);
    expect(trendNoticeCount(tid(wide))).toBe(3);
    expect(latestTrendNotice(tid(wide))!.title).toBe(`[입법 동향] 단계가 바뀐 검토 항목 ${CHANGED}건`);

    seed.resetMatched(); // 같은 기록을 다시 봐도 그대로다
    expect(await match()).toMatchObject({ tenants: 0, items: 0, notified: 0, failed: 0 });
    expect([reviewItemCount(tid(wide)), trendNoticeCount(tid(wide))]).toEqual([BULK, 3]);
    expect(seed.unmatched()).toBe(0);
  }, LONG);
});
