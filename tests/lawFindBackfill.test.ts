import { afterEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../apps/api/src/common/prisma/prisma.service';
import {
  type BackfillDeps,
  parseBackfillArgs,
  type PolicyScanTotals,
  PROGRESS_EVERY,
  prismaBackfillDeps,
  reasonOf,
  runBackfill,
} from '../apps/api/src/law-links/law-find-backfill';
import type { WriteTally } from '../apps/api/src/law-links/law-find.types';
import type { LawLinksPolicyService } from '../apps/api/src/law-links/law-links-policy.service';
import { ourLinks } from '../apps/api/src/law-links/our-links';

/**
 * 배포 뒤 기존 조문 일괄 찾기(T-249) — 명령의 인자·요약·종료 코드·실패 이어 가기, 회사 수 세기. DB 와 찾기는 가짜다.
 * 잠금 뒤 한 번 더 훑기는 lawLinksPolicyRetry 가 본다.
 * 실제 DB 를 거치는 확인(언급·채움·다른 회사·알림 없음·다시 돌리기·잠금)은 통합 시험(law-find-backfill)이 한다.
 */

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';

afterEach(() => vi.restoreAllMocks());

describe('인자 — --tenant <회사 id> 하나만 받는다 (T-249)', () => {
  it('없으면 모든 회사, 있으면 그 회사', () => {
    expect(parseBackfillArgs([])).toEqual({ tenant: undefined });
    expect(parseBackfillArgs(['--tenant', T1])).toEqual({ tenant: T1 });
  });

  const BAD: [string[], string][] = [
    [['--plan'], '알 수 없는 인자: --plan'],
    [[T1], '알 수 없는 인자'],
    [[`--tenant=${T1}`], '알 수 없는 인자'],
    [['--tenant'], '--tenant 뒤에 값을 적으세요.'],
    [['--tenant', '--plan'], '--tenant 뒤에 값을 적으세요.'],
    [['--tenant', 'acme'], '--tenant 뒤에는 회사 id(uuid)를 적으세요: acme'],
    [['--tenant', T1, '--tenant', T2], '--tenant 는 한 번만 적으세요.'],
    [['--tenant', T1, 'extra'], '알 수 없는 인자: extra'],
  ];
  it.each(BAD)('거부한다 — %j', (argv, message) => {
    expect(() => parseBackfillArgs(argv)).toThrow(message);
  });
});

describe('실패 까닭 — 한 줄, 주소 없이, 200자까지 (T-249)', () => {
  it('Prisma 오류는 끝줄(까닭)만, 코드를 앞에 붙이고 host:port 는 가린다', () => {
    const err = new Prisma.PrismaClientKnownRequestError("Invalid `prisma.lawLink.findMany()` invocation:\n\n\nCan't reach database server at `postgres:5432`", {
      code: 'P1001',
      clientVersion: 'test',
    });
    expect(reasonOf(err)).toBe("[P1001] Can't reach database server at `<주소>`");
  });

  it('URL(계정·비밀번호 포함)과 IP 는 가린다', () => {
    const r = reasonOf(new Error('connect failed: postgresql://app:s3cret@db.internal:5432/policy and 198.18.0.7:6379'));
    expect(r).toBe('connect failed: <주소> and <주소>');
    expect(r).not.toContain('s3cret');
  });

  it('포트가 붙지 않은 IP 도 가린다', () => {
    expect(reasonOf(new Error('connect 198.18.0.7 failed'))).toBe('connect <주소> failed');
  });

  it('길면 200자에서 자르고, 비었으면 알 수 없는 오류', () => {
    expect(reasonOf(new Error('가'.repeat(500)))).toHaveLength(200);
    expect(reasonOf(new Error(''))).toBe('까닭을 알 수 없는 오류');
    expect(reasonOf('문자열 오류')).toBe('문자열 오류');
  });
});

/** 가짜 규정 하나를 훑은 결과 — 돌려주는 것과, 그사이 누산기에 더할 쓴 수 */
type FakeScan = PolicyScanTotals & WriteTally;
const totals = (o: Partial<FakeScan> = {}): FakeScan => ({
  articles: 0,
  created: 0,
  mentionsWritten: 0,
  filled: 0,
  unregistered: [],
  retried: false,
  ...o,
});
/** 앞 조문을 저장한 뒤 던지는 규정 — 조문마다 따로 저장하니 실패한 규정도 쓴 것이 있다 */
const failAfter = (message: string, wrote: Partial<WriteTally>) => Object.assign(new Error(message), { wrote });

/** 회사 → 규정 → 훑은 결과(던질 오류). 회사 순서는 객체 순서 */
function fakeDeps(world: Record<string, Record<string, FakeScan | Error>>, bare: Record<string, number> = {}) {
  let running = 0;
  let most = 0;
  const deps = {
    tenants: vi.fn((only?: string) => Promise.resolve(Object.keys(world).filter((id) => !only || id === only).map((id) => ({ id })))),
    policies: vi.fn((tenantId: string) => Promise.resolve(Object.keys(world[tenantId] ?? {}).map((id) => ({ id })))),
    scanPolicy: vi.fn(async (tenantId: string, policyId: string, tally: WriteTally) => {
      most = Math.max(most, (running += 1));
      await new Promise((r) => setTimeout(r, 1));
      running -= 1;
      const r = world[tenantId][policyId];
      const wrote: Partial<WriteTally> = r instanceof Error ? ((r as Error & { wrote?: Partial<WriteTally> }).wrote ?? {}) : r;
      tally.created += wrote.created ?? 0;
      tally.filled += wrote.filled ?? 0;
      tally.mentionsWritten += wrote.mentionsWritten ?? 0;
      if (r instanceof Error) throw r;
      return { articles: r.articles, unregistered: r.unregistered, retried: r.retried };
    }),
    bareSuggestions: vi.fn((tenantId: string) => Promise.resolve(bare[tenantId] ?? 0)),
  } satisfies BackfillDeps;
  return { deps, most: () => most };
}

async function run(deps: BackfillDeps, args: { tenant?: string } = {}) {
  const lines: string[] = [];
  let clock = 0;
  const code = await runBackfill(deps, args, (l) => lines.push(l), () => (clock += 500));
  return { code, lines, out: lines.join('\n') };
}

/** 줄에서 '이름 N' 꼴의 수를 읽는다 */
const count = (line: string, label: string) => Number(new RegExp(`${label} (\\d+)`).exec(line)?.[1] ?? 0);
const LABELS = ['규정', '조문', '새 추천', '쓴 언급', '근거를 채운 옛 추천', '근거가 빈 옛 추천', '다시 훑은 규정', '실패한 규정'];

describe('명령 — 회사마다 한 줄, 끝에 합계, 실패해도 이어 간다 (T-249)', () => {
  it('규정이 없는 회사도 센다. 합계는 회사 줄을 더한 값이고, 법령 이름은 회사를 합쳐 서로 다른 것만 센다', async () => {
    const { deps } = fakeDeps(
      {
        't-a': {
          p1: totals({ articles: 10, created: 3, mentionsWritten: 2, filled: 1, unregistered: [{ name: '상법', count: 1 }] }),
          p2: totals({ articles: 5, created: 1, retried: true }),
        },
        't-empty': {},
        't-b': { p3: totals({ articles: 7, filled: 4, mentionsWritten: 1, unregistered: [{ name: '상법', count: 2 }, { name: '민법', count: 1 }] }) },
      },
      { 't-a': 2 },
    );
    const { code, lines, out } = await run(deps);
    expect(code).toBe(0);
    expect(lines[0]).toMatch(/^\[law-find-backfill\] 시작 \d{4}-\d\d-\d\dT[\d:.]+Z — 회사 3곳$/);
    const a = lines.find((l) => l.startsWith('  회사 t-a:'))!;
    expect(a).toBe('  회사 t-a: 규정 2개 · 조문 15개 · 새 추천 4건 · 쓴 언급 2건 · 근거를 채운 옛 추천 1건 · 등록되지 않은 법령 이름 1개 · 근거가 빈 옛 추천 2 · 다시 훑은 규정 1 · 0.5초');
    expect(lines.find((l) => l.startsWith('  회사 t-empty:'))).toBe(
      '  회사 t-empty: 규정 0개 · 조문 0개 · 새 추천 0건 · 쓴 언급 0건 · 근거를 채운 옛 추천 0건 · 등록되지 않은 법령 이름 0개 · 0.5초',
    );
    expect(lines.find((l) => l.startsWith('  회사 t-b:'))).toContain('등록되지 않은 법령 이름 2개');
    const total = lines[lines.length - 1];
    expect(total).toMatch(/^\[law-find-backfill\] 합계 — 회사 3곳 · /);
    const tenantLines = lines.filter((l) => l.startsWith('  회사 '));
    for (const label of LABELS) expect([label, count(total, label)]).toEqual([label, tenantLines.reduce((n, l) => n + count(l, label), 0)]);
    expect(total).toContain('등록되지 않은 법령 이름 2개(회사를 합쳐 서로 다른 이름)');
    expect(total).toContain('다시 돌리면 새 추천·쓴 언급·채움이 0건이어야 합니다.');
    expect(out).not.toContain('실패');
  });

  it('한 규정이 던져도 다음 규정과 다음 회사를 훑는다 — 실패 줄에는 회사·규정 id 와 짧은 까닭만, 종료 코드 1', async () => {
    // Prisma 오류 꼴 — 앞줄은 호출 위치, 끝줄이 까닭
    const boom = new Error('Invalid `prisma.lawLink.createManyAndReturn()` invocation:\n\n\nTransaction already closed: the transaction was committed.');
    const { deps, most } = fakeDeps({
      't-a': { p1: boom, p2: totals({ articles: 2, created: 1 }) },
      't-b': { p3: totals({ articles: 1 }) },
    });
    const { code, lines, out } = await run(deps);
    expect(code).toBe(1);
    expect(deps.scanPolicy.mock.calls.map((c) => c.slice(0, 2))).toEqual([
      ['t-a', 'p1'],
      ['t-a', 'p2'],
      ['t-b', 'p3'],
    ]);
    // 한 번에 규정 하나 — DB 를 붙잡지 않게
    expect(most()).toBe(1);
    expect(lines).toContain('  실패: 회사 t-a 규정 p1 — Transaction already closed: the transaction was committed.');
    expect(lines.find((l) => l.startsWith('  회사 t-a:'))).toContain('규정 2개 · 조문 2개 · 새 추천 1건');
    expect(lines.find((l) => l.startsWith('  회사 t-a:'))).toContain('실패한 규정 1');
    expect(lines[lines.length - 1]).toContain("실패한 규정이 1개 있습니다. 위 '실패:' 줄의 회사만 --tenant 로 다시 돌리세요");
    expect(out).not.toContain('0건이어야 합니다');
  });

  it('실패한 규정도 막히기 전에 저장한 것은 센다 — 규정마다 새 누산기를 넘기고, 조문 수는 끝까지 훑은 규정만', async () => {
    const { deps } = fakeDeps({ 't-a': { p1: failAfter('막힘', { created: 1, mentionsWritten: 2, filled: 3 }), p2: totals({ articles: 2, created: 1 }) } });
    const { code, lines } = await run(deps);
    expect(code).toBe(1);
    expect(lines.find((l) => l.startsWith('  회사 t-a:'))).toContain('규정 2개 · 조문 2개 · 새 추천 2건 · 쓴 언급 2건 · 근거를 채운 옛 추천 3건');
    expect(deps.scanPolicy.mock.calls[0][2]).not.toBe(deps.scanPolicy.mock.calls[1][2]);
  });

  it('--tenant 는 그 회사만 묻는다. 없는 회사면 아무것도 훑지 않고 1', async () => {
    const { deps } = fakeDeps({ [T1]: { p1: totals() }, [T2]: { p2: totals() } });
    const one = await run(deps, { tenant: T2 });
    expect(one.code).toBe(0);
    expect(deps.tenants).toHaveBeenCalledWith(T2);
    expect(deps.scanPolicy.mock.calls.map((c) => c.slice(0, 2))).toEqual([[T2, 'p2']]);
    expect(one.lines[0]).toContain('회사 1곳(--tenant)');

    const missing = fakeDeps({ [T1]: { p1: totals() } });
    const none = await run(missing.deps, { tenant: T2 });
    expect(none.code).toBe(1);
    expect(none.out).toContain(`회사 ${T2} 를 찾을 수 없습니다`);
    expect(missing.deps.policies).not.toHaveBeenCalled();
    expect(none.out).not.toContain('합계');
  });

  it(`규정이 ${PROGRESS_EVERY}개를 넘는 회사는 ${PROGRESS_EVERY}개마다 진행 줄을 찍는다 — 회사 줄과 꼴이 다르다`, async () => {
    const many = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`p${i}`, totals({ articles: 1 })]));
    const { deps } = fakeDeps({ 't-a': many, 't-b': { p: totals() } });
    const { lines } = await run(deps);
    expect(lines.filter((l) => l.startsWith('  진행:')).map((l) => l.split(' · ')[0])).toEqual(['  진행: 회사 t-a 규정 50/120개', '  진행: 회사 t-a 규정 100/120개']);
    expect(lines.filter((l) => l.startsWith('  회사 t-a:'))).toHaveLength(1);
  });

  it('회사의 규정 목록을 읽지 못하면(DB 가 내려감) 멈춘다 — 실행 실패로 끝나 다시 돌린다', async () => {
    const { deps } = fakeDeps({ 't-a': { p1: totals() } });
    deps.policies.mockRejectedValueOnce(new Error('db down'));
    await expect(run(deps)).rejects.toThrow('db down');
  });
});

describe('실제 DB 에 거는 조건 — 회사 경계와 순서 (T-249)', () => {
  function setup() {
    const prisma = {
      tenant: { findMany: vi.fn((_a: unknown) => Promise.resolve([{ id: T1 }])) },
      policy: { findMany: vi.fn((_a: unknown) => Promise.resolve([{ id: 'p1' }])) },
      lawLink: { count: vi.fn((_a: unknown) => Promise.resolve(3)) },
    };
    const finder = {
      scanWithRetry: vi.fn((_t: string, _p: string, o: { tally?: WriteTally }) => {
        // 찾기가 조문을 저장할 때마다 누산기에 더한다
        Object.assign(o.tally ?? {}, { created: 2, filled: 2, mentionsWritten: 1 });
        return Promise.resolve({ articles: 4, fresh: new Set(['n1', 'n2']), unregistered: [{ name: '상법', count: 1 }], retried: true });
      }),
    };
    const deps = prismaBackfillDeps(prisma as unknown as PrismaService, finder as unknown as LawLinksPolicyService);
    return { deps, prisma, finder };
  }

  it('회사는 만든 순서로, --tenant 면 그 회사만. 규정은 그 회사 것만 만든 순서로', async () => {
    const { deps, prisma } = setup();
    await deps.tenants();
    await deps.tenants(T1);
    expect(prisma.tenant.findMany.mock.calls.map((c) => c[0])).toEqual([
      { where: {}, select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      { where: { id: T1 }, select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
    ]);
    await deps.policies(T1);
    expect(prisma.policy.findMany).toHaveBeenCalledWith({ where: { tenantId: T1 }, select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  });

  it('근거가 빈 옛 추천 수는 이 회사 연결(ourLinks)에서 추천·pattern·근거 빔만', async () => {
    const { deps, prisma } = setup();
    expect(await deps.bareSuggestions(T1)).toBe(3);
    expect(prisma.lawLink.count).toHaveBeenCalledWith({
      where: ourLinks(T1, { confirmState: 'suggested', suggestSource: 'pattern', suggestDetail: { equals: Prisma.AnyNull } }),
    });
  });

  it('규정 훑기는 가져오기 뒤 찾기와 같은 함수(scanWithRetry)로 — 기다리는 동안 프로세스를 붙들고, 쓴 수는 받은 누산기에 쌓인다', async () => {
    const { deps, finder } = setup();
    const tally: WriteTally = { created: 0, filled: 0, mentionsWritten: 0 };
    expect(await deps.scanPolicy(T1, 'p1', tally)).toEqual({ articles: 4, unregistered: [{ name: '상법', count: 1 }], retried: true });
    expect(tally).toEqual({ created: 2, filled: 2, mentionsWritten: 1 });
    expect(finder.scanWithRetry).toHaveBeenCalledWith(T1, 'p1', { holdProcess: true, tally });
  });
});
