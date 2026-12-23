import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, createPolicyWithArticle, createTenant, login, waitForApi } from './helpers';
import { sleepTrigger, sql, waitForBlockedBy, waitForSleep } from './race';
import { RegulatorySeed, dayFromToday, reviewItemCount, trendNoticeCount } from './regulatory-match-seed';

/**
 * 입법 동향 회사별 맞추기와 알림 (T-242, SRS LAW-33·NOTIFY-4·LAW-32) — 문서·변경 기록을 수집이 저장하는 모양대로 심고
 * 통합 관리자의 '다시 맞추기'(POST /platform-admin/regulatory/match)를 불러 회사마다 생긴 검토 항목과 알림을 본다.
 *
 * 막고 싶은 사고:
 * 1. 법령을 연결·언급하지 않은 회사에 검토 항목이 생긴다(반려한 연결, 다른 회사 조문을 가리키는 잘못된 행 포함)
 * 2. 법제처 문서를 제명으로만 맞춰, 제명이 바뀐 법령을 놓치거나 제명만 같은 다른 법령을 잡는다
 * 3. 알림이 문서마다 가거나 열람자에게 간다, 법률안을 공포된 것처럼 적는다
 * 4. 다시 돌린 맞추기(실패 뒤 재실행, 겹친 실행)가 같은 새 항목·단계 변경을 또 세어 알림이 두 번 간다
 * 5. '해당 없음'으로 둔 항목을 맞추기가 되살린다, 폐기된 법률안으로 새 항목을 만든다
 * 6. 한 회사의 실패가 다른 회사의 맞추기를 막거나, 실패한 회사의 변경 기록이 '맞춤'으로 넘어가 버린다
 */

type Tenant = Awaited<ReturnType<typeof createTenant>>;
interface Item {
  id: string;
  state: string;
  suggestedAction: string;
  matchReasons: unknown[];
  memo: string | null;
  stageChangedAt: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: { id: string; name: string } | null;
  document: { id: string; title: string; docType: string; stage: string; certainty: string; plenaryDate: string | null };
}
interface Notice {
  kind: string;
  title: string;
  body: string;
  link: string | null;
}

const PW = 'Trend-pass-1234';
const CAUTION = '법률안은 아직 확정된 법령이 아닙니다. 국회를 통과해도 공포 전에는 확정이 아닙니다.';

describe('입법 동향 회사별 맞추기와 알림 (T-242)', () => {
  const seed = new RegulatorySeed();
  const T = seed.tag;
  const LAW_A = `동향시험 근로법 ${T}`;
  const LAW_B = `동향시험 안전법 ${T}`;
  const LAW_OLD = `동향시험 옛법 ${T}`;
  const KEYWORD = `동향키워드${T}`;
  const title = {
    billA: `${LAW_A} 일부개정법률안(홍길동의원 등 10인)`,
    billA2: `${LAW_A} 일부개정법률안(이영희의원 등 11인)`,
    billDrop: `${LAW_A} 일부개정법률안(폐기의원 등 10인)`,
    billB: `${LAW_B} 일부개정법률안(박철수의원 등 10인)`,
    billNew: `${KEYWORD} 산업 진흥법안(김철수의원 등 12인)`,
    lawA: `동향시험 근로법 새이름 ${T}`,
    lawTwin: LAW_A,
    lawOld: LAW_OLD,
    billFail: `${LAW_A} 일부개정법률안(최실패의원 등 10인)`,
  };

  let linked: Tenant; // 법령 A 에 추천 1·확정 1 연결
  let mention: Tenant; // 법령 A 와 옛 등록 법령(법령ID 없음)을 언급만
  let other: Tenant; // 법령 A 에 반려 연결만 + 관심 키워드. 그리고 다른 회사 조문을 가리키는 잘못된 행(법령 B)
  let bystander: Tenant; // 규칙이 하나도 없다
  let pf: Tenant; // 통합 관리자
  let editor = { id: '', token: '' };
  let viewer = { id: '', token: '' };
  let lawA: { id: string; articles: string[] };
  let lawB: { id: string; articles: string[] };
  let lawOld: { id: string; articles: string[] };
  const doc: Record<keyof typeof title, string> = {} as Record<keyof typeof title, string>;

  const match = () => api('/platform-admin/regulatory/match', { method: 'POST', token: pf.token });
  const items = async (t: Tenant, state = 'active'): Promise<Item[]> => {
    const res = await api(`/regulatory/items?state=${state}&limit=100`, { token: t.token });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.items as Item[];
  };
  const itemOf = async (t: Tenant, documentId: string, state = 'active') => (await items(t, state)).find((i) => i.document.id === documentId);
  const notices = async (token: string): Promise<Notice[]> =>
    ((await api('/notifications', { token })).body as Notice[]).filter((n) => n.kind === 'legislative_trend');
  const patch = async (t: Tenant, id: string, json: Record<string, unknown>) => {
    const res = await api(`/regulatory/items/${id}`, { method: 'PATCH', token: t.token, json });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Item;
  };
  const tid = (t: Tenant) => t.user.tenantId as string;
  const epochMs = (eventId: string) => Number(sql(`SELECT (extract(epoch FROM detected_at) * 1000)::bigint FROM regulatory_change_events WHERE id = '${eventId}';`));

  beforeAll(async () => {
    await waitForApi();
    linked = await createTenant('reg-linked');
    mention = await createTenant('reg-mention');
    other = await createTenant('reg-other');
    bystander = await createTenant('reg-none');
    pf = await createTenant('reg-pf');
    sql(`UPDATE users SET platform_role='global_admin' WHERE id='${pf.user.id}';`);
    const member = async (role: 'editor' | 'viewer') => {
      const email = `${role}-${linked.slug}@example.test`;
      const made = await api('/users', { method: 'POST', token: linked.token, json: { email, password: PW, name: role, role } });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const session = await login(email, PW, linked.slug);
      return { id: session.body.user.id as string, token: session.body.accessToken as string };
    };
    editor = await member('editor');
    viewer = await member('viewer');

    // 남아 있던 변경 기록을 먼저 비운다 — 아래의 건수는 이 시험이 심은 것만 센다
    expect((await match()).status).toBe(200);

    const article = async (t: Tenant, code: string) => (await createPolicyWithArticle(t.token, `${code}-${Date.now().toString(36)}`, '입법동향시험규정')).article.id as string;
    const a1 = await article(linked, 'RG1');
    const a2 = await article(mention, 'RG2');
    const a3 = await article(other, 'RG3');
    const keyword = await api('/regulatory/keywords', { method: 'POST', token: other.token, json: { keyword: KEYWORD } });
    expect(keyword.status, JSON.stringify(keyword.body)).toBe(201);
    expect(keyword.body.matched).toBe(0);

    lawA = seed.registerLaw(LAW_A, seed.lawIdNo(), 2);
    lawB = seed.registerLaw(LAW_B, seed.lawIdNo());
    lawOld = seed.registerLaw(LAW_OLD, null);
    seed.flush();
    const lawAIdNo = sql(`SELECT external_law_id FROM laws WHERE id = '${lawA.id}';`);

    seed.link(tid(linked), lawA.articles[0], a1, 'suggested');
    seed.link(tid(linked), lawA.articles[1], a1, 'confirmed');
    seed.mention(tid(mention), a2, lawA.id);
    seed.mention(tid(mention), a2, lawOld.id);
    seed.link(tid(other), lawA.articles[0], a3, 'rejected');
    // 잘못 들어간 행(T-41 형) — 연결·언급의 회사는 other 인데 조문은 linked 것. 어느 회사의 규칙에도 들면 안 된다
    seed.link(tid(other), lawB.articles[0], a1, 'confirmed');
    seed.mention(tid(other), a1, lawB.id);

    doc.billA = seed.bill({ title: title.billA, lawName: LAW_A, proposed: -2 });
    doc.billA2 = seed.bill({ title: title.billA2, lawName: LAW_A, stage: 'committee', proposed: -10, stageDay: -3 });
    doc.billDrop = seed.bill({ title: title.billDrop, lawName: LAW_A, stage: 'discarded', result: '임기만료폐기', proposed: -5 });
    doc.billB = seed.bill({ title: title.billB, lawName: LAW_B, proposed: -1 });
    doc.billNew = seed.bill({ title: title.billNew, lawName: `${KEYWORD} 산업 진흥법`, revisionType: '제정', stage: 'plenary_passed', proposed: -20, stageDay: -1, plenary: -1 });
    doc.lawA = seed.law({ title: title.lawA, externalLawId: lawAIdNo, promulgated: -1, effective: 10 }); // 제명이 바뀌었어도 법령ID 가 같다
    doc.lawTwin = seed.law({ title: title.lawTwin, promulgated: -1 }); // 제명은 같지만 법령ID 가 다르다
    doc.lawOld = seed.law({ title: title.lawOld, promulgated: -2, effective: null }); // 등록 행에 법령ID 가 없다 → 제명으로
    seed.newEvent(doc.billA);
    seed.newEvent(doc.billA2, 'committee');
    seed.newEvent(doc.billDrop, 'discarded');
    seed.newEvent(doc.billB);
    seed.newEvent(doc.billNew, 'plenary_passed');
    seed.newEvent(doc.lawA, 'promulgated');
    seed.newEvent(doc.lawTwin, 'promulgated');
    seed.newEvent(doc.lawOld, 'promulgated');
    seed.flush();
  }, 180_000);

  afterAll(() => {
    sql(`DROP TRIGGER IF EXISTS t242_fail ON regulatory_review_items; DROP FUNCTION IF EXISTS t242_fail();`);
    seed.cleanup();
  });

  it('통합 관리자만 맞추기를 돌린다 — 고객사 관리자·열람자는 403, 로그인 없으면 401', async () => {
    expect((await api('/platform-admin/regulatory/match', { method: 'POST', token: linked.token })).status).toBe(403);
    expect((await api('/platform-admin/regulatory/match', { method: 'POST', token: viewer.token })).status).toBe(403);
    expect((await api('/platform-admin/regulatory/match', { method: 'POST' })).status).toBe(401);
    expect(seed.unmatched(), '거절된 호출이 변경 기록을 건드리면 안 된다').toBe(8);
  });

  it('맞추기 한 번 — 닿는 회사에만 검토 항목이 생기고 결과에 건수가 실린다', async () => {
    const res = await match();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['events', 'failed', 'items', 'notified', 'tenants']);
    expect(res.body).toMatchObject({ events: 8, failed: 0 });
    expect(res.body.items).toBeGreaterThanOrEqual(8); // linked 3 + mention 4 + other 1
    expect(res.body.tenants).toBeGreaterThanOrEqual(3);
    expect(res.body.notified).toBeGreaterThanOrEqual(4); // linked 관리자·편집자, mention·other 관리자
    expect(seed.unmatched()).toBe(0);
    expect([linked, mention, other, bystander].map((t) => reviewItemCount(tid(t)))).toEqual([3, 4, 1, 0]);
  });

  it('① 법령을 연결(추천·확정)한 회사 — 그 법령의 법률안이 개정 검토로, 까닭에 연결 수', async () => {
    const mine = await items(linked);
    expect(mine.map((i) => i.document.id).sort()).toEqual([doc.billA, doc.billA2, doc.lawA].sort());
    const item = mine.find((i) => i.document.id === doc.billA)!;
    expect(item).toMatchObject({ state: 'open', suggestedAction: 'amend', memo: null, stageChangedAt: null, updatedBy: null });
    expect(item.matchReasons).toEqual([{ type: 'law', lawId: lawA.id, lawName: LAW_A, links: 2, mentions: 0 }]);
    expect(item.document).toMatchObject({ title: title.billA, docType: 'bill', stage: 'proposed', certainty: 'proposal' });
  });

  it('② 언급만 한 회사도 생긴다 — 까닭에 언급 조문 수. 법령ID 없는 옛 등록 법령은 제명으로 닿는다', async () => {
    const mine = await items(mention);
    expect(mine.map((i) => i.document.id).sort()).toEqual([doc.billA, doc.billA2, doc.lawA, doc.lawOld].sort());
    expect(mine.find((i) => i.document.id === doc.billA)!.matchReasons).toEqual([{ type: 'law', lawId: lawA.id, lawName: LAW_A, links: 0, mentions: 1 }]);
    expect(mine.find((i) => i.document.id === doc.lawOld)!.matchReasons).toEqual([{ type: 'law', lawId: lawOld.id, lawName: LAW_OLD, links: 0, mentions: 1 }]);
  });

  it('③ 반려한 연결만 있으면 생기지 않는다 — 다른 회사 조문을 가리키는 잘못된 연결·언급도 어느 회사의 규칙이 아니다', async () => {
    const theirs = (await items(other)).map((i) => i.document.id);
    expect(theirs).toEqual([doc.billNew]);
    expect(Number(sql(`SELECT count(*) FROM regulatory_review_items WHERE document_id = '${doc.billB}';`)), '법령 B 는 아무도 연결하지 않았다').toBe(0);
    expect(await items(bystander)).toEqual([]);
  });

  it('④ 키워드 회사에는 키워드 까닭 — 제정안이면 제정 검토', async () => {
    const item = (await itemOf(other, doc.billNew))!;
    expect(item.matchReasons).toEqual([{ type: 'keyword', keyword: KEYWORD }]);
    expect(item.suggestedAction).toBe('enact');
    expect(item.document).toMatchObject({ stage: 'plenary_passed', certainty: 'passed', plenaryDate: dayFromToday(-1) });
  });

  it('⑤ 법제처 문서는 법령ID 로 맞춘다 — 제명이 달라도 닿고, 제명만 같은 다른 법령은 닿지 않는다', async () => {
    const item = (await itemOf(linked, doc.lawA))!;
    expect(item.matchReasons).toEqual([{ type: 'law', lawId: lawA.id, lawName: LAW_A, links: 2, mentions: 0 }]);
    expect(item.suggestedAction).toBe('amend');
    expect(item.document).toMatchObject({ docType: 'law', stage: 'promulgated', certainty: 'enacted' });
    expect(Number(sql(`SELECT count(*) FROM regulatory_review_items WHERE document_id = '${doc.lawTwin}';`))).toBe(0);
  });

  it('⑥ 회사마다 알림 한 건 — 관리자·편집자에게만, 법률안과 공포를 갈라 적는다', async () => {
    const [admin, edit, view] = await Promise.all([notices(linked.token), notices(editor.token), notices(viewer.token)]);
    expect([admin.length, edit.length, view.length]).toEqual([1, 1, 0]);
    expect(admin[0]).toMatchObject({ title: '[입법 동향] 새 검토 항목 3건', link: '/trends' });
    expect(edit[0].body).toBe(admin[0].body);
    const lines = admin[0].body.split('\n');
    expect(lines[0]).toBe('새 검토 항목 3건(법률안 2건, 공포 법령 1건)');
    expect(lines[1]).toBe(`· [공포] ${title.lawA} (시행 ${dayFromToday(10)})`); // 확정된 것부터 적는다
    expect(lines.slice(2, 4).sort()).toEqual([`· [법률안] ${title.billA}`, `· [법률안] ${title.billA2}`].sort());
    expect(lines.slice(4)).toEqual([CAUTION, '입법 동향 화면에서 확인하고 검토 상태를 남겨 주세요.']);

    const theirs = await notices(mention.token);
    expect(theirs.length).toBe(1);
    expect(theirs[0].title).toBe('[입법 동향] 새 검토 항목 4건');
    expect(theirs[0].body).toContain('새 검토 항목 4건(법률안 2건, 공포 법령 2건)');
    expect(theirs[0].body).toContain('외 1건');

    const passed = await notices(other.token);
    expect(passed.length).toBe(1);
    expect(passed[0].body.split('\n').slice(0, 2)).toEqual(['새 검토 항목 1건(법률안 1건)', `· [국회 통과(공포 전)] ${title.billNew}`]);
    expect(passed[0].body).not.toContain('[공포]');
    expect(await notices(bystander.token)).toEqual([]);
  });

  it('⑦ 다시 돌려도 항목·알림이 늘지 않는다 — 남은 기록이 없을 때도, 같은 기록을 다시 볼 때도', async () => {
    const again = await match();
    expect(again.body).toEqual({ events: 0, tenants: 0, items: 0, notified: 0, failed: 0 });

    seed.resetMatched(); // 실패한 실행 뒤처럼 같은 변경 기록을 다시 본다
    const retried = await match();
    expect(retried.body).toEqual({ events: 8, tenants: 0, items: 0, notified: 0, failed: 0 });
    expect([linked, mention, other, bystander].map((t) => reviewItemCount(tid(t)))).toEqual([3, 4, 1, 0]);
    expect([linked, mention, other].map((t) => trendNoticeCount(tid(t)))).toEqual([2, 1, 1]);
    expect((await itemOf(linked, doc.billA))!.matchReasons).toEqual([{ type: 'law', lawId: lawA.id, lawName: LAW_A, links: 2, mentions: 0 }]);
  });

  it('⑨ 폐기된 법률안으로는 새 항목을 만들지 않는다', () => {
    expect(Number(sql(`SELECT count(*) FROM regulatory_review_items WHERE document_id = '${doc.billDrop}';`))).toBe(0);
  });

  it('한 회사가 실패해도 다른 회사는 진행한다 — 실패한 회사의 변경 기록은 남아 다음 실행이 보고, 이미 받은 회사에는 알림이 다시 가지 않는다', async () => {
    doc.billFail = seed.bill({ title: title.billFail, lawName: LAW_A, proposed: 0 });
    seed.newEvent(doc.billFail);
    seed.flush();
    // mention 회사의 항목 쓰기만 실패하게 한다
    sql(`
      CREATE OR REPLACE FUNCTION t242_fail() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        IF NEW.tenant_id = '${tid(mention)}' THEN RAISE EXCEPTION 't242 시험용 실패'; END IF;
        RETURN NEW;
      END $f$;
      DROP TRIGGER IF EXISTS t242_fail ON regulatory_review_items;
      CREATE TRIGGER t242_fail BEFORE INSERT ON regulatory_review_items FOR EACH ROW EXECUTE FUNCTION t242_fail();
    `);
    let failed: Awaited<ReturnType<typeof match>>;
    try {
      failed = await match();
    } finally {
      sql(`DROP TRIGGER IF EXISTS t242_fail ON regulatory_review_items; DROP FUNCTION IF EXISTS t242_fail();`);
    }
    expect(failed.status, JSON.stringify(failed.body)).toBe(200);
    expect(failed.body).toMatchObject({ events: 1, items: 1, failed: 1 });
    expect(await itemOf(linked, doc.billFail)).toBeTruthy();
    expect(await itemOf(mention, doc.billFail)).toBeUndefined();
    expect([trendNoticeCount(tid(linked)), trendNoticeCount(tid(mention))]).toEqual([4, 1]);
    expect(seed.unmatched(), '실패한 회사가 있는 변경 기록은 맞춤으로 넘기지 않는다').toBe(1);

    const retried = await match();
    expect(retried.body).toMatchObject({ events: 1, items: 1, failed: 0 });
    expect(await itemOf(mention, doc.billFail)).toBeTruthy();
    expect([trendNoticeCount(tid(linked)), trendNoticeCount(tid(mention))], '이미 받은 회사에 알림이 또 가면 안 된다').toEqual([4, 2]);
    expect(reviewItemCount(tid(linked))).toBe(4);
    expect(seed.unmatched()).toBe(0);
  });

  it('⑧ 단계 변경 — 확인 전 항목에 표시와 알림, 검토 완료 항목은 표시만, 해당 없음 항목은 그대로', async () => {
    const dismissed = (await itemOf(mention, doc.billA2))!;
    const done = (await itemOf(mention, doc.billA))!;
    await patch(mention, dismissed.id, { state: 'dismissed' });
    await patch(mention, done.id, { state: 'done' });
    const prev = (await itemOf(linked, doc.billA2))!;
    const before = [trendNoticeCount(tid(linked), linked.user.id), trendNoticeCount(tid(linked), editor.id), trendNoticeCount(tid(linked), viewer.id), trendNoticeCount(tid(mention))];

    const passedEvent = seed.stageChange(doc.billA2, 'committee', 'plenary_passed', { plenary: 0 });
    const committeeEvent = seed.stageChange(doc.billA, 'proposed', 'committee');
    seed.flush();
    const res = await match();
    expect(res.body).toMatchObject({ events: 2, items: 0, failed: 0 });

    const mine = await items(linked);
    const [a2, a] = [mine.find((i) => i.document.id === doc.billA2)!, mine.find((i) => i.document.id === doc.billA)!];
    expect(Date.parse(a2.stageChangedAt!), '표시한 때는 변경 기록이 감지된 때다').toBe(epochMs(passedEvent));
    expect(Date.parse(a.stageChangedAt!)).toBe(epochMs(committeeEvent));
    expect(a2.document).toMatchObject({ stage: 'plenary_passed', certainty: 'passed', plenaryDate: dayFromToday(0) });
    expect(a2.updatedAt, '맞추기는 사람이 고친 때를 올리지 않는다').toBe(prev.updatedAt);
    // 단계가 바뀐 항목이 목록 맨 앞
    expect(mine.slice(0, 2).map((i) => i.document.id).sort()).toEqual([doc.billA, doc.billA2].sort());
    expect(mine.slice(2).every((i) => i.stageChangedAt === null)).toBe(true);

    const after = [trendNoticeCount(tid(linked), linked.user.id), trendNoticeCount(tid(linked), editor.id), trendNoticeCount(tid(linked), viewer.id), trendNoticeCount(tid(mention))];
    expect(after).toEqual([before[0] + 1, before[1] + 1, 0, before[3]]);
    const latest = (await notices(linked.token))[0];
    expect(latest.title).toBe('[입법 동향] 단계가 바뀐 검토 항목 2건');
    expect(latest.body.split('\n')).toEqual([
      '단계가 바뀐 검토 항목 2건',
      `· [국회 통과(공포 전)] ${title.billA2} — 본회의 의결`,
      `· [법률안] ${title.billA} — 소관위 심사`,
      CAUTION,
      '입법 동향 화면에서 확인하고 검토 상태를 남겨 주세요.',
    ]);

    // 해당 없음은 건드리지 않고, 검토 완료는 표시만 한다(알림 없음)
    expect(await itemOf(mention, doc.billA2, 'dismissed')).toMatchObject({ state: 'dismissed', stageChangedAt: null });
    const doneNow = (await itemOf(mention, doc.billA, 'done'))!;
    expect(doneNow.state).toBe('done');
    expect(Date.parse(doneNow.stageChangedAt!)).toBe(epochMs(committeeEvent));
  });

  it('⑧ 단계 변경도 다시 돌리면 한 번만 — 같은 기록을 다시 봐도 표시·알림이 그대로다', async () => {
    const before = { notices: trendNoticeCount(tid(linked)), item: (await itemOf(linked, doc.billA2))! };
    seed.resetMatched();
    const res = await match();
    expect(res.body).toMatchObject({ items: 0, notified: 0, tenants: 0, failed: 0 });
    expect(trendNoticeCount(tid(linked))).toBe(before.notices);
    expect((await itemOf(linked, doc.billA2))!.stageChangedAt).toBe(before.item.stageChangedAt);
    expect(await itemOf(mention, doc.billA2, 'dismissed')).toMatchObject({ state: 'dismissed', stageChangedAt: null });
  });

  it('담당자가 고쳐 표시를 지운 뒤에는 같은 기록으로 다시 표시하지 않는다 — 그 뒤의 단계 변경은 다시 알린다', async () => {
    const item = (await itemOf(linked, doc.billA2))!;
    const patched = await patch(linked, item.id, { memo: '본회의 통과 확인' });
    expect(patched).toMatchObject({ state: 'open', memo: '본회의 통과 확인', stageChangedAt: null, updatedBy: { id: linked.user.id } });
    const count = trendNoticeCount(tid(linked));

    seed.resetMatched();
    expect((await match()).body).toMatchObject({ items: 0, notified: 0, failed: 0 });
    expect((await itemOf(linked, doc.billA2))!.stageChangedAt).toBeNull();
    expect(trendNoticeCount(tid(linked))).toBe(count);

    const transferred = seed.stageChange(doc.billA2, 'plenary_passed', 'transferred');
    seed.flush();
    expect((await match()).body).toMatchObject({ events: 1, items: 0, failed: 0 });
    expect(Date.parse((await itemOf(linked, doc.billA2))!.stageChangedAt!)).toBe(epochMs(transferred));
    expect(trendNoticeCount(tid(linked))).toBe(count + 2); // 관리자·편집자
    expect((await notices(linked.token))[0].body).toContain(`· [국회 통과(공포 전)] ${title.billA2} — 정부 이송`);
  });

  it('⑨ 이미 담긴 법률안이 폐기되면 알린다 — 폐기로 적는다', async () => {
    const count = trendNoticeCount(tid(linked), linked.user.id);
    seed.stageChange(doc.billA, 'committee', 'discarded');
    seed.flush();
    expect((await match()).body).toMatchObject({ events: 1, items: 0, failed: 0 });
    expect(trendNoticeCount(tid(linked), linked.user.id)).toBe(count + 1);
    const latest = (await notices(linked.token))[0];
    expect(latest.title).toBe('[입법 동향] 단계가 바뀐 검토 항목 1건');
    expect(latest.body).toContain(`· [폐기] ${title.billA}`);
    expect((await itemOf(linked, doc.billA))!.document).toMatchObject({ stage: 'discarded', certainty: 'dropped' });
  });

  it('겹친 맞추기 둘 — 같은 단계 변경을 한 번만 세어 알림이 한 건만 간다', async () => {
    const count = trendNoticeCount(tid(linked), linked.user.id);
    seed.stageChange(doc.billA2, 'transferred', 'promulgated');
    seed.flush();
    // 앞 실행이 linked 의 항목을 고치는 트랜잭션 안에서 멈춘다 — 그 사이 뒤 실행이 같은 변경 기록을 읽고 같은 회사에 닿는다
    const drop = sleepTrigger('regmatch', 'regulatory_review_items', 'BEFORE', 'UPDATE', `NEW.tenant_id = '${tid(linked)}'`, 2);
    try {
      const first = match();
      await waitForSleep('regmatch');
      const second = match();
      await waitForBlockedBy('regmatch');
      const [r1, r2] = await Promise.all([first, second]);
      expect([r1.status, r2.status], JSON.stringify([r1.body, r2.body])).toEqual([200, 200]);
      expect([r1.body.failed, r2.body.failed]).toEqual([0, 0]);
      expect(r1.body.notified + r2.body.notified, '두 실행을 합쳐 관리자·편집자에게 한 번씩').toBe(2);
    } finally {
      drop();
    }
    expect(trendNoticeCount(tid(linked), linked.user.id)).toBe(count + 1);
    expect((await notices(linked.token))[0].body).toContain(`· [공포] ${title.billA2}`);
    expect(seed.unmatched()).toBe(0);
  });

  it('검토 항목은 목록일 뿐이다 — 맞추기가 개정 후보를 만들지 않는다', () => {
    const ids = [linked, mention, other].map((t) => `'${tid(t)}'`).join(', ');
    expect(Number(sql(`SELECT count(*) FROM amendment_candidates WHERE tenant_id IN (${ids});`))).toBe(0);
  });
});
