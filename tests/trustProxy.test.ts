import 'reflect-metadata';
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import express from 'express';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { Controller, Get, Module } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { applyTrustProxy, MAX_TRUST_PROXY_HOPS, TRUST_PROXY_LOG_LABEL, trustProxyHops } from '../apps/api/src/common/config/trust-proxy';

/**
 * 요청 횟수 제한을 실제 사용자 IP 로 (T-188).
 *
 * 운영 경로의 X-Forwarded-For(전제): 앞단 Caddy 가 사용자 주소를 적고, web(nginx)이 자기가 본 접속 주소를 덧붙인다.
 * nginx 가 보는 주소는 호스트 쪽 주소 하나라 모든 사용자에게 같다고 본다 — 서버에서 맞는지는 런북 7-12 점검(client-ip-check.sh
 * 의 3~5)으로 확인한다. 주소는 문서용 예시 대역(RFC 5737)과 docker 브리지 대역이다.
 */
const ROOT = join(__dirname, '..');
const HOST_SIDE = '172.18.0.1';
const USER_A = '203.0.113.7';
const USER_B = '198.51.100.9';
const prodChain = (user: string) => `${user}, ${HOST_SIDE}`;

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const baseOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

describe('TRUST_PROXY 를 앞단 단계 수로 읽는다 (T-188)', () => {
  it('비었거나 0·false 면 믿지 않고, 1·true 는 한 단계, 2~5 는 그 수', () => {
    expect([undefined, '', ' ', '0', 'false'].map((v) => trustProxyHops(v))).toEqual([0, 0, 0, 0, 0]);
    expect(['1', 'true', ' 1 '].map((v) => trustProxyHops(v))).toEqual([1, 1, 1]);
    expect(['2', '3', '4', '5'].map((v) => trustProxyHops(v))).toEqual([2, 3, 4, 5]);
  });

  it('모르는 값은 조용히 끄지 않고 기동을 멈춘다 — 예전에는 2 를 넣어도 신뢰가 꺼졌다', () => {
    for (const bad of ['6', '9', '10', '02', '-1', '1.5', 'abc', 'TRUE', 'yes', '2 hops']) {
      expect(() => trustProxyHops(bad), bad).toThrow(/TRUST_PROXY/);
    }
  });

  it('상한은 MAX_TRUST_PROXY_HOPS 하나로 정한다 — 두 자리 수도 같은 비교로 거른다', () => {
    expect(trustProxyHops(String(MAX_TRUST_PROXY_HOPS))).toBe(MAX_TRUST_PROXY_HOPS);
    for (const over of [MAX_TRUST_PROXY_HOPS + 1, 10, 12, 99]) {
      expect(() => trustProxyHops(String(over)), String(over)).toThrow(new RegExp(`0~${MAX_TRUST_PROXY_HOPS}`));
    }
  });
});

/** 받은 요청의 req.ip 를 돌려주는 express 앱 — main.ts 와 같은 applyTrustProxy 로 단계를 건다 */
async function ipServer(hops: number): Promise<string> {
  const app = express();
  applyTrustProxy(app, hops);
  app.get('/ip', (req, res) => {
    res.json({ ip: req.ip });
  });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  closers.push(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  return baseOf(server);
}

async function ipOf(base: string, xff: string): Promise<string> {
  const res = await fetch(`${base}/ip`, { headers: { 'x-forwarded-for': xff } });
  return ((await res.json()) as { ip: string }).ip;
}

describe('앞단 단계 수에 따라 req.ip 가 갈린다 (T-188)', () => {
  it('운영 경로에서 1단계만 믿으면 모든 사용자가 호스트 쪽 주소 하나로 보인다 — 운영 compose 가 1 이던 때의 꼴', async () => {
    const base = await ipServer(1);
    expect(await ipOf(base, prodChain(USER_A))).toBe(HOST_SIDE);
    expect(await ipOf(base, prodChain(USER_B))).toBe(HOST_SIDE);
  });

  it('2단계를 믿으면 사용자마다 자기 주소이고, 사용자가 앞에 적어 보낸 주소는 고르지 않는다', async () => {
    const base = await ipServer(2);
    expect(await ipOf(base, prodChain(USER_A))).toBe(USER_A);
    expect(await ipOf(base, prodChain(USER_B))).toBe(USER_B);
    // 앞단이 사용자가 보낸 X-Forwarded-For 뒤에 덧붙이는 경우에도 위조한 맨 앞 값은 넘어가지 않는다
    expect(await ipOf(base, `${USER_B}, ${prodChain(USER_A)}`)).toBe(USER_A);
  });

  it('개발 경로(web 하나)는 1단계가 맞고, 0 이면 X-Forwarded-For 를 보지 않는다', async () => {
    expect(await ipOf(await ipServer(1), USER_A)).toBe(USER_A);
    expect(await ipOf(await ipServer(0), USER_A)).toMatch(/127\.0\.0\.1$/);
  });
});

// tests/tsconfig 는 데코레이터 문법을 Nest 꼴(experimentalDecorators)로 옮기지 않아 손으로 붙인다
class PingController {
  ping() {
    return { ok: true };
  }
}
Controller()(PingController);
Get('ping')(PingController.prototype, 'ping', Object.getOwnPropertyDescriptor(PingController.prototype, 'ping')!);

/** app.module.ts 와 같은 전역 ThrottlerGuard — 한도만 2 로 줄였다 */
class ThrottleProbeModule {}
Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 2 }])],
  controllers: [PingController],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})(ThrottleProbeModule);

async function throttledServer(hops: number): Promise<string> {
  const app = await NestFactory.create(ThrottleProbeModule, { logger: false, forceCloseConnections: true });
  applyTrustProxy(app.getHttpAdapter().getInstance(), hops);
  await app.listen(0, '127.0.0.1');
  closers.push(() => app.close());
  return baseOf(app.getHttpServer() as Server);
}

async function ping(base: string, user: string) {
  const res = await fetch(`${base}/ping`, { headers: { 'x-forwarded-for': prodChain(user) } });
  return { status: res.status, remaining: res.headers.get('x-ratelimit-remaining') };
}

describe('요청 횟수 제한은 사용자 IP 마다 따로 센다 (T-188)', () => {
  it('운영 경로를 2단계로 믿으면 한도를 넘긴 사용자만 429 이고 다른 사용자는 자기 한도로 통과한다', async () => {
    const base = await throttledServer(2);
    expect(await ping(base, USER_A)).toEqual({ status: 200, remaining: '1' });
    expect(await ping(base, USER_A)).toEqual({ status: 200, remaining: '0' });
    expect((await ping(base, USER_A)).status).toBe(429);
    expect(await ping(base, USER_B)).toEqual({ status: 200, remaining: '1' });
  });

  it('1단계만 믿으면 한 사용자가 한도를 다 쓰면 다른 사용자도 429 — 운영 compose 가 1 이던 때의 꼴', async () => {
    const base = await throttledServer(1);
    await ping(base, USER_A);
    await ping(base, USER_A);
    expect((await ping(base, USER_B)).status).toBe(429);
  });
});

/** compose 파일의 api 서비스 환경에서 값 하나를 읽는다(YAML 해석기 없이 — api 블록 안의 `키: "값"` 줄) */
function apiEnv(file: string, key: string): string | undefined {
  const text = readFileSync(join(ROOT, file), 'utf8');
  const block = text.split(/\n {2}(?=[a-z][\w-]*:\n)/).find((part) => part.startsWith('api:\n'));
  return block?.match(new RegExp(`\\n {6}${key}: "?([^"\\n]*)"?\\n`))?.[1];
}

/** nginx.conf 에서 `location … { … }` 블록을 중괄호 짝으로 잘라 낸다 */
function locationBlocks(conf: string): string[] {
  const blocks: string[] = [];
  for (const m of conf.matchAll(/\blocation\b[^{]*\{/g)) {
    let depth = 0;
    for (let i = m.index + m[0].length - 1; i < conf.length; i += 1) {
      if (conf[i] === '{') depth += 1;
      if (conf[i] === '}' && --depth === 0) {
        blocks.push(conf.slice(m.index, i + 1));
        break;
      }
    }
  }
  return blocks;
}

describe('nginx 가 X-Forwarded-For 에 자기가 본 주소를 덧붙인다 — 운영 2단계의 전제 (T-188)', () => {
  it('proxy_pass 가 있는 location 마다 $proxy_add_x_forwarded_for 한 줄이고, real_ip 로 주소를 바꾸지 않는다', () => {
    const conf = readFileSync(join(ROOT, 'apps/web/nginx.conf'), 'utf8');
    // 넘기는 곳의 이름(api·upstream·변수)과 상관없이 proxy_pass 가 있는 location 을 모두 본다. location 밖이나 겹친 location 의
    // proxy_pass 는 수가 맞지 않아 걸린다
    const toUpstream = locationBlocks(conf).filter((b) => /\bproxy_pass\b/.test(b));
    expect(toUpstream).toHaveLength((conf.match(/\bproxy_pass\b/g) ?? []).length);
    expect(toUpstream.filter((b) => /proxy_pass\s+http:\/\/api[:/]/.test(b)).length).toBeGreaterThanOrEqual(2);
    for (const block of toUpstream) {
      expect(block.match(/proxy_set_header\s+X-Forwarded-For\s/gi) ?? [], block.split('\n')[0]).toHaveLength(1);
      expect(block, block.split('\n')[0]).toMatch(/proxy_set_header\s+X-Forwarded-For\s+\$proxy_add_x_forwarded_for;/);
    }
    expect(conf).not.toMatch(/real_ip_header|set_real_ip_from|real_ip_recursive/);
  });
});

describe('main.ts 가 같은 함수로 단계를 건다 (T-188)', () => {
  it('모듈을 띄우기 전에 TRUST_PROXY 를 읽고(모르는 값이면 멈춤), 만든 앱에 그 단계를 건다', () => {
    const main = readFileSync(join(ROOT, 'apps/api/src/main.ts'), 'utf8');
    const read = main.indexOf('trustProxyHops(process.env.TRUST_PROXY)');
    const create = main.indexOf('NestFactory.create(');
    const apply = main.indexOf('applyTrustProxy(app.getHttpAdapter().getInstance(), proxyHops)');
    expect(read).toBeGreaterThan(-1);
    expect(read).toBeLessThan(create);
    expect(apply).toBeGreaterThan(create);
    expect(main).not.toMatch(/trust proxy/);
  });

  it('기동 로그의 머리 글자를 운영 점검 스크립트와 함께 쓴다 — 한쪽만 바꾸면 반영 뒤 점검 1 이 "없음"이 된다', () => {
    const main = readFileSync(join(ROOT, 'apps/api/src/main.ts'), 'utf8');
    const script = readFileSync(join(ROOT, 'scripts/oracle/client-ip-check.sh'), 'utf8');
    expect(main).toContain('console.log(`${TRUST_PROXY_LOG_LABEL}: ${proxyHops}`)');
    expect(script).toContain(`grep -a '${TRUST_PROXY_LOG_LABEL}'`);
  });
});

describe('compose 의 TRUST_PROXY 가 앞단 경로와 맞는다 (T-188)', () => {
  it('운영은 사용자 → 호스트 Caddy → web → api 라 2, 개발은 브라우저 → web → api 라 1', () => {
    expect(apiEnv('docker-compose.oracle.yml', 'TRUST_PROXY')).toBe('2');
    expect(apiEnv('docker-compose.yml', 'TRUST_PROXY')).toBe('1');
    expect(trustProxyHops(apiEnv('docker-compose.oracle.yml', 'TRUST_PROXY'))).toBe(2);
  });
});
