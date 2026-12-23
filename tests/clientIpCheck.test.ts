import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { MARK, SCRIPT, body, call, fakeServer, nginxLine, text } from './clientIpCheckHarness';

/**
 * 운영 점검 scripts/oracle/client-ip-check.sh 를 서버 없이 돌려 본다(T-188, 런북 7-12). 틀은 clientIpCheckHarness.ts 에 있다.
 * 1·2 줄·종합 한 줄과 로그를 못 읽을 때는 clientIpCheckVerdicts.test.ts 가 본다.
 */

const { at, file, stubs, run, e2e } = fakeServer();

describe('4) 표식 줄의 X-Forwarded-For 맨 오른쪽과 ssh 접속 주소 (T-188)', () => {
  const mark = (name: string, ssh: string, lines: string[]) => {
    const log = file(at(`web-${name}.log`), `${lines.join('\n')}\n`);
    return run('mark', { SSH_CONNECTION: `${ssh} 51234 10.0.0.5 22`, WEB_LOG: log }, stubs('mark', { sleep: 'exit 0' }), [MARK]).out;
  };

  it('맨 오른쪽이 ssh 접속 주소와 같으면 같다, 다르면 다르다 — 앞에 덧붙은 주소 수도 적는다', () => {
    expect(mark('same1', '203.0.113.7', [nginxLine('172.18.0.1', MARK, '203.0.113.7')])).toBe('같다(X-Forwarded-For 주소 1개)');
    expect(mark('same2', '203.0.113.7', [nginxLine('172.18.0.1', MARK, '198.51.100.1, 203.0.113.7')])).toBe('같다(X-Forwarded-For 주소 2개)');
    expect(mark('diff', '203.0.113.7', [nginxLine('172.18.0.1', MARK, '198.51.100.9')])).toBe('다르다(X-Forwarded-For 주소 1개)');
    expect(mark('mapped', '::ffff:203.0.113.7', [nginxLine('172.18.0.1', MARK, '::ffff:203.0.113.7')])).toBe('같다(X-Forwarded-For 주소 1개)');
  });

  it('표식 줄이 여럿이면 마지막 줄을 보고, 다른 줄은 보지 않는다', () => {
    const lines = [nginxLine('172.18.0.1', MARK, '198.51.100.9'), nginxLine('172.18.0.1', 'other', '198.51.100.9'), nginxLine('172.18.0.1', MARK, '203.0.113.7')];
    expect(mark('last', '203.0.113.7', lines)).toBe('같다(X-Forwarded-For 주소 1개)');
  });

  it("X-Forwarded-For 가 없으면 Caddy 를 거치지 않은 호출이라 '다르다'로 알린다", () => {
    expect(mark('noxff', '203.0.113.7', [nginxLine('172.18.0.1', MARK, '-')])).toBe('다르다(X-Forwarded-For 없음 — 표식 호출이 Caddy 를 거치지 않았다)');
  });

  it("표식 줄이 없거나 ssh 가 공인 IPv4 가 아닌 길로 들어왔으면 '다르다'가 아니라 판단 못 함이다", () => {
    expect(mark('nomark', '203.0.113.7', [nginxLine('172.18.0.1', 'other', '203.0.113.7')])).toMatch(/^판단 못 함 — web 로그에서 표식 줄을 찾지 못했다/);
    // 사설·tailnet(100.64.0.0/10) 대역은 양 끝까지 본다
    const privates = ['100.101.102.103', '192.168.0.10', '10.1.2.3', '172.20.0.4', '172.16.0.1', '172.31.255.254', '100.64.0.1', '100.127.255.254'];
    for (const ssh of privates) {
      expect(mark(`private-${ssh}`, ssh, [nginxLine('172.18.0.1', MARK, '203.0.113.7')]), ssh).toMatch(/^판단 못 함 — ssh 가 공인 IPv4 가 아닌 길/);
    }
    expect(mark('v6', '2001:db8::1', [nginxLine('172.18.0.1', MARK, '203.0.113.7')])).toMatch(/^판단 못 함 — ssh 가 IPv6/);
  });
});

describe('3) web 접근 로그의 모양 (T-188)', () => {
  it('앞단을 거친 줄·접속 주소 가짓수·주소가 둘 이상인 줄·앞단 없이 온 줄·형식을 읽지 못한 줄을 센다', () => {
    const lines = [
      nginxLine('172.18.0.1', 'ua', '203.0.113.7'),
      nginxLine('172.18.0.1', 'ua', '198.51.100.1, 203.0.113.8'),
      nginxLine('127.0.0.1', 'Wget', '-'),
      '172.18.0.1 - - [08/Dec/2026:09:00:00 +0000] "GET / HTTP/1.1" 200 1 "-" "ua" broken',
      '2026/12/08 09:00:00 [error] 29#29: *1 open() failed',
    ];
    const out = run('web-shape', { WEB_LOG: file(at('shape1.log'), `${lines.join('\n')}\n`) }, stubs('none', {})).out;
    expect(out).toContain('앞단을 거친 줄 2 — 접속 주소 가짓수 1(1 이 아니면 Caddy 말고 다른 길로도 web 에 들어온다), X-Forwarded-For 주소가 2개 이상인 줄 1');
    expect(out).toContain('앞단 없이 온 줄(컨테이너 헬스체크 등) 1, 형식을 읽지 못한 줄 1');
  });

  it('앞단을 거친 줄의 접속 주소가 둘이면 가짓수 2 다', () => {
    const lines = [nginxLine('172.18.0.1', 'ua', '203.0.113.7'), nginxLine('198.51.100.20', 'ua', '203.0.113.9')];
    const out = run('web-shape', { WEB_LOG: file(at('shape2.log'), `${lines.join('\n')}\n`) }, stubs('none', {})).out;
    expect(out).toContain('앞단을 거친 줄 2 — 접속 주소 가짓수 2(');
  });
});

describe('2) 앞단 설정 — 못 읽으면 0 이 아니라 읽지 못함 (T-188)', () => {
  it('Caddy 판·Caddyfile 줄 수·Funnel 이 켜진 줄 수를 적는다', () => {
    const caddyfile = file(at('Caddyfile'), 'example.com {\n  reverse_proxy 127.0.0.1:8080 {\n    header_up X-Real-IP {remote_host}\n  }\n}\n');
    const bin = stubs('front', {
      systemctl: 'echo active',
      caddy: 'echo "v2.7.6 h1:abc"',
      tailscale: 'printf "https://x.ts.net (Funnel on)\\n|-- / proxy http://127.0.0.1:8080\\n"',
    });
    const out = run('front', { CADDYFILE: caddyfile }, bin).out;
    expect(out).toContain('Caddy active, 판 v2.7.6');
    expect(out).toContain('Caddyfile 의 trusted_proxies 줄 0, header_up 줄 1');
    expect(out).toContain('Tailscale Funnel 이 켜진 줄 1');
  });

  it("Caddyfile 을 읽지 못하면 '읽지 못함', tailscale 이 없으면 그렇다고, funnel 상태를 못 읽으면 '읽지 못함'", () => {
    const missing = run('front', { CADDYFILE: at('no-such-Caddyfile') }, stubs('none', {})).out;
    expect(missing).toContain('Caddyfile 의 trusted_proxies 줄 읽지 못함, header_up 줄 읽지 못함');
    expect(missing).toContain('판 알 수 없음');
    expect(missing).toContain('Tailscale Funnel 이 켜진 줄 0(tailscale 없음)');
    const broken = run('front', { CADDYFILE: at('no-such-Caddyfile') }, stubs('ts-broken', { tailscale: 'exit 1' })).out;
    expect(broken).toContain('Tailscale Funnel 이 켜진 줄 읽지 못함');
  });
});

describe('판정 — source 하면 함수만 정의한다 (T-188)', () => {
  it('스크립트 문법이 맞고, source 해도 서버에 붙지 않는다', () => {
    expect(spawnSync('bash', ['-n', SCRIPT], { encoding: 'utf8' }).status).toBe(0);
    expect(call('true')).toBe('');
  });

  it("4 는 같다·다르다·판단 못 함을 나누고, '다르다'는 반영 전후 할 일을 함께 적는다", () => {
    expect(call('verdict4', '같다(X-Forwarded-For 주소 1개)')).toMatch(/^4: 맞음/);
    const diff = call('verdict4', '다르다(X-Forwarded-For 주소 1개)');
    expect(diff).toMatch(/^4: 확인 필요/);
    expect(diff).toContain('반영 전이면 반영을 멈추고, 반영 뒤면 그대로 두고 개발팀에 알린다');
    expect(call('verdict4', '판단 못 함 — web 로그에서 표식 줄을 찾지 못했다.')).toBe('4: 판단 못 함 — web 로그에서 표식 줄을 찾지 못했다.');
  });

  it('5 는 1 줄면 따로, 4 이상 줄면 같은 칸, 그 밖(2·3·0·늘어남)은 판단 못 함', () => {
    expect(call('verdict5', '99', '98')).toMatch(/^5: 따로 센다/);
    expect(call('verdict5', '99', '93')).toMatch(/^5: 같은 칸/);
    expect(call('verdict5', '99', '95')).toMatch(/^5: 같은 칸/);
    for (const [a, b] of [['99', '97'], ['99', '96'], ['97', '97'], ['95', '97']]) expect(call('verdict5', a, b), `${a}→${b}`).toMatch(/^5: 판단 못 함/);
  });

  // 반영 뒤 할 일이 '앞 판 패키지로 통째로 되돌린다'에서 'api 의 TRUST_PROXY 를 1 로 내린다'로 바뀌었다(재검토 D1). 먹힌다는
  // 위조 뒤 평범한 호출(셋째 값)이 앞 칸을 이을 때만이다 — api 가 다시 떠 칸이 비어도 늘기 때문이다(재검토 D2)
  it('6 은 이어서 줄면 먹히지 않고, 늘고 뒤 호출이 앞 칸을 이으면 먹힌다(반영 뒤면 TRUST_PROXY 를 1 로 내린다), 그대로면 판단 못 함', () => {
    expect(call('verdict6', '98', '97')).toMatch(/^6: 위조가 먹히지 않는다/);
    const spoofed = call('verdict6', '93', '99', '92');
    expect(spoofed).toMatch(/^6: 위조가 먹힌다/);
    expect(spoofed).toContain('반영 뒤면 api 의 TRUST_PROXY 를 1 로 내린다(런북 7-12)');
    expect(call('verdict6', '97', '97')).toMatch(/^6: 판단 못 함/);
  });

  it('응답 머리에서 남은 수를 꺼낸다 — HTTP/2 소문자·HTTP/1.1 대문자·CR 줄 끝, 없으면 빈 값', () => {
    const parse = (headers: string) =>
      spawnSync('bash', ['-c', 'source "$1"; remaining_of', 'client-ip-check-test', SCRIPT], { input: headers, env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' }).stdout.trim();
    expect(parse('HTTP/2 200\r\nx-ratelimit-limit: 100\r\nx-ratelimit-remaining: 97\r\nx-ratelimit-reset: 60\r\n\r\n')).toBe('97');
    expect(parse('HTTP/1.1 200 OK\r\nX-RateLimit-Remaining: 5\r\n\r\n')).toBe('5');
    expect(parse('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 60\r\n\r\n')).toBe('');
  });

  it('공개 주소 호출과 같은 IPv4 로 ssh 하고, 서버 안 호출에도 시간 제한을 둔다', () => {
    expect(text).toMatch(/remote\(\) \{ ssh -4 /);
    expect(body('local-hits')).toContain('curl -fsS -m 10 ');
  });
});

describe('처음부터 끝까지 — ssh·curl 을 흉내 내 반영 전·반영 뒤·위조가 먹히는 앞단을 돌린다 (T-188)', () => {
  it('반영 뒤(2단계)면 4 같다·5 따로 센다·6 먹히지 않는다', () => {
    const r = e2e('post');
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toContain('앞단 프록시 신뢰 단계: 2');
    expect(r.out).toContain('Caddyfile 의 trusted_proxies 줄 0, header_up 줄 0');
    expect(r.out).toContain('이 Mac 의 남은 수: 99 → 98');
    expect(r.out).toMatch(/4: 맞음[^\n]*\n5: 따로 센다[^\n]*\n6: 위조가 먹히지 않는다/);
  });

  it('반영 전(모두 호스트 쪽 주소 하나)이면 5 가 같은 칸이다', () => {
    const r = e2e('pre');
    expect(r.code).toBe(0);
    expect(r.out).toContain('이 Mac 의 남은 수: 99 → 93');
    expect(r.out).toMatch(/4: 맞음[^\n]*\n5: 같은 칸[^\n]*\n6: 위조가 먹히지 않는다/);
  });

  it('X-Forwarded-For 에 적은 주소로 새 칸이 생기면 6 이 먹힌다', () => {
    const r = e2e('spoofable');
    expect(r.code).toBe(0);
    expect(r.out).toContain('이 Mac 의 남은 수: 98 → 99');
    expect(r.out).toMatch(/6: 위조가 먹힌다/);
  });
});
