import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, createTenant, login, waitForApi } from './helpers';
import { candidatesOf, dropSeededLaws, holdRows, lawNotes, linksOf, seedEvents, seedLaw, seedPolicy, type SeededLaw, type SeededPolicy } from './law-bulk-seed';
import { overlapped, retryWithoutOverlap } from './overlap-watch';
import { expect409, sleepTrigger } from './race';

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
   * 먼저 온 요청을 연결 쓰기에서 세워 두는 시간(초). 연결 잠금을 기다리는 한도(3초)보다 짧아야 한다(넘으면 뒤 요청이 409 다). 그
   * 사이에 뒤 요청이 잠금에 닿아야 겹친다 — 멈춤과 막힘은 미리 띄워 둔 세션 하나가 DB 안에서 50ms 마다 본다(`overlap-watch`). 확인할
   * 때마다 psql 을 새로 띄우던 때는(한 번에 0.3~0.9초) 장비가 바쁘면 확인하다 이 시간이 다 가서 '겹침이 일어나지 않았다'로 떨어졌다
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

  type LinkState = 'confirmed' | 'rejected';
  /**
   * 연결 `linkId` 가 추천에서 `to` 로 바뀌는 쓰기에서 앞 요청을 세워 두고(연결을 잡은 채 머문다) 그 사이에 뒤 요청을 보낸다. 뒤 요청이 그
   * 트랜잭션에 실제로 막힌 것을 본 뒤의 두 답이다 — 막히기 전에 앞 요청이 끝났으면 던지고, 장면을 새 자료로 다시 한다(`scene`)
   */
  const overlap = async <A, B>(name: string, linkId: string, to: LinkState, first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> => {
    const drop = sleepTrigger(name, 'law_links', 'BEFORE', 'UPDATE', `NEW.id = '${linkId}' AND NEW.confirm_state = '${to}' AND OLD.confirm_state = 'suggested'`, HOLD_SECONDS);
    try {
      const { answers, blockedAfterMs } = await overlapped(name, first, second);
      console.log(`[T-166 겹침] ${name} — 앞 요청이 멈춘 뒤 ${blockedAfterMs}ms 에 뒤 요청이 막혔다(세워 둔 시간 ${HOLD_SECONDS * 1_000}ms)`);
      return answers;
    } finally {
      drop();
    }
  };
  /** 겹침 장면 하나 — 겹치지 않았으면 한 번 더 하므로 자료를 장면 안에서 만들고, 수는 장면을 시작할 때와 견준다 */
  const scene = (name: string, run: () => Promise<void>) => it(name, retryWithoutOverlap(run), 60_000);
  const who = (id: string | null) => (id === t.user.id ? '관리자' : id === editorId ? '편집자' : (id ?? '-'));
  const confirmBulk = (linkIds: string[], token = t.token) => post('/law-links/confirm-bulk', { linkIds }, token);
  const patchState = (linkId: string, confirmState: LinkState, token: string) => api(`/law-links/${linkId}`, { method: 'PATCH', token, json: { confirmState } });
  /** 관리자가 받은 개정 후보 알림 수 — 후보를 만든 호출마다 한 건이다 */
  const notesNow = async () => (await lawNotes(t.token)).length;
  /** 이 규정의 조문에 생긴 개정 후보 */
  const madeFor = (policy: SeededPolicy) => candidatesOf(tenantId).filter((c) => policy.articleIds.includes(c.article));
  const statesOf = (policy: SeededPolicy) => Object.fromEntries(linksOf(tenantId, policy.articleIds).map((l) => [l.id, `${l.state}/${l.method ?? '-'}/${who(l.by)}`]));

  scene('두 사람이 같은 추천을 동시에 확정해도 한 사람만 확정한다 — 뒤는 기다렸다가 건너뛰고, 후보·알림은 한 번만 생긴다', async () => {
    const before = { mine: await notesNow(), theirs: (await lawNotes(editorToken)).length };
    const { policy } = setup('동시', 6, 3);
    const ids = await suggestedIds(policy.policyId);
    expect(ids).toHaveLength(6);
    // 먼저 온 확정을 연결 쓰기에서 잠시 세운다 — 그 사이 다른 사람이 같은 연결을 확정한다
    const [a, b] = await overlap('bulk', [...ids].sort()[0], 'confirmed', () => confirmBulk(ids), () => confirmBulk(ids, editorToken));
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(a.body).toEqual({ confirmed: 6, skipped: 0, skippedDetail: { notExplicit: 0, notSuggested: 0, notFound: 0 }, candidates: 3, failed: false });
    // 뒤에 선 사람 — 잡고 보니 이미 확정돼 있다
    expect(b.body).toEqual({ confirmed: 0, skipped: 6, skippedDetail: { notExplicit: 0, notSuggested: 6, notFound: 0 }, candidates: 0, failed: false });
    // 확정한 사람은 먼저 온 사람 그대로다(뒤가 덮어쓰지 않는다)
    expect(Object.values(statesOf(policy))).toEqual(Array(6).fill('confirmed/bulk/관리자'));
    expect(madeFor(policy)).toHaveLength(3);
    // 알림은 받는 사람마다 한 건이다 — 뒤에 선 확정은 알리지 않는다
    expect(await notesNow()).toBe(before.mine + 1);
    expect(await lawNotes(editorToken)).toHaveLength(before.theirs + 1);
  });

  scene('한꺼번에 확정이 먼저면 하나씩 확정은 기다렸다가 확정 기록을 건드리지 않는다 — 확정한 사람·방식 그대로, 알림 1건 (T-166 검토 반영)', async () => {
    const before = await notesNow();
    const { policy } = setup('겹침', 2, 2);
    const ids = await suggestedIds(policy.policyId);
    expect(ids).toHaveLength(2);
    const target = [...ids].sort()[0];
    // 한꺼번에 확정이 연결을 잡고 있는 사이 편집자가 같은 연결을 하나씩 확정한다
    const [a, b] = await overlap('mixb', target, 'confirmed', () => confirmBulk(ids), () => patchState(target, 'confirmed', editorToken));
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(a.body).toEqual({ confirmed: 2, skipped: 0, skippedDetail: { notExplicit: 0, notSuggested: 0, notFound: 0 }, candidates: 2, failed: false });
    // 뒤에 선 하나씩 확정 — 잡고 보니 이미 확정돼 있다. 한꺼번에 확정한 기록을 그대로 돌려준다
    expect(b.body).toMatchObject({ id: target, confirmState: 'confirmed', confirmMethod: 'bulk', confirmedBy: t.user.id });
    expect(Object.values(statesOf(policy))).toEqual(['confirmed/bulk/관리자', 'confirmed/bulk/관리자']);
    // 조문 둘에 변경 하나씩 — 후보는 둘, 모두 한꺼번에 확정이 만들었다. 알림은 그 한 번뿐이다
    const made = madeFor(policy);
    expect(made.map((c) => c.article).sort()).toEqual([...policy.articleIds].sort());
    expect(made.map((c) => c.link.confirmMethod)).toEqual(['bulk', 'bulk']);
    expect(await notesNow()).toBe(before + 1);
  });

  scene('하나씩 확정이 먼저면 한꺼번에 확정은 기다렸다가 그 연결을 건너뛴다 — 확정한 사람·방식 그대로, 후보는 조문마다 한 번 (T-166 검토 반영)', async () => {
    const before = await notesNow();
    const { policy } = setup('먼저', 2, 2);
    const ids = await suggestedIds(policy.policyId);
    expect(ids).toHaveLength(2);
    const [target, other] = [...ids].sort();
    const [a, b] = await overlap('mixs', target, 'confirmed', () => patchState(target, 'confirmed', editorToken), () => confirmBulk(ids));
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(a.body).toMatchObject({ id: target, confirmState: 'confirmed', confirmMethod: 'single', confirmedBy: editorId });
    // 한꺼번에 확정은 남은 하나만 확정하고 그 연결의 후보만 만든다
    expect(b.body).toEqual({ confirmed: 1, skipped: 1, skippedDetail: { notExplicit: 0, notSuggested: 1, notFound: 0 }, candidates: 1, failed: false });
    expect(statesOf(policy)).toEqual({ [target]: 'confirmed/single/편집자', [other]: 'confirmed/bulk/관리자' });
    // 후보는 조문마다 하나 — 근거 기록의 확정 방식이 그 연결을 확정한 길과 같다
    const made = madeFor(policy);
    expect(made).toHaveLength(2);
    expect(Object.fromEntries(made.map((c) => [c.link.id, c.link.confirmMethod]))).toEqual({ [target]: 'single', [other]: 'bulk' });
    // 확정이 두 번(서로 다른 연결) 있었으니 알림도 두 건이다 — 같은 연결로 두 번 알리지 않는다
    expect(await notesNow()).toBe(before + 2);
  });

  scene('두 사람이 같은 추천을 하나씩 확정으로 동시에 눌러도 먼저 온 사람의 확정 기록이 남고 알림은 1건이다 (T-166 검토 반영)', async () => {
    const before = await notesNow();
    const { policy } = setup('둘이', 1, 1);
    const [target] = await suggestedIds(policy.policyId);
    const [a, b] = await overlap('two', target, 'confirmed', () => patchState(target, 'confirmed', editorToken), () => patchState(target, 'confirmed', t.token));
    expect([a.status, b.status], JSON.stringify([a.body, b.body])).toEqual([200, 200]);
    expect(b.body).toMatchObject({ confirmState: 'confirmed', confirmMethod: 'single', confirmedBy: editorId });
    expect(statesOf(policy)).toEqual({ [target]: 'confirmed/single/편집자' });
    expect(madeFor(policy)).toHaveLength(1);
    expect(await notesNow()).toBe(before + 1);
  });

  scene('반려가 먼저면 한꺼번에 확정은 기다렸다가 그 연결을 건너뛴다 — 반려를 확정으로 뒤집지 않고 그 조문의 후보도 만들지 않는다 (T-166 재검토 반영)', async () => {
    const before = await notesNow();
    const { policy } = setup('반려먼저', 2, 2);
    const ids = await suggestedIds(policy.policyId);
    expect(ids).toHaveLength(2);
    const [target, other] = [...ids].sort();
    // 편집자의 반려가 연결을 잡고 있는 사이 관리자가 그 연결까지 골라 한꺼번에 확정한다 — 고를 때 읽은 상태는 아직 추천이다
    const [a, b] = await overlap('rejs', target, 'rejected', () => patchState(target, 'rejected', editorToken), () => confirmBulk(ids));
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(a.body).toMatchObject({ id: target, confirmState: 'rejected', confirmMethod: null });
    // 잡고 보니 반려돼 있다 — 이미 정해진 것으로 세고 남은 하나만 확정한다
    expect(b.body).toEqual({ confirmed: 1, skipped: 1, skippedDetail: { notExplicit: 0, notSuggested: 1, notFound: 0 }, candidates: 1, failed: false });
    expect(statesOf(policy)).toEqual({ [target]: 'rejected/-/-', [other]: 'confirmed/bulk/관리자' });
    // 후보는 확정된 연결의 조문에만 생겼다 — 반려한 연결로는 만들지 않는다. 알림도 그 한 번이다
    expect(madeFor(policy).map((c) => c.link.id)).toEqual([other]);
    expect(await notesNow()).toBe(before + 1);
  });

  scene('한꺼번에 확정이 먼저면 반려는 기다렸다가 그 연결을 반려한다 — 확정 방식이 남지 않고 다른 연결의 확정은 그대로다 (T-166 재검토 반영)', async () => {
    const { policy } = setup('반려나중', 2, 2);
    const ids = await suggestedIds(policy.policyId);
    expect(ids).toHaveLength(2);
    const [target, other] = [...ids].sort();
    const [a, b] = await overlap('rejb', target, 'confirmed', () => confirmBulk(ids), () => patchState(target, 'rejected', editorToken));
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(a.body).toMatchObject({ confirmed: 2, skipped: 0, failed: false });
    // 뒤에 선 반려 — 잡고 보니 한꺼번에 확정돼 있다. 반려하고 확정 방식을 비운다(읽을 때의 추천 상태로 판단하지 않는다)
    expect(b.body).toMatchObject({ id: target, confirmState: 'rejected', confirmMethod: null });
    const states = statesOf(policy);
    expect(states[target].startsWith('rejected/-/')).toBe(true);
    expect(states[other]).toBe('confirmed/bulk/관리자');
    // 후보는 확정이 저장된 뒤에 만든다 — 반려가 그 사이에 닿으면 그 연결의 후보는 생기지 않는다(1건이나 2건). 응답의 수와 실제 수는 같다
    const made = madeFor(policy);
    expect([1, 2]).toContain(a.body.candidates);
    expect(made).toHaveLength(a.body.candidates);
    expect(made.filter((c) => c.link.id === other)).toHaveLength(1);
  });

  it('다른 트랜잭션이 연결을 오래 잡고 있으면 3초 기다린 뒤 409 로 답하고 아무것도 바꾸지 않는다 — 다시 누르면 확정된다', async () => {
    const before = { candidates: candidatesOf(tenantId).length, notes: (await lawNotes(t.token)).length };
    const { policy } = setup('바쁨', 2, 1);
    const ids = await suggestedIds(policy.policyId);
    expect(ids).toHaveLength(2);
    // 고른 둘 가운데 하나만 남이 잡고 있다 — 기다림 한도(3초)보다 길게. 잡은 것은 그 세션이 알려 준다(확인하느라 잡은 시간을 쓰지 않는다)
    const hold = holdRows('busy', `SELECT id FROM law_links WHERE id = '${ids[1]}' FOR UPDATE`, 5);
    await hold.holding;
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
  }, 60_000);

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
