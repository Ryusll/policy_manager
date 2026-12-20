import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, createTenant, waitForApi } from './helpers';
import { requireRedis } from './lawgokr-seed';
import { FakeTrends, day, rows, sql } from './regulatory-seed';

/**
 * 입법 동향 수집의 방어선 (T-241, SRS LAW-31·32) — 믿을 수 없는 목록과 요청.
 *
 * 막고 싶은 사고:
 * 1. 원천이 날짜 형식이나 칸 이름을 바꾼 날, 법률안이 모두 접수 단계로 읽혀 문서마다 거짓 단계 변경 기록이 생긴다
 *    (실행은 성공으로 끝나고, 회사마다 틀린 알림이 나간다)
 * 2. 칸 이름이 바뀌어 법률안을 하나도 읽지 못했는데 '바뀐 것 없음'으로 끝난다
 * 3. 원천에서 다시 확인한 문서의 '마지막으로 본 때'가 처음 본 때에 머문다
 * 4. 배열이나 JSON 이 아닌 본문이 "원천을 주지 않았다"로 읽혀, 한 원천만 청하려던 요청이 모든 원천을 수집한다
 *
 * 시험은 차례로 이어진다(앞 시험이 저장한 문서를 뒤 시험이 다시 받는다). 두 원천 모두 가짜(regulatory-seed)로 돈다.
 */
type Run = { id: string; source: string; status: string; newCount: number; changedCount: number; eventCount: number; error: string | null };

describe('T-241 입법 동향 수집 — 믿을 수 없는 목록과 요청', () => {
  let platform: Awaited<ReturnType<typeof createTenant>>;
  const fake = new FakeTrends();
  const runIds: string[] = [];

  /** 만든 실행 기록은 끝에 지운다 — 막혀야 할 요청이 수집을 돌려 버렸을 때도 */
  const keep = <T extends { body: any }>(res: T): T => {
    for (const r of (res.body?.runs ?? []) as Run[]) runIds.push(r.id);
    return res;
  };
  const post = async (init: Record<string, unknown>) => keep(await api('/platform-admin/regulatory/run', { method: 'POST', token: platform.token, ...init }));
  const runBills = async () => (await post({ json: { source: 'assembly_bill' } })).body.runs[0] as Run;
  const docs = () => rows(`SELECT external_id, stage, stage_date, proposed_date, fingerprint, last_changed_at FROM regulatory_documents WHERE ${fake.billWhere} ORDER BY external_id`);
  const events = () =>
    rows(`SELECT e.kind, e.from_stage, e.to_stage FROM regulatory_change_events e JOIN regulatory_documents d ON d.id = e.document_id
          WHERE ${fake.billWhere.replace(/\b(source|external_id)\b/g, 'd.$1')}`);
  const detail = (id: string) => rows(`SELECT detail FROM regulatory_ingestion_runs WHERE id = '${id}'`)[0].detail;
  const runCount = () => Number(sql('SELECT count(*) FROM regulatory_ingestion_runs;'));
  const compact = (date: string) => date.replace(/-/g, '');
  // 50일 전에 제안돼 소관위에 회부된 법률안 6건 — 새 문서 변경 기록은 생기지 않는다
  const committee = (over: Record<string, string> = {}) => [1, 2, 3, 4, 5, 6].map((n) => fake.bill(n, { PPSL_DT: day(-50), JRCMIT_CMMT_DT: day(-40), ...over }));
  // 1번만 회부일이 지워진 목록(원천의 정정)
  const corrected = () => committee().map((row, i) => (i === 0 ? { ...row, JRCMIT_CMMT_DT: '' } : row));

  beforeAll(async () => {
    await waitForApi();
    requireRedis();
    platform = await createTenant('regguard-pf');
    sql(`UPDATE users SET platform_role='global_admin' WHERE id='${platform.user.id}';`);
  }, 90_000);

  afterAll(() => fake.cleanup(runIds));

  describe('형식이 바뀐 목록은 쓰지 않는다', () => {
    it('날짜 형식이 바뀐 목록 — 실패로 닫고, 저장된 단계·날짜와 변경 기록은 그대로', async () => {
      fake.seedBills(committee());
      expect(await runBills()).toMatchObject({ status: 'succeeded', newCount: 6, eventCount: 0 });
      const before = docs();
      expect(before.map((d) => [d.stage, d.stage_date, d.proposed_date])).toEqual(Array(6).fill(['committee', day(-40), day(-50)]));

      // 같은 목록인데 날짜만 20261201 꼴로 왔다 — 그대로 읽으면 6건 모두 날짜 없는 접수 단계가 된다
      fake.seedBills(committee({ PPSL_DT: compact(day(-50)), JRCMIT_CMMT_DT: compact(day(-40)) }));
      const failed = await runBills();
      expect(failed).toMatchObject({ status: 'failed', newCount: 0, changedCount: 0, eventCount: 0 });
      expect(failed.error).toBe('열린국회정보 응답의 날짜를 읽지 못했습니다(읽지 못한 날짜 칸 12개 / 받은 6행). 응답 형식이 바뀌었는지 확인하세요.');
      expect(docs()).toEqual(before);
      expect(events()).toEqual([]);
      expect(detail(failed.id)).toMatchObject({ total: 6, unreadableDates: 12 });
    });

    it('날짜 칸이 비어 온 목록(칸 이름이 바뀌었다) — 저장된 단계보다 뒤로 가는 문서가 너무 많으면 쓰지 않는다', async () => {
      const before = docs();
      // 소관위 회부일 칸이 다른 이름으로 왔다 — 읽지 못한 값은 없는데 6건이 모두 접수로 읽힌다
      fake.seedBills(committee().map(({ JRCMIT_CMMT_DT, ...rest }) => ({ ...rest, JRCMIT_REFER_DT: JRCMIT_CMMT_DT })));
      const failed = await runBills();
      expect(failed).toMatchObject({ status: 'failed', newCount: 0, changedCount: 0, eventCount: 0 });
      expect(failed.error).toBe('열린국회정보 응답대로면 저장된 문서 6건의 단계가 되돌아갑니다(다시 본 6건 가운데). 저장하지 않았습니다 — 응답 형식이 바뀌었는지 확인하세요.');
      expect(docs()).toEqual(before);
      expect(events()).toEqual([]);
      expect(detail(failed.id)).toMatchObject({ unreadableDates: 0, undated: 0, regressed: 6 });
    });

    it('한 건만 뒤로 간 것은 원천의 정정으로 보고 그대로 반영한다', async () => {
      fake.seedBills(corrected());
      const ok = await runBills();
      expect(ok).toMatchObject({ status: 'succeeded', newCount: 0, changedCount: 1, eventCount: 1, error: null });
      expect(events()).toEqual([{ kind: 'stage', from_stage: 'committee', to_stage: 'proposed' }]);
      expect(detail(ok.id)).toMatchObject({ unreadableDates: 0, undated: 0, regressed: 1 });
    });

    it('칸 이름이 바뀌어 법률안을 하나도 읽지 못하면 실패 — "바뀐 것 없음"으로 끝내지 않는다', async () => {
      const before = docs();
      fake.seedBills(corrected().map(({ BILL_NM, ...rest }) => ({ ...rest, BILL_NAME: BILL_NM })));
      const failed = await runBills();
      expect(failed).toMatchObject({ status: 'failed', newCount: 0, changedCount: 0, eventCount: 0 });
      expect(failed.error).toBe('열린국회정보 응답에서 법률안을 읽지 못했습니다. 응답 형식이 바뀌었는지 확인하세요.');
      expect(detail(failed.id)).toMatchObject({ total: 6, skipped: 6 });
      expect(docs()).toEqual(before);
    });
  });

  describe('마지막으로 본 때', () => {
    it('값이 같은 문서도 다시 수집하면 last_seen_at 이 는다 — 바뀐 때와 지문은 그대로', async () => {
      const seen = () => rows(`SELECT external_id, last_seen_at, last_changed_at, fingerprint FROM regulatory_documents WHERE ${fake.billWhere} ORDER BY external_id`);
      const before = seen();
      expect(before).toHaveLength(6);
      fake.seedBills(corrected()); // 저장된 것과 같은 목록
      expect(await runBills()).toMatchObject({ status: 'succeeded', newCount: 0, changedCount: 0, eventCount: 0 });
      const after = seen();
      expect(after.map((d) => [d.external_id, d.fingerprint, d.last_changed_at])).toEqual(before.map((d) => [d.external_id, d.fingerprint, d.last_changed_at]));
      for (let i = 0; i < before.length; i += 1) {
        expect(Date.parse(after[i].last_seen_at), after[i].external_id).toBeGreaterThan(Date.parse(before[i].last_seen_at));
      }
    });
  });

  describe('요청 본문', () => {
    it('본문이 JSON 객체가 아니면 400 — 배열이나 글 본문으로 수집을 시작하지 않는다', async () => {
      // 막히지 않으면 수집이 돈다 — 그때도 실제 원천을 부르지 않게 두 원천을 심어 둔다
      fake.seedBills(corrected());
      fake.seedLaws([fake.law(1, { promulgated: day(-4), effective: day(15) })]);
      const before = runCount();
      const one = JSON.stringify({ source: 'moleg_law' });
      const refused: [string, { status: number; body: any }][] = [
        ['[]', await post({ json: [] })],
        ['[{source}]', await post({ json: [{ source: 'moleg_law' }] })],
        ['text/plain', await post({ headers: { 'Content-Type': 'text/plain' }, body: one })],
        ['text/plain []', await post({ headers: { 'Content-Type': 'text/plain' }, body: '[]' })],
      ];
      for (const [name, res] of refused) expect(res.status, `${name} ${JSON.stringify(res.body)}`).toBe(400);
      expect(runCount()).toBe(before);
    });

    it('본문이 없거나 빈 객체면 모든 원천을 청한 것이고, 폼으로 보낸 원천도 읽는다', async () => {
      fake.seedBills(corrected());
      fake.seedLaws([fake.law(1, { promulgated: day(-4), effective: day(15) })]);
      const sources = (res: { status: number; body: any }) => [res.status, (res.body?.runs ?? []).map((r: Run) => r.source)];
      expect(sources(await post({}))).toEqual([200, ['assembly_bill', 'moleg_law']]);
      expect(sources(await post({ json: {} }))).toEqual([200, ['assembly_bill', 'moleg_law']]);
      expect(sources(await post({ headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'source=moleg_law' }))).toEqual([200, ['moleg_law']]);
    });
  });
});
