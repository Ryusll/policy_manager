import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * 입법 동향 API 호출(T-243) — 경로·쿼리·본문이 계약(고객용 /regulatory/*, 통합 관리 /platform-admin/regulatory/*)과 같은지.
 * 서버는 모르는 칸을 거절하므로 본문에 넣는 칸까지 본다.
 */
const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('../apps/web/src/api/client', () => ({ default: http }));
const { regulatoryApi, invalidateRegulatory, REGULATORY_KEY } = await import('../apps/web/src/api/regulatory');
const { regulatoryAdminApi, REGULATORY_RUN_TIMEOUT_MS } = await import('../apps/web/src/api/regulatoryAdmin');

afterEach(() => {
  for (const fn of Object.values(http)) fn.mockReset();
});

describe('고객용 입법 동향 API 호출 (T-243)', () => {
  it('요약·검토 항목·전체 동향·키워드 조회는 계약의 경로와 쿼리로 부른다', async () => {
    http.get.mockResolvedValue({ data: { ok: 1 } });
    expect(await regulatoryApi.summary()).toEqual({ ok: 1 });
    await regulatoryApi.items({ state: 'active', page: 2, limit: 20 });
    await regulatoryApi.documents({ preset: 'newBills', q: '세법', page: 1, limit: 20 });
    await regulatoryApi.documents({ type: 'law', days: 90, page: 3, limit: 20 });
    await regulatoryApi.keywords();
    expect(http.get.mock.calls).toEqual([
      ['/regulatory/summary'],
      ['/regulatory/items', { params: { state: 'active', page: 2, limit: 20 } }],
      ['/regulatory/documents', { params: { preset: 'newBills', q: '세법', page: 1, limit: 20 } }],
      ['/regulatory/documents', { params: { type: 'law', days: 90, page: 3, limit: 20 } }],
      ['/regulatory/keywords'],
    ]);
  });

  it('상태·메모 고치기는 고친 칸만 PATCH 로 보낸다', async () => {
    http.patch.mockResolvedValue({ data: { id: 'i1' } });
    expect(await regulatoryApi.updateItem('i1', { state: 'done' })).toEqual({ id: 'i1' });
    await regulatoryApi.updateItem('i1', { memo: '' });
    expect(http.patch.mock.calls).toEqual([
      ['/regulatory/items/i1', { state: 'done' }],
      ['/regulatory/items/i1', { memo: '' }],
    ]);
  });

  it('검토 목록에 담기 — 새로 담았으면(201) created, 이미 있었으면(200) 아니다', async () => {
    http.post.mockResolvedValueOnce({ status: 201, data: { id: 'i9' } }).mockResolvedValueOnce({ status: 200, data: { id: 'i9' } });
    expect(await regulatoryApi.addItem('d1')).toEqual({ item: { id: 'i9' }, created: true });
    expect(await regulatoryApi.addItem('d1')).toEqual({ item: { id: 'i9' }, created: false });
    expect(http.post.mock.calls).toEqual([
      ['/regulatory/items', { documentId: 'd1' }],
      ['/regulatory/items', { documentId: 'd1' }],
    ]);
  });

  it('키워드 추가·삭제', async () => {
    http.post.mockResolvedValue({ status: 201, data: { keyword: { id: 'k1', keyword: '개인정보' }, matched: 4 } });
    http.delete.mockResolvedValue({ data: { ok: true } });
    expect(await regulatoryApi.addKeyword('개인정보')).toEqual({ keyword: { id: 'k1', keyword: '개인정보' }, matched: 4 });
    expect(await regulatoryApi.removeKeyword('k1')).toEqual({ ok: true });
    expect(http.post.mock.calls).toEqual([['/regulatory/keywords', { keyword: '개인정보' }]]);
    expect(http.delete.mock.calls).toEqual([['/regulatory/keywords/k1']]);
  });

  it('고친 뒤에는 regulatory 로 시작하는 조회를 한 번에 다시 읽는다', () => {
    const invalidateQueries = vi.fn();
    void invalidateRegulatory({ invalidateQueries } as never);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: REGULATORY_KEY });
    expect([...REGULATORY_KEY]).toEqual(['regulatory']);
  });
});

describe('통합 관리의 수집 API 호출 (T-243)', () => {
  it('상태와 실행 이력은 응답의 sources·runs 를 꺼내 준다', async () => {
    http.get.mockResolvedValueOnce({ data: { sources: [{ code: 'assembly_bill' }] } }).mockResolvedValueOnce({ data: { runs: [{ id: 'r1' }] } });
    expect(await regulatoryAdminApi.status()).toEqual([{ code: 'assembly_bill' }]);
    expect(await regulatoryAdminApi.runs()).toEqual([{ id: 'r1' }]);
    expect(http.get.mock.calls).toEqual([['/platform-admin/regulatory/status'], ['/platform-admin/regulatory/runs', { params: { limit: 20 } }]]);
  });

  it('지금 수집 — 원천을 주면 그 원천만, 주지 않으면 빈 본문(전체). 넉넉한 대기 시간을 건다', async () => {
    http.post.mockResolvedValue({ data: { runs: [], match: null } });
    expect(await regulatoryAdminApi.run()).toEqual({ runs: [], match: null });
    await regulatoryAdminApi.run('moleg_law');
    expect(http.post.mock.calls).toEqual([
      ['/platform-admin/regulatory/run', {}, { timeout: REGULATORY_RUN_TIMEOUT_MS }],
      ['/platform-admin/regulatory/run', { source: 'moleg_law' }, { timeout: REGULATORY_RUN_TIMEOUT_MS }],
    ]);
    // 수집은 몇 분 걸릴 수 있다 — 5분보다 길게, 끝없이는 아니게
    expect(REGULATORY_RUN_TIMEOUT_MS).toBeGreaterThanOrEqual(5 * 60_000);
    expect(REGULATORY_RUN_TIMEOUT_MS).toBeLessThanOrEqual(30 * 60_000);
  });

  it('회사별 맞추기 다시 돌리기', async () => {
    http.post.mockResolvedValue({ data: { events: 3, tenants: 2, items: 5, notified: 4, failed: 0 } });
    expect(await regulatoryAdminApi.match()).toEqual({ events: 3, tenants: 2, items: 5, notified: 4, failed: 0 });
    expect(http.post.mock.calls).toEqual([['/platform-admin/regulatory/match', {}, { timeout: REGULATORY_RUN_TIMEOUT_MS }]]);
  });
});
