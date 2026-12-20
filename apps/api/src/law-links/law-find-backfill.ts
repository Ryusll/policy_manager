import { Prisma } from '@prisma/client';
import type { PrismaService } from '../common/prisma/prisma.service';
import { mergeUnregistered, type UnregisteredLaw } from './law-citation-unregistered';
import type { WriteTally } from './law-find.types';
import type { LawLinksPolicyService } from './law-links-policy.service';
import { ourLinks } from './our-links';

/**
 * 배포 뒤 기존 조문 일괄 찾기(T-249) — 회사와 규정을 하나씩 차례로 돌며 규정 전체 찾기와 같은 규칙으로 훑고, 회사마다 한 줄·끝에 합계
 * 한 줄을 찍는다. 의존성을 받아 DB·Nest 없이도 돈다(시험이 가짜를 넣는다). 진입점은 `law-find-backfill.cli.ts`.
 *
 * 훑기는 추천 연결과 법령 언급을 쓰고 근거가 빈 옛 추천의 근거를 채울 뿐이다 — 알림·개정 후보를 만드는 쓰기는 찾기 길에 없다. 한 규정이
 * 실패해도 다음 규정·다음 회사로 간다(잠금 때문이면 찾기 서비스가 잠시 뒤 한 번 더 훑는다). 회사·규정 목록이나 남은 수를 읽지 못하면 DB 가
 * 내려간 것이라 거기서 멈춘다 — 다시 돌리면 이미 쓴 것은 건너뛴다. 회사 경계를 넘어 읽는 것은 회사 목록뿐이고, 나머지는 회사 id 를 건다.
 */

export const BACKFILL_TAG = '[law-find-backfill]';
/** 규정이 이보다 많은 회사는 이만큼 훑을 때마다 한 줄 — 오래 걸리는 회사가 멈춘 것인지 알 수 있게 */
export const PROGRESS_EVERY = 50;
const REASON_MAX = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BackfillArgs {
  tenant?: string;
}

/** 아는 인자만 받는다 — `--tenant <회사 id>` 하나. 모르는 토큰·빠진 값·`--tenant=…` 꼴·uuid 가 아닌 값·두 번 적기는 거부한다 */
export function parseBackfillArgs(argv: string[]): BackfillArgs {
  let tenant: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a !== '--tenant') throw new Error(`알 수 없는 인자: ${a} — 받는 것은 --tenant <회사 id> 뿐입니다.`);
    if (tenant !== undefined) throw new Error('--tenant 는 한 번만 적으세요.');
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) throw new Error('--tenant 뒤에 값을 적으세요.');
    // 회사 id 오타가 '회사 0곳'으로 조용히 지나가지 않게
    if (!UUID.test(v)) throw new Error(`--tenant 뒤에는 회사 id(uuid)를 적으세요: ${v}`);
    tenant = v;
    i += 1;
  }
  return { tenant };
}

/** 끝까지 훑은 규정 하나의 결과. 쓴 수(새 추천·쓴 언급·채움)는 여기가 아니라 넘긴 누산기에 쌓인다 — 실패한 규정도 쓴 것이 있다 */
export interface PolicyScanTotals {
  articles: number;
  unregistered: UnregisteredLaw[];
  /** 잠금에 막혀 잠시 뒤 다시 훑어 끝냈다 */
  retried: boolean;
}

export interface BackfillDeps {
  /** 훑을 회사 — 만든 순서. `only` 를 주면 그 회사만(없으면 빈 목록) */
  tenants(only?: string): Promise<{ id: string }[]>;
  /** 회사의 규정 — 만든 순서 */
  policies(tenantId: string): Promise<{ id: string }[]>;
  /** 조문을 저장할 때마다 `tally` 에 이번에 실제로 쓴 것만 더한다(다시 돌리면 0) — 다시 훑은 시도·던진 시도가 쓴 것까지 */
  scanPolicy(tenantId: string, policyId: string, tally: WriteTally): Promise<PolicyScanTotals>;
  /** 근거가 빈 옛 추천(추천 상태·pattern) 수 — 이번 훑기로 채우지 못하고 남은 것(하나씩 보고 확정한다) */
  bareSuggestions(tenantId: string): Promise<number>;
}

interface Totals {
  policies: number;
  articles: number;
  created: number;
  mentions: number;
  filled: number;
  bare: number;
  retried: number;
  failed: number;
}
const emptyTotals = (): Totals => ({ policies: 0, articles: 0, created: 0, mentions: 0, filled: 0, bare: 0, retried: 0, failed: 0 });

/**
 * 실패 까닭 한 줄 — 마지막 줄만(Prisma 오류는 앞줄이 호출 위치이고 끝줄이 까닭이다), 주소(URL·IP·host:port)는 가리고 200자까지.
 * 회사 id·규정 id 는 부르는 쪽이 붙인다
 */
export function reasonOf(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const line =
    raw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .pop() ?? '';
  const code = err instanceof Prisma.PrismaClientKnownRequestError ? `[${err.code}] ` : '';
  const masked = line
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<주소>')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '<주소>')
    .replace(/\b[\w.-]+:\d{2,5}\b/g, '<주소>');
  return `${code}${masked || '까닭을 알 수 없는 오류'}`.slice(0, REASON_MAX);
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}초`;

/** 회사 줄과 합계 줄이 같은 꼴 — 0 이 아닐 때만 붙는 칸은 뒤에 */
function countsText(t: Totals, names: string): string {
  return (
    `규정 ${t.policies}개 · 조문 ${t.articles}개 · 새 추천 ${t.created}건 · 쓴 언급 ${t.mentions}건 · 근거를 채운 옛 추천 ${t.filled}건 · ${names}` +
    (t.bare ? ` · 근거가 빈 옛 추천 ${t.bare}` : '') +
    (t.retried ? ` · 다시 훑은 규정 ${t.retried}` : '') +
    (t.failed ? ` · 실패한 규정 ${t.failed}` : '')
  );
}

async function backfillTenant(deps: BackfillDeps, tenantId: string, print: (line: string) => void, now: () => number) {
  const started = now();
  const t = emptyTotals();
  const unregistered: UnregisteredLaw[][] = [];
  const policies = await deps.policies(tenantId);
  for (const [i, { id: policyId }] of policies.entries()) {
    t.policies += 1;
    const wrote: WriteTally = { created: 0, filled: 0, mentionsWritten: 0 };
    try {
      const r = await deps.scanPolicy(tenantId, policyId, wrote);
      t.articles += r.articles;
      if (r.retried) t.retried += 1;
      unregistered.push(r.unregistered);
    } catch (err) {
      t.failed += 1;
      print(`  실패: 회사 ${tenantId} 규정 ${policyId} — ${reasonOf(err)}`);
    }
    // 조문마다 따로 저장하니 실패한 규정도 막히기 전에 쓴 것이 남아 있다 — 쓴 수는 센다(조문 수는 끝까지 훑은 규정만)
    t.created += wrote.created;
    t.mentions += wrote.mentionsWritten;
    t.filled += wrote.filled;
    const done = i + 1;
    if (policies.length > PROGRESS_EVERY && done % PROGRESS_EVERY === 0 && done < policies.length) {
      print(`  진행: 회사 ${tenantId} 규정 ${done}/${policies.length}개 · ${seconds(now() - started)}`);
    }
  }
  t.bare = await deps.bareSuggestions(tenantId);
  const names = mergeUnregistered(unregistered);
  print(`  회사 ${tenantId}: ${countsText(t, `등록되지 않은 법령 이름 ${names.length}개`)} · ${seconds(now() - started)}`);
  return { totals: t, names };
}

/** 회사를 만든 순서로 하나씩. 종료 코드를 돌려준다 — 모든 규정을 훑었으면 0, 없는 회사이거나 실패한 규정이 하나라도 있으면 1 */
export async function runBackfill(deps: BackfillDeps, args: BackfillArgs, print: (line: string) => void, now: () => number = Date.now): Promise<number> {
  const started = now();
  const tenants = await deps.tenants(args.tenant);
  if (args.tenant && !tenants.length) {
    print(`${BACKFILL_TAG} 회사 ${args.tenant} 를 찾을 수 없습니다 — 회사 id 를 확인하세요(아무것도 훑지 않았습니다).`);
    return 1;
  }
  print(`${BACKFILL_TAG} 시작 ${new Date(started).toISOString()} — 회사 ${tenants.length}곳${args.tenant ? '(--tenant)' : ''}`);
  const total = emptyTotals();
  const names: UnregisteredLaw[][] = [];
  for (const { id } of tenants) {
    const r = await backfillTenant(deps, id, print, now);
    for (const key of Object.keys(total) as (keyof Totals)[]) total[key] += r.totals[key];
    names.push(r.names);
  }
  // 법령 이름은 회사를 합쳐 서로 다른 것만 센다 — 등록할 법령을 고르는 수다(회사 줄을 더한 값과 다를 수 있다)
  const distinct = `등록되지 않은 법령 이름 ${mergeUnregistered(names).length}개(회사를 합쳐 서로 다른 이름)`;
  print(
    `${BACKFILL_TAG} 합계 — 회사 ${tenants.length}곳 · ${countsText(total, distinct)} · 걸린 시간 ${seconds(now() - started)} — ` +
      (total.failed
        ? `실패한 규정이 ${total.failed}개 있습니다. 위 '실패:' 줄의 회사만 --tenant 로 다시 돌리세요(이미 쓴 것은 다시 쓰지 않습니다).`
        : '다시 돌리면 새 추천·쓴 언급·채움이 0건이어야 합니다.'),
  );
  return total.failed ? 1 : 0;
}

/** 실제 DB 와 찾기 서비스 — CLI 가 쓴다. 회사·규정은 만든 순서(같으면 id 순)로 늘 같은 차례다 */
export function prismaBackfillDeps(prisma: Pick<PrismaService, 'tenant' | 'policy' | 'lawLink'>, finder: Pick<LawLinksPolicyService, 'scanWithRetry'>): BackfillDeps {
  return {
    tenants: (only) => prisma.tenant.findMany({ where: only ? { id: only } : {}, select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    policies: (tenantId) => prisma.policy.findMany({ where: { tenantId }, select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    scanPolicy: async (tenantId, policyId, tally) => {
      // CLI 에는 잠금 뒤 기다리는 타이머 말고 프로세스를 붙드는 것이 없을 수 있다
      const r = await finder.scanWithRetry(tenantId, policyId, { holdProcess: true, tally });
      return { articles: r.articles, unregistered: r.unregistered, retried: r.retried };
    },
    bareSuggestions: (tenantId) =>
      prisma.lawLink.count({ where: ourLinks(tenantId, { confirmState: 'suggested', suggestSource: 'pattern', suggestDetail: { equals: Prisma.AnyNull } }) }),
  };
}
