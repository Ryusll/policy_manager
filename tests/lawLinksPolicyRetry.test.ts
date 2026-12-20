import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../apps/api/src/common/prisma/prisma.service';
import { LockBusyException } from '../apps/api/src/common/row-locks';
import type { LawFindService } from '../apps/api/src/law-links/law-find.service';
import type { ArticleScanOf, ScanOptions, WriteTally } from '../apps/api/src/law-links/law-find.types';
import { LawLinksPolicyService } from '../apps/api/src/law-links/law-links-policy.service';

/**
 * 규정 하나 끝까지 훑기(scanWithRetry) — 가져오기 뒤 찾기와 배포 뒤 일괄 찾기(T-249)가 함께 쓴다.
 * 잠금에 막히면 잠시 뒤 처음부터 한 번 더 훑고, 기다리는 타이머는 CLI 에서만 프로세스를 붙든다. DB 와 찾기는 가짜다.
 */

afterEach(() => vi.restoreAllMocks());

describe('규정 하나 끝까지 훑기 — 잠금에 막히면 잠시 뒤 한 번 더 (T-249, 가져오기 뒤 찾기와 같은 규칙)', () => {
  const scanOf = (o: { created?: string[]; filled?: number; mentionsWritten?: number } = {}) =>
    ({
      articleId: 'a1',
      created: (o.created ?? []).map((id) => ({ id })),
      scanned: 0,
      scannedVersion: null,
      mentions: [],
      unregistered: [],
      filled: o.filled ?? 0,
      mentionsWritten: o.mentionsWritten ?? 0,
    }) as unknown as ArticleScanOf;
  /** 찾기가 조문을 저장할 때마다 알리는 것까지 흉내 낸다 */
  const scanned = (o: ScanOptions | undefined, scans: ArticleScanOf[]) => {
    for (const s of scans) o?.onScanned?.(s);
    return scans;
  };
  function setup() {
    const prisma = {
      policy: { findFirst: vi.fn(() => Promise.resolve({ id: 'p1' })) },
      article: { findMany: vi.fn(() => Promise.resolve([{ id: 'a1', number: 1, branchNumber: null, clauseNumber: null, itemNumber: null, title: '제목' }])) },
      lawLink: { findMany: vi.fn(() => Promise.resolve([])) },
    };
    const finder = {
      scanArticles: vi.fn((_t: string, _ids: string[], o?: ScanOptions) => Promise.resolve(scanned(o, [scanOf({ created: ['n1'], filled: 2, mentionsWritten: 3 })]))),
    };
    const svc = new LawLinksPolicyService(prisma as unknown as PrismaService, finder as unknown as LawFindService);
    (svc as unknown as { retryAfterMs: number }).retryAfterMs = 5;
    return { svc, finder };
  }
  const busy = () => new LockBusyException('article', 3000);

  it('한 번에 끝나면 다시 훑지 않는다 — 누산기를 주지 않으면 찾기에 넘기는 옵션은 규정 전체 찾기와 같다', async () => {
    const { svc, finder } = setup();
    const r = await svc.scanWithRetry('t1', 'p1');
    expect(r).toMatchObject({ articles: 1, retried: false });
    expect(r.fresh).toEqual(new Set(['n1']));
    expect(finder.scanArticles).toHaveBeenCalledTimes(1);
    expect(finder.scanArticles).toHaveBeenCalledWith('t1', ['a1'], { carry: true });
  });

  it('잠금에 막히면 처음부터 한 번 더 훑어 끝낸다(retried)', async () => {
    const { svc, finder } = setup();
    finder.scanArticles.mockRejectedValueOnce(busy());
    const r = await svc.scanWithRetry('t1', 'p1', { holdProcess: true });
    expect(r.retried).toBe(true);
    expect(finder.scanArticles).toHaveBeenCalledTimes(2);
  });

  it('잠금이 아닌 실패는 다시 하지 않고, 두 번째도 막히면 그대로 던진다 — 세 번째는 없다', async () => {
    const other = setup();
    other.finder.scanArticles.mockRejectedValueOnce(new Error('find down'));
    await expect(other.svc.scanWithRetry('t1', 'p1')).rejects.toThrow('find down');
    expect(other.finder.scanArticles).toHaveBeenCalledTimes(1);

    const twice = setup();
    twice.finder.scanArticles.mockRejectedValue(busy());
    await expect(twice.svc.scanWithRetry('t1', 'p1', { holdProcess: true })).rejects.toBeInstanceOf(LockBusyException);
    expect(twice.finder.scanArticles).toHaveBeenCalledTimes(2);
  });

  const zero = (): WriteTally => ({ created: 0, filled: 0, mentionsWritten: 0 });

  it('누산기를 주면 조문을 저장할 때마다 더한다 — 첫 시도가 막히기 전에 쓴 것도 두 번째 시도가 쓴 것도 센다', async () => {
    const { svc, finder } = setup();
    finder.scanArticles.mockImplementationOnce((_t, _ids, o) => {
      scanned(o, [scanOf({ created: ['n0'], filled: 1, mentionsWritten: 1 })]);
      return Promise.reject(busy());
    });
    const tally = zero();
    const r = await svc.scanWithRetry('t1', 'p1', { holdProcess: true, tally });
    expect(r.retried).toBe(true);
    expect(tally).toEqual({ created: 2, filled: 3, mentionsWritten: 4 });
    expect(finder.scanArticles.mock.calls[1][2]).toEqual({ carry: true, onScanned: expect.any(Function) });
  });

  it('두 번 다 막혀 던져도 누산기에는 그때까지 쓴 것이 남는다', async () => {
    const { svc, finder } = setup();
    finder.scanArticles.mockImplementation((_t, _ids, o) => {
      scanned(o, [scanOf({ filled: 1 })]);
      return Promise.reject(busy());
    });
    const tally = zero();
    await expect(svc.scanWithRetry('t1', 'p1', { holdProcess: true, tally })).rejects.toBeInstanceOf(LockBusyException);
    expect(tally).toEqual({ created: 0, filled: 2, mentionsWritten: 0 });
  });

  it('기다리는 타이머 — 서버(가져오기 뒤)에서는 종료를 붙들지 않고, CLI(holdProcess)에서는 붙든다', async () => {
    const unref = vi.fn();
    const real = setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
      real(fn, 0);
      return { unref } as unknown as NodeJS.Timeout;
    }) as typeof setTimeout);
    const server = setup();
    server.finder.scanArticles.mockRejectedValueOnce(busy());
    await server.svc.scanWithRetry('t1', 'p1');
    expect(unref).toHaveBeenCalledTimes(1);
    const cli = setup();
    cli.finder.scanArticles.mockRejectedValueOnce(busy());
    await cli.svc.scanWithRetry('t1', 'p1', { holdProcess: true });
    expect(unref).toHaveBeenCalledTimes(1);
  });
});
