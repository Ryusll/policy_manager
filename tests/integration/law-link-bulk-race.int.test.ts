import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, createTenant, login, waitForApi } from './helpers';
import { candidatesOf, dropSeededLaws, holdRows, lawNotes, linksOf, seedEvents, seedLaw, seedPolicy, type SeededLaw, type SeededPolicy } from './law-bulk-seed';
import { expect409, sleepTrigger, waitForBlockedBy, waitForSleep } from './race';

/**
 * T-166 한꺼번에 확정 — 동시에 누른 두 사람, 그리고 응답 시간 (SRS LAW-26).
 *
 * 막고 싶은 사고:
 * 1. 두 사람이 같은 추천을 동시에 확정하면 둘 다 '확정했다'고 답하고, 확정한 사람이 덮이고, 후보 만들기가 두 번 돈다(알림 두 건)
 *    — 한꺼번에 확정끼리, 한꺼번에 확정과 하나씩 확정, 하나씩 확정끼리 모두
 * 2. 연결 50건을 확정하는 응답이 후보 생성 때문에 몇 초씩 걸린다 — 재서 기록한다(대장 T-166: 길면 확정과 후보 생성을 나눈다)
 * 3. 다른 트랜잭션이 연결을 오래 잡고 있을 때 요청이 끝없이 매달리거나, 잡은 것만 반쯤 확정하고 500 으로 끝난다
 */
describe('T-166 한꺼번에 확정 — 동시 확정과 응답 시간', () => {
  let t: Awaited<ReturnType<typeof createTenant>>;
  let editorToken = '';
  let editorId = '';
  let tenantId = '';
  const laws: SeededLaw[] = [];

  const post = (path: string, json: unknown, token = t.token) => api(path, { method: 'POST', token, json });
  const timed = async <T>(run: () => Promise<T>): Promise<[T, number]> => {
    const started = Date.now();
    const result = await run();
    return [result, Date.now() - started];
  };
  /**
   * 먼저 온 확정을 연결 쓰기에서 세워 두는 시간(초). 그 사이에 시험이 '멈췄는가'와 '뒤 요청이 막혔는가'를 psql 로 한 번씩 확인하는데,
   * 그 확인이 한 번에 0.3초(한가할 때)에서 0.8초(장비가 바쁠 때) 걸린다 — 1.5초로는 바쁠 때 뒤 요청이 잠금에 닿기 전에 앞 요청이
   * 끝나 '겹침이 일어나지 않았다'로 떨어졌다. 연결 잠금을 기다리는 한도(3초)보다는 짧아야 한다(넘으면 뒤 요청이 409 다)
   */
  const HOLD_SECONDS = 2.5;
  /** 조문 n 개가 저마다 법령의 제k조를 인용하는 규정과, 그 법령의 앞에서부터 `changed` 개 조에 창 안 변경(제1항) */
  const setup = (prefix: string, n: number, changed: number): { law: SeededLaw; policy: SeededPolicy } => {
    const law = seedLaw(prefix, n);
    laws.push(law);
    const policy = seedPolicy(tenantId, `${prefix}-${Date.now().toString(36)}`, `${prefix} 규정`, Array.from({ length: n }, (_, i) => `${law.name} 제${i + 1}조에 따른다.`));
    seedEvents(law, Array.from({ length: changed }, (_, i): [string, number] => [`${i + 1}/1/`, 5 + (i % 20)]));
    return { law, policy };
  };
  const suggestedIds = async (policyId: string): Promise<string[]> => {
    const res = await post('/law-links/suggest-policy', { policyId });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(201);
    return res.body.suggestions.filter((s: any) => s.explicit).map((s: any) => s.id);
  };

  beforeAll(async () => {
    await waitForApi();
    t = await createTenant('bulk-race');
    tenantId = t.user.tenantId;
    const email = `editor-${Date.now().toString(36)}@bulk.test`;
    const added = await api('/users', { method: 'POST', token: t.token, json: { email, password: 'Editor-pass-1234', name: '편집자', role: 'editor' } });
    expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
    editorId = added.body.id;
    editorToken = (await login(email, 'Editor-pass-1234', t.slug)).body.accessToken;
  }, 60_000);

  afterAll(() => dropSeededLaws(laws));

  it('두 사람이 같은 추천을 동시에 확정해도 한 사람만 확정한다 — 뒤는 기다렸다가 건너뛰고, 후보·알림은 한 번만 생긴다', async () => {
    const { policy } = setup('동시', 6, 3);
    const ids = await suggestedIds(policy.policyId);
    expect(ids).toHaveLength(6);
    const first = [...ids].sort()[0];
    // 먼저 온 확정을 연결 쓰기에서 잠시 세운다 — 그 사이 다른 사람이 같은 연결을 확정한다
    const drop = sleepTrigger('bulk', 'law_links', 'BEFORE', 'UPDATE', `NEW.id = '${first}' AND NEW.confirm_state = 'confirmed' AND OLD.confirm_state = 'suggested'`, HOLD_SECONDS);
    try {
      const mine = post('/law-links/confirm-bulk', { linkIds: ids });
      await waitForSleep('bulk');
      const theirs = post('/law-links/confirm-bulk', { linkIds: ids }, editorToken);
      await waitForBlockedBy('bulk');
      const [a, b] = await Promise.all([mine, theirs]);
      expect(a.status, JSON.stringify(a.body)).toBe(200);
      expect(b.status, JSON.stringify(b.body)).toBe(200);
      expect(a.body).toEqual({ confirmed: 6, skipped: 0, skippedDetail: { notExplicit: 0, notSuggested: 0, notFound: 0 }, candidates: 3, failed: false });
      // 뒤에 선 사람 — 잡고 보니 이미 확정돼 있다
      expect(b.body).toEqual({ confirmed: 0, skipped: 6, skippedDetail: { notExplicit: 0, notSuggested: 6, notFound: 0 }, candidates: 0, failed: false });
    } finally {
      drop();
    }
    const rows = linksOf(tenantId, policy.articleIds);
    expect(rows.map((l) => `${l.state}/${l.method}`)).toEqual(Array(6).fill('confirmed/bulk'));
    // 확정한 사람은 먼저 온 사람 그대로다(뒤가 덮어쓰지 않는다)
    expect(new Set(rows.map((l) => l.by))).toEqual(new Set([t.user.id]));
    expect(rows.some((l) => l.by === editorId)).toBe(false);
    expect(candidatesOf(tenantId)).toHaveLength(3);
    expect(await lawNotes(t.token)).toHaveLength(1);
    expect(await lawNotes(editorToken)).toHaveLength(1);
  });

  /** 연결이 확정으로 바뀌는 쓰기에서 잠시 멈춘다 — 먼저 온 확정(한꺼번에든 하나씩이든)이 연결을 잡은 채 머문다 */
  const holdConfirm = (name: string, linkId: string) =>
    sleepTrigger(name, 'law_links', 'BEFORE', 'UPDATE', `NEW.id = '${linkId}' AND NEW.confirm_state = 'confirmed' AND OLD.confirm_state = 'suggested'`, HOLD_SECONDS);
  const who = (id: string | null) => (id === t.user.id ? '관리자' : id === editorId ? '편집자' : String(id));
  const patchConfirm = (linkId: string, token: string) => api(`/law-links/${linkId}`, { method: 'PATCH', token, json: { confirmState: 'confirmed' } });
  /** 관리자가 받은 개정 후보 알림 수 — 후보를 만든 호출마다 한 건이다 */
  const notesNow = async () => (await lawNotes(t.token)).length;

  it('한꺼번에 확정이 먼저면 하나씩 확정은 기다렸다가 확정 기록을 건드리지 않는다 — 확정한 사람·방식 그대로, 알림 1건 (T-166 검토 반영)', async () => {
    const before = await notesNow();
    const { policy } = setup('겹침', 2, 2);
    const ids = await suggestedIds(policy.policyId);
    expect(ids).toHaveLength(2);
    const target = [...ids].sort()[0];
    const drop = holdConfirm('mixb', target);
    try {
      const bulk = post('/law-links/confirm-bulk', { linkIds: ids });
      await waitForSleep('mixb');
      // 한꺼번에 확정이 연결을 잡고 있는 사이 편집자가 같은 연결을 하나씩 확정한다
      const single = patchConfirm(target, editorToken);
      await waitForBlockedBy('mixb');
      const [a, b] = await Promise.all([bulk, single]);
      expect(a.status, JSON.stringify(a.body)).toBe(200);
      expect(b.status, JSON.stringify(b.body)).toBe(200);
      expect(a.body).toEqual({ confirmed: 2, skipped: 0, skippedDetail: { notExplicit: 0, notSuggested: 0, notFound: 0 }, candidates: 2, failed: false });
      // 뒤에 선 하나씩 확정 — 잡고 보니 이미 확정돼 있다. 한꺼번에 확정한 기록을 그대로 돌려준다
      expect(b.body).toMatchObject({ id: target, confirmState: 'confirmed', confirmMethod: 'bulk', confirmedBy: t.user.id });
    } finally {
      drop();
    }
    expect(linksOf(tenantId, policy.articleIds).map((l) => `${l.state}/${l.method}/${who(l.by)}`)).toEqual(['confirmed/bulk/관리자', 'confirmed/bulk/관리자']);
    // 조문 둘에 변경 하나씩 — 후보는 둘, 모두 한꺼번에 확정이 만들었다. 알림은 그 한 번뿐이다
    const made = candidatesOf(tenantId).filter((c) => policy.articleIds.includes(c.article));
    expect(made.map((c) => c.article).sort()).toEqual([...policy.articleIds].sort());
    expect(made.map((c) => c.link.confirmMethod)).toEqual(['bulk', 'bulk']);
    expect(await notesNow()).toBe(before + 1);
  });

  it('하나씩 확정이 먼저면 한꺼번에 확정은 기다렸다가 그 연결을 건너뛴다 — 확정한 사람·방식 그대로, 후보는 조문마다 한 번 (T-166 검토 반영)', async () => {
    const before = await notesNow();
    const { policy } = setup('먼저', 2, 2);
    const ids = await suggestedIds(policy.policyId);
    expect(ids).toHaveLength(2);
    const target = [...ids].sort()[0];
    const drop = holdConfirm('mixs', target);
    try {
      const single = patchConfirm(target, editorToken);
      await waitForSleep('mixs');
      const bulk = post('/law-links/confirm-bulk', { linkIds: ids });
      await waitForBlockedBy('mixs');
      const [a, b] = await Promise.all([single, bulk]);
      expect(a.status, JSON.stringify(a.body)).toBe(200);
      expect(b.status, JSON.stringify(b.body)).toBe(200);
      expect(a.body).toMatchObject({ id: target, confirmState: 'confirmed', confirmMethod: 'single', confirmedBy: editorId });
      // 한꺼번에 확정은 남은 하나만 확정하고 그 연결의 후보만 만든다
      expect(b.body).toEqual({ confirmed: 1, skipped: 1, skippedDetail: { notExplicit: 0, notSuggested: 1, notFound: 0 }, candidates: 1, failed: false });
    } finally {
      drop();
    }
    const rows = Object.fromEntries(linksOf(tenantId, policy.articleIds).map((l) => [l.id, `${l.state}/${l.method}/${who(l.by)}`]));
    expect(rows[target]).toBe('confirmed/single/편집자');
    expect(ids.filter((id) => id !== target).map((id) => rows[id])).toEqual(['confirmed/bulk/관리자']);
    // 후보는 조문마다 하나 — 근거 기록의 확정 방식이 그 연결을 확정한 길과 같다
    const made = candidatesOf(tenantId).filter((c) => policy.articleIds.includes(c.article));
    expect(made).toHaveLength(2);
    expect(Object.fromEntries(made.map((c) => [c.link.id, c.link.confirmMethod]))).toEqual({ [target]: 'single', [ids.find((id) => id !== target)!]: 'bulk' });
    // 확정이 두 번(서로 다른 연결) 있었으니 알림도 두 건이다 — 같은 연결로 두 번 알리지 않는다
    expect(await notesNow()).toBe(before + 2);
  });

  it('두 사람이 같은 추천을 하나씩 확정으로 동시에 눌러도 먼저 온 사람의 확정 기록이 남고 알림은 1건이다 (T-166 검토 반영)', async () => {
    const before = await notesNow();
    const { policy } = setup('둘이', 1, 1);
    const [target] = await suggestedIds(policy.policyId);
    const drop = holdConfirm('two', target);
    try {
      const first = patchConfirm(target, editorToken);
      await waitForSleep('two');
      const second = patchConfirm(target, t.token);
      await waitForBlockedBy('two');
      const [a, b] = await Promise.all([first, second]);
      expect([a.status, b.status], JSON.stringify([a.body, b.body])).toEqual([200, 200]);
      expect(b.body).toMatchObject({ confirmState: 'confirmed', confirmMethod: 'single', confirmedBy: editorId });
    } finally {
      drop();
    }
    expect(linksOf(tenantId, policy.articleIds).map((l) => `${l.state}/${l.method}/${who(l.by)}`)).toEqual(['confirmed/single/편집자']);
    expect(candidatesOf(tenantId).filter((c) => policy.articleIds.includes(c.article))).toHaveLength(1);
    expect(await notesNow()).toBe(before + 1);
  });

  it('다른 트랜잭션이 연결을 오래 잡고 있으면 3초 기다린 뒤 409 로 답하고 아무것도 바꾸지 않는다 — 다시 누르면 확정된다', async () => {
    const before = { candidates: candidatesOf(tenantId).length, notes: (await lawNotes(t.token)).length };
    const { policy } = setup('바쁨', 2, 1);
    const ids = await suggestedIds(policy.policyId);
    expect(ids).toHaveLength(2);
    // 고른 둘 가운데 하나만 남이 잡고 있다 — 기다림 한도(3초)보다 길게
    const hold = holdRows('busy', `SELECT id FROM law_links WHERE id = '${ids[1]}' FOR UPDATE`, 5);
    for (let i = 0; i < 50 && !hold.held(); i += 1) await new Promise((r) => setTimeout(r, 100));
    expect(hold.held()).toBe(true);
    const [busy, waited] = await timed(() => post('/law-links/confirm-bulk', { linkIds: ids }));
    expect409(busy, '다른 사람이 같은 법령 연결을 확정하는 중입니다');
    expect(waited).toBeGreaterThanOrEqual(2_500);
    // 잡을 수 있던 연결만 반쯤 확정하지 않는다 — 둘 다 그대로다
    expect(linksOf(tenantId, policy.articleIds).map((l) => `${l.state}/${l.method ?? '-'}`)).toEqual(['suggested/-', 'suggested/-']);
    expect(candidatesOf(tenantId)).toHaveLength(before.candidates);
    await hold.done;
    const again = await post('/law-links/confirm-bulk', { linkIds: ids });
    expect(again.body).toMatchObject({ confirmed: 2, candidates: 1, failed: false });
    expect(await lawNotes(t.token)).toHaveLength(before.notes + 1);
  }, 30_000);

  // 응답 시간 — 연결 50건. 창 안 변경이 10건일 때와 50건(연결마다 하나)일 때. 수치는 보고에 적는다(환경마다 다르다)
  for (const changed of [10, 50]) {
    it(`연결 50건·창 안 변경 ${changed}건 — 미리 본 수만큼 만들고, 걸린 시간을 남긴다`, async () => {
      const notesBefore = (await lawNotes(t.token)).length;
      const candidatesBefore = candidatesOf(tenantId).length;
      const { policy } = setup(changed === 10 ? '시간열' : '시간쉰', 50, changed);
      const [ids, scanMs] = await timed(() => suggestedIds(policy.policyId));
      expect(ids).toHaveLength(50);
      const [preview, previewMs] = await timed(() => post('/law-links/confirm-bulk/preview', { linkIds: ids }));
      expect(preview.body).toEqual({ confirmable: 50, skipped: 0, skippedDetail: { notExplicit: 0, notSuggested: 0, notFound: 0 }, candidates: changed });
      const [confirmed, confirmMs] = await timed(() => post('/law-links/confirm-bulk', { linkIds: ids }));
      expect(confirmed.body).toEqual({ confirmed: 50, skipped: 0, skippedDetail: { notExplicit: 0, notSuggested: 0, notFound: 0 }, candidates: changed, failed: false });
      expect(candidatesOf(tenantId)).toHaveLength(candidatesBefore + changed);
      expect(await lawNotes(t.token)).toHaveLength(notesBefore + 1);
      console.log(`[T-166 응답 시간] 연결 50건·변경 ${changed}건 — 규정 전체 찾기 ${scanMs}ms, 미리 보기 ${previewMs}ms, 한꺼번에 확정 ${confirmMs}ms`);
      // 대장 T-166 의 기준(3초) — 넘으면 확정과 후보 생성을 나눠야 한다. 느린 장비에서 흔들리지 않게 여유를 둔다
      expect(confirmMs).toBeLessThan(10_000);
    }, 60_000);
  }
});
