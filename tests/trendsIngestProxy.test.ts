import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REGULATORY_RUN_TIMEOUT_MS, regulatoryAdminApi } from '../apps/web/src/api/regulatoryAdmin';

/*
 * 지금 수집·회사별 맞추기 요청이 웹 프록시에서 먼저 끊기지 않는다(T-243, SRS LAW-31) — 통합 관리자가 누른 요청은 일이 끝나야
 * 답하고, 화면은 10분까지 기다린다. 웹 컨테이너의 nginx 가 그보다 먼저 끊으면(다른 API 는 120초) 화면이 결과를 받지 못한다.
 *
 * nginx.conf 의 그 자리는 작업을 합칠 때 넣는다. 그래서 서버 쪽 작업(수집·검토 항목)이 함께 들어온 트리에서만 돈다 — 화면 작업만
 * 있는 트리에서는 건너뛴다. 합친 트리에서 실제로 도는지(건너뛴 것이 0건인지) 확인할 것.
 */
const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../apps/web/src/api/client', () => ({ default: http }));

const ROOT = join(__dirname, '..');
const INTEGRATED = ['regulatory-collect.ts', 'regulatory.dto.ts'].every((file) => existsSync(join(ROOT, 'apps/api/src/regulatory', file)));
const conf = readFileSync(join(ROOT, 'apps/web/nginx.conf'), 'utf8');

type Location = { kind: string; name: string; body: string };
/** nginx.conf 의 `location [=|^~|~|~*] 이름 { … }` — 이 파일의 location 은 안에 중괄호를 겹치지 않는다 */
const locations: Location[] = [...conf.matchAll(/\blocation\s+(?:(=|\^~|~\*?)\s+)?(\S+)\s*\{([^}]*)\}/g)].map((m) => ({ kind: m[1] ?? '', name: m[2], body: m[3] }));

/**
 * nginx 가 그 경로에 고르는 자리 — 딱 맞는 것(=)이 먼저다. 없으면 가장 긴 앞머리 자리를 기억해 두고, 그 자리가 `^~` 가 아니면
 * 정규식 자리를 적힌 순서로 본다. 맞는 정규식이 없으면 기억해 둔 앞머리 자리로 간다
 */
function chosen(path: string): Location | undefined {
  const exact = locations.find((l) => l.kind === '=' && l.name === path);
  if (exact) return exact;
  const prefix = locations.filter((l) => (l.kind === '' || l.kind === '^~') && path.startsWith(l.name)).sort((a, b) => b.name.length - a.name.length)[0];
  if (prefix?.kind === '^~') return prefix;
  return locations.find((l) => l.kind.startsWith('~') && new RegExp(l.name, l.kind === '~*' ? 'i' : '').test(path)) ?? prefix;
}
const readTimeoutMs = (location: Location | undefined) => Number(location?.body.match(/proxy_read_timeout\s+(\d+)s;/)?.[1]) * 1000;

const PATHS = ['/api/platform-admin/regulatory/run', '/api/platform-admin/regulatory/match'];

describe.skipIf(!INTEGRATED)('수집·맞추기 요청의 프록시 대기 시간 (T-243)', () => {
  it('화면이 실제로 부르는 두 경로는 따로 둔 자리에 걸리고, 다른 API 는 그대로 /api/ 자리로 간다', async () => {
    http.post.mockResolvedValue({ data: {} });
    await regulatoryAdminApi.run();
    await regulatoryAdminApi.match();
    const called = http.post.mock.calls.map((call) => `/api${String(call[0])}`);
    expect(called).toEqual(PATHS);
    for (const path of called) expect(chosen(path)?.name, path).not.toBe('/api/');
    // 다른 경로까지 길게 기다리지 않는다
    for (const other of ['/api/platform-admin/regulatory/runs', '/api/platform-admin/regulatory/status', '/api/platform-admin/regulatory/run/1', '/api/regulatory/items']) {
      expect(chosen(other)?.name, other).toBe('/api/');
    }
  });

  it('그 자리는 화면이 기다리는 시간(10분)보다 오래 기다린다 — 화면이 먼저 "계속되고 있을 수 있다"고 알린다', () => {
    expect(REGULATORY_RUN_TIMEOUT_MS).toBe(10 * 60_000);
    for (const path of PATHS) expect(readTimeoutMs(chosen(path)), path).toBeGreaterThan(REGULATORY_RUN_TIMEOUT_MS);
  });

  it('그 자리는 같은 경로의 API 로 넘긴다 — 주소 끝이 어긋나면 404 가 된다', () => {
    for (const path of PATHS) {
      const target = chosen(path)?.body.match(/proxy_pass\s+(\S+);/)?.[1];
      // 주소 없이 넘기면 요청 경로 그대로 간다. 주소를 적었다면 그 경로와 같아야 한다
      expect(['http://api:3000', `http://api:3000${path}`], path).toContain(target);
    }
  });

  it('나머지 API 의 대기 시간은 그대로다', () => {
    expect(readTimeoutMs(chosen('/api/regulatory/items'))).toBe(120_000);
  });
});
