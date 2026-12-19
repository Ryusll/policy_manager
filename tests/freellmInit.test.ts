import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { buildConfig } from '../scripts/freellm/freellm-config.mjs';
import { enabledPlatforms, enforcePolicy, keepPlatforms, keyRows, listedWith, policyProblem, requester } from '../scripts/freellm/freellm-init.mjs';

/**
 * T-208 freellmapi 부팅 정책(scripts/freellm) — 허용 밖 제공사 키를 끈 뒤 키 목록을 다시 읽어 확인한다.
 * 목록 모양은 고정한 이미지(v0.16.23)에서 본 꼴이다: 배열, 행마다 platform(문자열)·enabled(불리언)·keyless 등.
 * 모르는 모양을 빈 목록으로 보면 아무것도 끄지 않은 채 확인을 통과한다(T-208 검토).
 */

const row = (platform: unknown, enabled: unknown, extra: Record<string, unknown> = {}) => ({
  id: 1,
  platform,
  enabled,
  keyless: false,
  label: 'veda',
  ...extra,
});

describe('키 목록 응답의 모양 (T-208 검토)', () => {
  it('배열이나 { keys: [] } 만 읽고, 모르는 모양이면 빈 목록으로 보지 않고 던진다 (T-208)', () => {
    expect(keyRows([row('google', true)])).toHaveLength(1);
    expect(keyRows({ keys: [row('groq', true)] })).toHaveLength(1);
    expect(keyRows([])).toEqual([]);
    for (const bad of [null, undefined, {}, { data: [] }, { keys: 'x' }, { keys: null }, 'ok', 3]) {
      expect(() => keyRows(bad), JSON.stringify(bad)).toThrow('키 목록 응답 모양을 알 수 없음');
    }
  });

  it('제공사 이름이 없는 행이 하나라도 있으면 던진다 (T-208)', () => {
    for (const bad of [[row('google', true), { enabled: true }], [null], [row('', true)], [row(3, true)]]) {
      expect(() => keyRows(bad), JSON.stringify(bad)).toThrow('키 목록에 제공사 이름이 없는 행이 있음');
    }
  });
});

describe('켜진 제공사 (T-208)', () => {
  it('enabled 가 false·0 인 행만 꺼진 것으로 보고 — 표시가 없으면 켜진 것 — 같은 제공사는 한 번만 든다 (T-208)', () => {
    const listed = [row('google', true), row('google', true), row('openrouter', false), row('kilo', 0), { platform: 'aihorde' }];
    expect(enabledPlatforms(listed)).toEqual(['google', 'aihorde']);
  });

  it('모르는 모양이면 던진다 — 끌 것이 없다고 보지 않는다 (T-208)', () => {
    expect(() => enabledPlatforms({ data: [row('openrouter', true)] })).toThrow('키 목록 응답 모양을 알 수 없음');
  });
});

describe('끈 뒤 다시 읽은 목록의 확인 (T-208 검토)', () => {
  const keep = ['google', 'groq'];

  it('허용 밖 제공사가 켜져 있으면 그 이름을 든다 — 키 없이 쓰는 제공사의 익명 행도 (T-208)', () => {
    const anon = row('aihorde', true, { keyless: true });
    expect(policyProblem([row('google', true), row('groq', true), anon], keep)).toBe('허용 밖 제공사 키가 아직 켜져 있음: aihorde');
    expect(policyProblem([row('google', true), row('openrouter', true), row('groq', true), row('kilo', true)], keep)).toBe(
      '허용 밖 제공사 키가 아직 켜져 있음: openrouter,kilo',
    );
  });

  it('넣은 키가 목록에 보이지 않으면 실패 — 목록을 제대로 읽지 못했거나 그 키가 빠졌다는 뜻이다 (T-208)', () => {
    expect(policyProblem([], ['google'])).toBe('넣은 키가 키 목록에 보이지 않음: google — 키 목록을 제대로 읽었는지 본다');
    expect(policyProblem([row('google', true)], keep)).toContain('보이지 않음: groq');
  });

  it('허용 밖이 모두 꺼졌고 넣은 키가 보이면 통과 — 넣은 키가 꺼져 있는 것은 문제로 보지 않는다 (T-208)', () => {
    const listed = [row('google', true), row('groq', false), row('openrouter', false), row('aihorde', false, { keyless: true })];
    expect(policyProblem(listed, keep)).toBeNull();
    expect(policyProblem([], [])).toBeNull();
  });

  it('허용 밖이 켜져 있으면 넣은 키가 없다는 것보다 먼저 알린다 (T-208)', () => {
    expect(policyProblem([row('openrouter', true)], ['google'])).toBe('허용 밖 제공사 키가 아직 켜져 있음: openrouter');
  });

  it('모르는 모양이면 던진다 (T-208)', () => {
    expect(() => policyProblem({ keys: null }, keep)).toThrow('키 목록 응답 모양을 알 수 없음');
  });
});

describe('켤 제공사와 선언적 설정 (T-208)', () => {
  it('허용 목록 가운데 키를 넣은 곳만 켠다 — 기본 허용은 google,groq (T-208)', () => {
    expect(keepPlatforms({ FREELLMAPI_GOOGLE_KEY: 'g' })).toEqual(['google']);
    expect(keepPlatforms({ FREELLMAPI_GOOGLE_KEY: 'g', FREELLMAPI_GROQ_KEY: ' q ' })).toEqual(['google', 'groq']);
    expect(keepPlatforms({ FREELLMAPI_GOOGLE_KEY: 'g', FREELLMAPI_GROQ_KEY: 'q', FREELLMAPI_ALLOWED_PLATFORMS: ' groq ' })).toEqual(['groq']);
    expect(keepPlatforms({ FREELLMAPI_GOOGLE_KEY: '  ' })).toEqual([]);
    // 허용 목록을 넓혀도 키를 넣을 수 있는 곳은 google·groq 뿐이다
    expect(keepPlatforms({ FREELLMAPI_ALLOWED_PLATFORMS: 'openrouter', FREELLMAPI_GOOGLE_KEY: 'g' })).toEqual([]);
  });

  it('설정에는 허용 제공사 키와 관리자 계정만 — 빈 키·다른 제공사 키는 넣지 않는다 (T-208)', () => {
    const env = { FREELLMAPI_GOOGLE_KEY: ' g ', FREELLMAPI_GROQ_KEY: '', OPENROUTER_API_KEY: 'x', FREELLMAPI_ADMIN_PASSWORD: 'pw' };
    expect(buildConfig(env)).toEqual({
      keys: [{ platform: 'google', key: 'g', label: 'veda' }],
      admin: { email: 'admin@veda.example', password: 'pw' },
    });
    expect(buildConfig({})).toEqual({ keys: [] });
  });
});

describe('넣은 키가 목록에 늦게 보일 때 (T-208 마지막 검토)', () => {
  const lists = (...ls: unknown[]) => {
    let i = 0;
    return () => Promise.resolve(ls[Math.min(i++, ls.length - 1)]);
  };

  it('키 반영이 ping 보다 늦으면 보일 때까지 기다렸다가 그 목록을 쓴다 (T-208)', async () => {
    const waits: number[] = [];
    const listed = await listedWith(lists([], [row('aihorde', true)], [row('google', true), row('aihorde', true)]), ['google'], {
      waitMs: 5,
      sleepImpl: (ms: number) => Promise.resolve(void waits.push(ms)),
    });
    expect(enabledPlatforms(listed)).toEqual(['google', 'aihorde']);
    expect(waits).toEqual([5, 5]);
  });

  it('끝내 보이지 않으면 마지막 목록을 돌려주고, 정책 확인이 실패로 알린다 — 질문은 멈춘다 (T-208)', async () => {
    const listed = await listedWith(lists([row('aihorde', false)]), ['google'], { tries: 3, waitMs: 0, sleepImpl: () => Promise.resolve() });
    expect(policyProblem(listed, ['google'])).toContain('넣은 키가 키 목록에 보이지 않음: google');
  });

  it('기다리는 동안에도 모르는 목록 모양이면 바로 실패한다 (T-208)', async () => {
    await expect(listedWith(lists({ data: [] }), ['google'], { sleepImpl: () => Promise.resolve() })).rejects.toThrow('키 목록 응답 모양을 알 수 없음');
  });
});

describe('허용 밖 키는 기다리기 전에 끈다 (T-208 검토)', () => {
  /** 관리 API 흉내 — 키 목록은 lists 차례대로, 끄기(PATCH)는 그 제공사를 꺼진 행으로 바꾼다. 부른 차례를 ops 에 남긴다 */
  function admin(lists: ReturnType<typeof row>[][]) {
    const ops: string[] = [];
    const off = new Set<string>();
    let i = 0;
    const call = (path: string, o: { method?: string } = {}) => {
      if (o.method === 'PATCH') {
        const p = decodeURIComponent(path.split('/').pop() ?? '');
        off.add(p);
        ops.push(`끔 ${p}`);
        return Promise.resolve(null);
      }
      ops.push('목록');
      const l = lists[Math.min(i++, lists.length - 1)];
      return Promise.resolve(l.map((k) => (off.has(String(k.platform)) ? { ...k, enabled: false } : k)));
    };
    return { call, ops };
  }

  it('--recheck 에 넣은 키가 늦게 보여도 허용 밖 키는 기다리기 전에 끄고, 기다린 뒤 새로 보인 것도 끈다 (T-208)', async () => {
    const { call, ops } = admin([
      [row('aihorde', true)],
      [row('aihorde', true), row('google', true), row('openrouter', true)],
    ]);
    const wait = (read: () => Promise<unknown>) => {
      ops.push('기다림');
      return read();
    };
    const problem = await enforcePolicy(call, ['google'], { wait, log: () => undefined });
    expect(ops).toEqual(['목록', '끔 aihorde', '기다림', '목록', '끔 openrouter', '목록']);
    expect(problem).toBeNull();
  });

  it('끈 뒤에도 허용 밖이 켜져 있으면 그 까닭을 돌려준다 — 통합 키를 쓰지 않는다 (T-208)', async () => {
    const stuck = [row('google', true), row('aihorde', true)];
    const call = (_path: string, o: { method?: string } = {}) => Promise.resolve(o.method === 'PATCH' ? null : stuck);
    const problem = await enforcePolicy(call, ['google'], { wait: (read: () => Promise<unknown>) => read(), log: () => undefined });
    expect(problem).toContain('허용 밖 제공사 키가 아직 켜져 있음: aihorde');
  });
});

describe('관리 API 응답 처리 (T-208 S11 마지막 검토)', () => {
  /** 가짜 관리 API 를 띄워 base 주소를 넘긴다 — 끝나면 붙은 연결까지 닫는다 */
  const withServer = async (handler: RequestListener, f: (base: string) => Promise<void>) => {
    const srv = createServer(handler);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      await f(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`);
    } finally {
      srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    }
  };
  const failOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e);

  it('JSON 이 아닌 응답은 본문 없이 알린다 — 통합 키·세션이 오류 문구로 로그에 남지 않게 (T-208)', async () => {
    await withServer((_q, s) => {
      s.writeHead(200, { 'content-type': 'text/plain' });
      s.end('sk-abcdef0123456789abcdef0123456789');
    }, async (base) => {
      const err = await failOf(requester(base).call('/api/settings/api-key'));
      expect(err?.message).toBe('GET /api/settings/api-key → JSON 이 아닌 응답(HTTP 200)');
    });
    // JSON 이면 그대로 읽는다
    await withServer((_q, s) => s.end(JSON.stringify({ apiKey: 'k' })), async (base) => {
      expect(await requester(base).call('/api/settings/api-key')).toEqual({ apiKey: 'k' });
    });
  });

  it('헤더 뒤에 본문을 한 바이트씩 흘려도 상한에서 끊는다 — 재점검과 키 파일 지우기가 멈추지 않게 (T-208)', async () => {
    await withServer((_q, s) => {
      s.writeHead(200, { 'content-type': 'application/json' });
      const t = setInterval(() => s.write(' '), 50);
      s.on('close', () => clearInterval(t));
    }, async (base) => {
      const started = Date.now();
      const err = await failOf(requester(base, 300).call('/api/keys'));
      expect(err).toBeInstanceOf(Error);
      expect(Date.now() - started).toBeLessThan(3000);
    });
  });

  it('ping 이 응답을 붙잡으면 뜨기를 기다리는 기한에서 실패로 알린다 (T-208)', async () => {
    await withServer(() => undefined, async (base) => {
      const started = Date.now();
      const err = await failOf(requester(base, 200).waitReady(300));
      expect(err?.message).toBe('freellmapi 가 3분 안에 뜨지 않음');
      expect(Date.now() - started).toBeLessThan(5000);
    });
  });
});
