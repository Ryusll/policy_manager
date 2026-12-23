import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, createTenant, waitForApi } from './helpers';
import { requireRedis } from './lawgokr-seed';
import { FakeTrends, apiHasEnv, day, rows, sql } from './regulatory-seed';

/**
 * 입법 동향 수집 (T-241, SRS LAW-31·32, ADR-0030) — 국회 법률안과 법제처 공포 법령.
 *
 * 막고 싶은 사고:
 * 1. 처음 수집의 지난 문서 2만여 건으로 알림이 쏟아진다 — 변경 기록은 30일 안에 제안·공포된 문서만
 * 2. 같은 응답을 다시 받았는데 문서·변경 기록이 또 생긴다
 * 3. 인증키 없이 받은 견본 5건이나 받다 만 목록을 수집으로 저장한다('소식 없음'과 '못 받음'이 섞인다)
 * 4. 원천 하나가 실패하면 다른 원천도 받지 않는다
 * 5. 원천이 준 링크(법제처 상세 링크에는 인증값이 들어 있다)가 저장 값·응답에 실린다
 * 6. 대통령이 재의를 요구해 다시 표결에서 부결된 법률안이 '정부 이송'(국회 통과)으로 남는다
 *
 * 두 원천 모두 가짜(regulatory-seed — 캐시에 응답을 심는다)로 돈다. 겹친 실행·CLI 는 `regulatory-ingest-run.int.test.ts`.
 */
type Run = { id: string; source: string; trigger: string; status: string; fetchedCount: number; newCount: number; changedCount: number; eventCount: number; error: string | null; finishedAt: string | null };

describe('T-241 입법 동향 수집', () => {
  let platform: Awaited<ReturnType<typeof createTenant>>;
  let tenantAdmin: Awaited<ReturnType<typeof createTenant>>;
  const fake = new FakeTrends();
  const runIds: string[] = [];

  /** 지금 수집 — 만든 실행 기록은 끝에 지운다 */
  async function run(json: Record<string, unknown> = {}) {
    const res = await api('/platform-admin/regulatory/run', { method: 'POST', token: platform.token, json });
    for (const r of (res.body?.runs ?? []) as Run[]) runIds.push(r.id);
    return res;
  }
  const counts = (r: Run) => [r.source, r.status, r.fetchedCount, r.newCount, r.changedCount, r.eventCount];
  const docs = (where: string) =>
    rows(`SELECT external_id, doc_type, title, law_name, law_name_key, external_law_id, revision_type, stage, stage_date, result, bill_no, proposer_kind, committee,
            ministry, law_type, promulgation_no, proposed_date, plenary_date, promulgated_date, effective_date, payload, last_changed_at, fingerprint
          FROM regulatory_documents WHERE ${where} ORDER BY external_id`);
  const events = (where: string) =>
    rows(`SELECT d.external_id, e.kind, e.from_stage, e.to_stage, e.changes, e.run_id FROM regulatory_change_events e
          JOIN regulatory_documents d ON d.id = e.document_id WHERE ${where.replace(/\b(source|external_id)\b/g, 'd.$1')} ORDER BY e.detected_at, d.external_id`);

  // 법률안 6건 — 1 최근 접수, 2 오래전 접수(소관위 심사), 3 최근 접수·본회의 부결, 4 오래전 접수·공포, 5 꼭 30일 전, 6 31일 전
  const bills = (over1: Record<string, string> = {}) => [
    fake.bill(1, over1),
    fake.bill(2, { PPSL_DT: day(-400), JRCMIT_CMMT_DT: day(-390) }),
    fake.bill(3, { PPSL_DT: day(-20), JRCMIT_PROC_DT: day(-9), JRCMIT_PROC_RSLT: '원안가결', RGS_RSLN_DT: day(-5), RGS_CONF_RSLT: '부결' }),
    fake.bill(4, { PPSL_DT: day(-100), RGS_RSLN_DT: day(-40), RGS_CONF_RSLT: '원안가결', GVRN_TRSF_DT: day(-38), PROM_DT: day(-35), PROM_NO: '21999' }),
    fake.bill(5, { PPSL_DT: day(-30) }),
    fake.bill(6, { PPSL_DT: day(-31) }),
  ];
  // 법령 — 1 닷새 전 공포(단계 시행: 20일 뒤·50일 뒤), 2 200일 전 공포·30일 뒤 시행(시행 예정 목록에만 있다)
  const laws = () => ({
    promulgated: [fake.law(1, { promulgated: day(-5), effective: day(50), status: '시행예정' }), fake.law(1, { promulgated: day(-5), effective: day(20), status: '시행예정' })],
    upcoming: [fake.law(1, { promulgated: day(-5), effective: day(20), status: '시행예정' }), fake.law(2, { promulgated: day(-200), effective: day(30), status: '시행예정', name: `통합시험령${fake.mst(2)}` })],
  });
  const seedLaws = () => fake.seedLaws(laws().promulgated, laws().upcoming);

  beforeAll(async () => {
    await waitForApi();
    requireRedis();
    platform = await createTenant('reging-pf');
    tenantAdmin = await createTenant('reging-ta');
    sql(`UPDATE users SET platform_role='global_admin' WHERE id='${platform.user.id}';`);
  }, 90_000);

  afterAll(() => fake.cleanup(runIds));

  describe('권한과 입력 — 수집 자료는 모든 회사가 함께 쓰므로 통합 관리자만', () => {
    it('토큰이 없으면 401, 회사 관리자는 403', async () => {
      for (const [method, path] of [['POST', '/run'], ['GET', '/status'], ['GET', '/runs']] as const) {
        const init = method === 'POST' ? { method, json: {} } : { method };
        expect((await api(`/platform-admin/regulatory${path}`, init)).status, path).toBe(401);
        expect((await api(`/platform-admin/regulatory${path}`, { ...init, token: tenantAdmin.token })).status, path).toBe(403);
      }
    });

    it('모르는 원천·모르는 칸·범위 밖 limit(빈 값·소수·모르는 쿼리 칸 포함)은 400 — 수집을 시작하지 않는다', async () => {
      const before = Number(sql('SELECT count(*) FROM regulatory_ingestion_runs;'));
      for (const json of [{ source: 'naver' }, { source: '' }, { source: ['moleg_law'] }, { sources: ['moleg_law'] }]) {
        expect((await run(json)).status, JSON.stringify(json)).toBe(400);
      }
      for (const limit of ['0', '101', 'abc', '', '2.5', '5&foo=1']) {
        expect((await api(`/platform-admin/regulatory/runs?limit=${limit}`, { token: platform.token })).status, limit).toBe(400);
      }
      expect(Number(sql('SELECT count(*) FROM regulatory_ingestion_runs;'))).toBe(before);
    });
  });

  describe('수집과 비교', () => {
    it('두 원천을 받아 문서로 저장한다 — 실행 기록은 원천마다 한 행, 변경 기록은 30일 안에 제안·공포된 문서만', async () => {
      fake.seedBills(bills());
      seedLaws();
      const res = await run();
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((res.body.runs as Run[]).map(counts)).toEqual([
        ['assembly_bill', 'succeeded', 6, 6, 0, 3], // 1·3·5 만 변경 기록(new)
        ['moleg_law', 'succeeded', 4, 2, 0, 1], // 받은 행 4(공포 2 + 시행 예정 2), 문서 2, 변경 기록은 닷새 전 공포분만
      ]);
      expect(res.body.runs.every((r: Run) => r.trigger === 'manual' && r.error === null && r.finishedAt)).toBe(true);
      expect(res.body.match).toMatchObject({ events: expect.any(Number), failed: expect.any(Number) });

      const b = docs(fake.billWhere);
      expect(b.map((d) => [d.external_id.slice(fake.billPrefix.length), d.stage, d.stage_date, d.result])).toEqual([
        ['1', 'proposed', day(-3), null],
        ['2', 'committee', day(-390), null],
        ['3', 'discarded', day(-5), '부결'], // 본회의 의결일이 있어도 부결이면 폐기 — 국회 통과로 보이지 않는다
        ['4', 'promulgated', day(-35), '원안가결'],
        ['5', 'proposed', day(-30), null],
        ['6', 'proposed', day(-31), null],
      ]);
      expect(b[0]).toMatchObject({ doc_type: 'bill', law_name: expect.stringMatching(/^통합시험법\d+$/), revision_type: '일부개정', bill_no: '2290001', proposer_kind: '의원', committee: '정무위원회', proposed_date: day(-3), plenary_date: null });
      expect(b[0].law_name_key).toBe(b[0].law_name);
      expect(b[2]).toMatchObject({ plenary_date: day(-5), promulgated_date: null });
      expect(b[3]).toMatchObject({ plenary_date: day(-40), promulgated_date: day(-35), promulgation_no: '21999' });

      const l = docs(fake.lawWhere);
      expect(l).toHaveLength(2);
      // 단계 시행일마다 온 행을 문서 하나로 — 시행일은 가장 이른 날
      expect(l[0]).toMatchObject({ external_id: fake.mst(1), doc_type: 'law', stage: 'promulgated', stage_date: day(-5), promulgated_date: day(-5), effective_date: day(20), law_type: '법률', ministry: '법무부', revision_type: '일부개정', promulgation_no: '21001' });
      expect(l[0].law_name).toBe(l[0].title);
      expect(l[0].external_law_id).toMatch(/^9\d+$/);
      expect(l[0].payload.effectiveDates).toEqual([day(20), day(50)]);
      expect(l[1]).toMatchObject({ external_id: fake.mst(2), promulgated_date: day(-200), effective_date: day(30) });

      const e = events(`(${fake.billWhere}) OR (${fake.lawWhere})`);
      expect(e.map((x) => [x.external_id.replace(fake.billPrefix, 'B'), x.kind, x.from_stage, x.to_stage]).sort()).toEqual(
        [['B1', 'new', null, 'proposed'], ['B3', 'new', null, 'discarded'], ['B5', 'new', null, 'proposed'], [fake.mst(1), 'new', null, 'promulgated']].sort(),
      );
      const byId = Object.fromEntries((res.body.runs as Run[]).map((r) => [r.source, r.id]));
      expect(e.every((x) => x.run_id === (x.external_id.startsWith('PRC_') ? byId.assembly_bill : byId.moleg_law))).toBe(true);
    });

    it('같은 응답을 다시 받으면 문서도 변경 기록도 늘지 않는다', async () => {
      const before = { docs: docs(`(${fake.billWhere}) OR (${fake.lawWhere})`), events: events(`(${fake.billWhere}) OR (${fake.lawWhere})`).length };
      seedLaws();
      const res = await run();
      expect((res.body.runs as Run[]).map(counts)).toEqual([
        ['assembly_bill', 'succeeded', 6, 0, 0, 0],
        ['moleg_law', 'succeeded', 4, 0, 0, 0],
      ]);
      expect(docs(`(${fake.billWhere}) OR (${fake.lawWhere})`)).toEqual(before.docs);
      expect(events(`(${fake.billWhere}) OR (${fake.lawWhere})`)).toHaveLength(before.events);
    });

    it('단계가 바뀐 문서만 고치고 변경 기록(stage)을 남긴다 — 앞 단계와 뒤 단계, 바뀐 칸의 앞뒤 값', async () => {
      const before = docs(fake.billWhere);
      fake.seedBills(bills({ JRCMIT_CMMT_DT: day(-1) }));
      const res = await run({ source: 'assembly_bill' });
      expect((res.body.runs as Run[]).map(counts)).toEqual([['assembly_bill', 'succeeded', 6, 0, 1, 1]]);

      const after = docs(fake.billWhere);
      expect(after[0]).toMatchObject({ stage: 'committee', stage_date: day(-1), payload: { JRCMIT_CMMT_DT: day(-1) } });
      expect(after[0].last_changed_at).not.toBeNull();
      expect(after.slice(1)).toEqual(before.slice(1)); // 다른 문서는 그대로(값도 지문도 바뀐 때도)

      const staged = events(fake.billWhere).filter((x) => x.kind === 'stage');
      expect(staged).toHaveLength(1);
      expect(staged[0]).toMatchObject({ external_id: fake.billId(1), from_stage: 'proposed', to_stage: 'committee', run_id: res.body.runs[0].id });
      expect(staged[0].changes).toEqual({ stage: ['proposed', 'committee'], stageDate: [day(-3), day(-1)] });
    });

    it('시행 예정 목록에서만 다시 본 법령은 저장한 시행일을 뒤 날짜로 덮지 않는다', async () => {
      // 30일 창을 벗어난 것처럼 공포 목록에서 빠지고, 시행 예정 목록에는 뒤 단계 시행일만 남았다
      fake.seedLaws([fake.law(3, { promulgated: day(-2), effective: day(40) })], [fake.law(1, { promulgated: day(-5), effective: day(50), status: '시행예정' })]);
      const res = await run({ source: 'moleg_law' });
      expect((res.body.runs as Run[]).map(counts)).toEqual([['moleg_law', 'succeeded', 2, 1, 0, 1]]);
      const l = docs(fake.lawWhere);
      expect(l.find((d) => d.external_id === fake.mst(1))).toMatchObject({ effective_date: day(20), last_changed_at: null });
    });

    it('재의요구 행은 문서로 만들지 않고 원안에 합친다 — 재의에서 부결되면 원안이 정부 이송에서 폐기로 바뀐다', async () => {
      // 8 은 본회의를 통과해 정부로 넘어간 법률안. 대통령이 재의를 요구하면 같은 의안번호로 GOV_ 행이 하나 더 온다
      const original = fake.bill(8, { PPSL_DT: day(-90), RGS_RSLN_DT: day(-40), RGS_CONF_RSLT: '원안가결', GVRN_TRSF_DT: day(-32) });
      const veto = (over: Record<string, string> = {}) => fake.bill(8, { BILL_ID: fake.vetoId(8), PPSR_KND: '정부', PPSR_NM: '대통령', JRCMIT_NM: '본회의', PPSL_DT: day(-25), ...over });
      const doc8 = () => docs(`external_id = '${fake.billId(8)}' OR (${fake.vetoWhere})`);
      fake.seedBills([...bills({ JRCMIT_CMMT_DT: day(-1) }), original, veto()]);
      const asked = await run({ source: 'assembly_bill' });
      // 받은 행은 8, 늘어난 문서는 원안 하나 — 90일 전에 제안돼 변경 기록(new)은 없다
      expect((asked.body.runs as Run[]).map(counts)).toEqual([['assembly_bill', 'succeeded', 8, 1, 0, 0]]);
      expect(doc8()).toMatchObject([{ external_id: fake.billId(8), stage: 'transferred', stage_date: day(-32), plenary_date: day(-40), payload: { RECONSIDER_DT: day(-25) } }]);

      fake.seedBills([...bills({ JRCMIT_CMMT_DT: day(-1) }), original, veto({ RGS_RSLN_DT: day(-1), RGS_CONF_RSLT: '부결' })]);
      const voted = await run({ source: 'assembly_bill' });
      expect((voted.body.runs as Run[]).map(counts)).toEqual([['assembly_bill', 'succeeded', 8, 0, 1, 1]]);
      expect(doc8()).toMatchObject([{ external_id: fake.billId(8), stage: 'discarded', stage_date: day(-1), result: '부결', plenary_date: day(-1), proposer_kind: '의원', payload: { RGS_RSLN_DT: day(-40), RGS_CONF_RSLT: '원안가결', RECONSIDER_RSLT: '부결' } }]);
      const staged = events(`external_id = '${fake.billId(8)}'`);
      expect(staged.map((x) => [x.kind, x.from_stage, x.to_stage, x.run_id])).toEqual([['stage', 'transferred', 'discarded', voted.body.runs[0].id]]);
      expect(rows(`SELECT detail FROM regulatory_ingestion_runs WHERE id = '${voted.body.runs[0].id}'`)[0].detail).toMatchObject({ total: 8, returned: 1, skipped: 0 });
    });
  });

  describe('받지 못한 원천', () => {
    // 키가 있는 환경에서는 실제 열린국회정보를 부르게 된다 — 통과가 아니라 건너뜀으로 센다
    it.skipIf(fake.hasAssemblyKey)('인증키도 캐시도 없으면 국회 법률안은 설정 필요로 남기고, 법제처는 그대로 받는다', async () => {
      fake.dropBills();
      seedLaws();
      const res = await run();
      expect(res.status).toBe(200);
      expect((res.body.runs as Run[]).map((r) => [r.source, r.status, r.error])).toEqual([
        ['assembly_bill', 'not_configured', '인증키가 없어 수집하지 않았습니다.'],
        ['moleg_law', 'succeeded', null],
      ]);
      expect(res.body.runs[0].finishedAt).not.toBeNull();
    });

    it('견본 응답(5건)은 수집으로 받지 않는다 — 한 건도 저장하지 않는다. 인증키가 있는데 왔으면 실패다', async () => {
      const sample = [11, 12, 13, 14, 15].map((n) => fake.bill(n));
      fake.seedBills(sample, 23550);
      const res = await run({ source: 'assembly_bill' });
      expect(res.body.runs[0]).toMatchObject({ status: fake.hasAssemblyKey ? 'failed' : 'not_configured', fetchedCount: 0, newCount: 0, error: expect.stringContaining('견본 응답(5건)') });
      expect(docs(`source = 'assembly_bill' AND external_id IN (${sample.map((r) => `'${r.BILL_ID}'`).join(',')})`)).toEqual([]);
    });

    it('한 원천이 받다 말면 그 원천은 아무것도 쓰지 않고 실패로 남고, 다른 원천은 성공한다', async () => {
      const before = docs(fake.billWhere);
      // 전체 건수만큼 오지 않았다. 온 것에는 단계가 바뀐 법률안과 새 법률안이 있다 — 그래도 쓰지 않는다
      const reason = fake.seedBrokenBills([...bills({ JRCMIT_CMMT_DT: day(-1), JRCMIT_PROC_DT: day(0), JRCMIT_PROC_RSLT: '수정가결' }), fake.bill(21)]);
      seedLaws();
      const res = await run();
      expect(res.status).toBe(200);
      expect((res.body.runs as Run[]).map((r) => [r.source, r.status, r.error, r.newCount, r.changedCount, r.eventCount])).toEqual([
        ['assembly_bill', 'failed', reason, 0, 0, 0],
        ['moleg_law', 'succeeded', null, 0, 0, 0],
      ]);
      expect(docs(fake.billWhere)).toEqual(before);
    });

    // 키가 있으면 수집기가 실제 열린국회정보에서 다시 받는다 — 통과가 아니라 건너뜀으로 센다
    it.skipIf(fake.hasAssemblyKey)('같은 법률안이 겹쳐 온 목록도 쓰지 않는다 — 건수는 맞아도 겹친 만큼 다른 행이 빠진 목록이다', async () => {
      const before = docs(fake.billWhere);
      fake.seedBills([...bills({ JRCMIT_CMMT_DT: day(-1), JRCMIT_PROC_DT: day(0), JRCMIT_PROC_RSLT: '수정가결' }), fake.bill(22), fake.bill(22)]);
      const res = await run({ source: 'assembly_bill' });
      expect(res.body.runs[0]).toMatchObject({ status: 'failed', newCount: 0, changedCount: 0, eventCount: 0, error: expect.stringContaining('같은 법률안이 겹쳐 왔습니다(1건)') });
      expect(docs(fake.billWhere)).toEqual(before);
    });
  });

  describe('저장 값과 응답', () => {
    it('원천이 준 링크와 인증값은 저장 값에도 응답에도 없다', async () => {
      // 캐시에 든 행에 링크 칸이 섞여 있어도(매핑이 잘못 바뀐 경우) 문서로는 옮기지 않는다
      const leaky = { ...fake.law(4, { promulgated: day(-1), effective: day(10) }), detailLink: '/DRF/lawService.do?OC=leaked-oc&target=eflaw&MST=1', 법령상세링크: '/DRF/lawService.do?OC=leaked-oc' };
      fake.seedLaws([leaky]);
      fake.seedBills(bills({ JRCMIT_CMMT_DT: day(-1) }));
      const res = await run();
      expect((res.body.runs as Run[]).map((r) => r.status)).toEqual(['succeeded', 'succeeded']);
      const stored = sql(`SELECT coalesce(json_agg(d), '[]'::json) FROM regulatory_documents d WHERE (${fake.billWhere}) OR (${fake.lawWhere});`);
      const runsRes = await api('/platform-admin/regulatory/runs?limit=100', { token: platform.token });
      const statusRes = await api('/platform-admin/regulatory/status', { token: platform.token });
      const detail = sql(`SELECT coalesce(json_agg(r.detail), '[]'::json) FROM regulatory_ingestion_runs r WHERE r.id IN (${res.body.runs.map((r: Run) => `'${r.id}'`).join(',')});`);
      for (const text of [stored, detail, JSON.stringify(res.body), JSON.stringify(runsRes.body), JSON.stringify(statusRes.body)]) {
        for (const banned of ['leaked-oc', 'OC=', 'KEY=', '법령상세링크', 'lawService.do', 'LINK_URL', 'billDetail.do']) expect(text).not.toContain(banned);
      }
      expect(JSON.parse(stored).length).toBeGreaterThanOrEqual(10);
    });

    it('실행 이력은 최근 순으로, limit 만큼', async () => {
      const { status, body } = await api('/platform-admin/regulatory/runs?limit=3', { token: platform.token });
      expect(status).toBe(200);
      expect(body.runs).toHaveLength(3);
      const started = body.runs.map((r: { startedAt: string }) => r.startedAt);
      expect([...started].sort().reverse()).toEqual(started);
      expect(Object.keys(body.runs[0]).sort()).toEqual(['changedCount', 'error', 'eventCount', 'fetchedCount', 'finishedAt', 'id', 'newCount', 'source', 'startedAt', 'status', 'trigger']);
    });

    it('원천별 상태 — 설정 여부, 문서 수, 마지막 성공, 36시간 넘게 성공이 없으면 멈춤 경고', async () => {
      const read = async () => (await api('/platform-admin/regulatory/status', { token: platform.token })).body.sources as Record<string, any>[];
      const sources = await read();
      expect(sources.map((s) => s.code)).toEqual(['assembly_bill', 'moleg_law']);
      const [assembly, moleg] = sources;
      expect(assembly.configured).toBe(apiHasEnv('ASSEMBLY_OPEN_API_KEY'));
      expect(moleg.configured).toBe(apiHasEnv('LAW_GO_KR_OC'));
      expect(assembly.documents).toBe(Number(sql(`SELECT count(*) FROM regulatory_documents WHERE source = 'assembly_bill';`)));
      expect(moleg.documents).toBe(Number(sql(`SELECT count(*) FROM regulatory_documents WHERE source = 'moleg_law';`)));
      expect(moleg).toMatchObject({ name: '국가법령정보센터', stale: false, attribution: expect.stringContaining('법제처') });
      expect(Date.now() - Date.parse(moleg.lastSuccessAt)).toBeLessThan(120_000);

      // 성공한 적이 없는 원천은 경고하지 않는다(새 설치·인증키 발급 전) — 국회 쪽 성공 실행을 잠깐 다른 상태로 바꿔 본다
      sql(`UPDATE regulatory_ingestion_runs SET status = 'it241-hidden' WHERE source = 'assembly_bill' AND status = 'succeeded';`);
      try {
        expect((await read())[0]).toMatchObject({ code: 'assembly_bill', lastSuccessAt: null, stale: false });
      } finally {
        sql(`UPDATE regulatory_ingestion_runs SET status = 'succeeded' WHERE source = 'assembly_bill' AND status = 'it241-hidden';`);
      }

      // 법제처의 성공 실행을 모두 37시간 전으로 — 끝나면 되돌린다
      sql(`UPDATE regulatory_ingestion_runs SET finished_at = finished_at - interval '37 hours' WHERE source = 'moleg_law' AND status = 'succeeded';`);
      try {
        const aged = await read();
        expect(aged[1]).toMatchObject({ code: 'moleg_law', stale: true });
        expect(aged[0].stale).toBe(assembly.stale);
      } finally {
        sql(`UPDATE regulatory_ingestion_runs SET finished_at = finished_at + interval '37 hours' WHERE source = 'moleg_law' AND status = 'succeeded';`);
      }
    });
  });
});
