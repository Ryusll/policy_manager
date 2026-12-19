import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MARK, SCRIPT, call, fakeServer, nginxLine, text } from './clientIpCheckHarness';

/**
 * client-ip-check.sh 재검토(D2~D11) 반영분 (T-188, 런북 7-12) — 1·2 줄과 종합 한 줄, 5·6 의 새 갈래, 로그를 못 읽을 때,
 * 이 Mac 쪽 사정(점프 호스트·나가는 주소 여럿·프록시 설정). 틀은 clientIpCheckHarness.ts 에 있다.
 */

const { at, file, stubs, run, e2e } = fakeServer();
const lastLine = (out: string) => out.trim().split('\n').pop() ?? '';

describe('판정 — 1·2 줄과 5·6 의 새 갈래 (T-188)', () => {
  it('1 은 단계 줄이 없으면 반영 전, 2 면 반영 뒤, 다른 수면 확인 필요', () => {
    expect(call('verdict1', '')).toMatch(/^1: 없음 — /);
    expect(call('verdict1', '앞단 프록시 신뢰 단계: 2')).toMatch(/^1: 2 — /);
    expect(call('verdict1', '앞단 프록시 신뢰 단계: 1')).toBe('1: 확인 필요 — api 가 믿는 앞단 단계가 1이다(운영은 2)');
    expect(call('verdict1', '앞단 프록시 신뢰 단계: 12')).toMatch(/^1: 확인 필요/);
  });

  it('2 는 Caddy 가 돌고 trusted_proxies·header_up·Funnel 이 0 일 때만 맞음 — 못 읽었거나 10 이면 확인 필요', () => {
    const front = (caddy: string, trusted: string, header: string, funnel: string) =>
      `Caddy ${caddy}, 판 v2.7.6\nCaddyfile 의 trusted_proxies 줄 ${trusted}, header_up 줄 ${header}\nTailscale Funnel 이 켜진 줄 ${funnel}`;
    expect(call('verdict2', front('active', '0', '0', '0'))).toMatch(/^2: 맞음/);
    expect(call('verdict2', front('active', '0', '0', '0(tailscale 없음)'))).toMatch(/^2: 맞음/);
    const off = [
      front('inactive', '0', '0', '0'), front('알 수 없음', '0', '0', '0'), front('active', '1', '0', '0'), front('active', '0', '1', '0'),
      front('active', '0', '0', '1'), front('active', '0', '0', '10'), front('active', '읽지 못함', '읽지 못함', '0'), front('active', '0', '0', '읽지 못함'),
    ];
    for (const f of off) expect(call('verdict2', f), f).toMatch(/^2: 확인 필요/);
  });

  it('5 는 늘면 늘었다고 적고(음수 없이), 따로·같은 칸에 반영 전후 할 일을 붙이고, 나간 주소가 여럿이면 판단 못 함', () => {
    const up = call('verdict5', '95', '97');
    expect(up).toMatch(/^5: 판단 못 함 — 남은 수가 늘었다/);
    expect(up).not.toContain('-2');
    expect(call('verdict5', '99', '98')).toContain('반영 전이면');
    const same = call('verdict5', '99', '93');
    expect(same).toContain('(TRUST_PROXY 가 앞단보다 적다)');
    expect(same).toContain('반영 뒤면');
    expect(call('verdict5', '99', '98', '2')).toMatch(/^5: 판단 못 함 — Caddy 가 본 이 Mac 의 주소가 호출마다 달랐다\(2가지\. /);
    for (const ways of ['1', '0']) expect(call('verdict5', '99', '98', ways), ways).toMatch(/^5: 따로 센다/);
  });

  it('6 은 위조 칸이 새로 생기고 뒤 호출이 앞 칸을 이어야 먹힌다 — api 가 다시 떠 칸이 비었거나 나간 주소가 여럿이면 판단 못 함', () => {
    expect(call('verdict6', '98', '99', '97', '1')).toMatch(/^6: 위조가 먹힌다/);
    expect(call('verdict6', '98', '99', '98', '1')).toMatch(/^6: 판단 못 함 — 위조 뒤 호출이 앞 칸을 잇지 않았다/);
    expect(call('verdict6', '98', '99', '97', '2')).toMatch(/^6: 판단 못 함 — Caddy 가 본 이 Mac 의 주소가 호출마다 달랐다/);
    expect(call('verdict6', '98', '97', '96', '1')).toMatch(/^6: 위조가 먹히지 않는다/);
  });

  it("4 의 '다르다'는 X-Forwarded-For 가 없으면 Caddy 를 거치지 않은 길이고, 주소가 다르면 다른 망에서 한 번 더 돌려 본다 (T-188 최종 검토)", () => {
    const noxff = call('verdict4', '다르다(X-Forwarded-For 없음 — 표식 호출이 Caddy 를 거치지 않았다)');
    expect(noxff).toContain('(Caddy 를 거치지 않는 길)');
    expect(noxff).not.toContain('다른 망');
    expect(call('verdict4', '다르다(X-Forwarded-For 주소 1개)')).toContain('휴대폰 테더링 등 다른 망에서 한 번 더 돌려 본다');
  });

  it('6 은 위조 값이 X-Forwarded-For 맨 오른쪽인 표식 줄이 있으면 남은 수와 상관없이 먹힌다 — 반영 전 api 는 그 값을 보지 않는다 (T-188)', () => {
    const passed = /^6: 위조가 먹힌다 — 앞단이 사용자가 보낸 X-Forwarded-For 를 넘긴다\(위조 값이 맨 오른쪽인 표식 줄 1개\)/;
    expect(call('verdict6', '98', '97', '96', '1', '1')).toMatch(passed);
    expect(call('verdict6', '98', '97', '96', '2', '1')).toMatch(passed);
    expect(call('verdict6', '98', '97', '96', '1', '0')).toMatch(/^6: 위조가 먹히지 않는다/);
  });
});

describe('종합 한 줄 — 1 로 반영 전후를 가른다 (T-188)', () => {
  const V = {
    pre: '1: 없음 — x', post: '1: 2 — x', odd: '1: 확인 필요 — x', ok2: '2: 맞음 — x', bad2: '2: 확인 필요 — x',
    ok4: '4: 맞음 — x', bad4: '4: 확인 필요 — x', na4: '4: 판단 못 함 — x', sep5: '5: 따로 센다 — x', same5: '5: 같은 칸 — x',
    na5: '5: 판단 못 함 — x', no6: '6: 위조가 먹히지 않는다 — x', yes6: '6: 위조가 먹힌다 — x', na6: '6: 판단 못 함 — x',
  };
  it('반영 뒤 위조 먹힘 > 판단 못 함 > 전제와 다름 > 끝 — 반영 전 6 은 참고(먹히면 다시, 판단 못 함은 넘어감)', () => {
    const cases: [string[], RegExp][] = [
      [[V.odd, V.ok2, V.ok4, V.sep5, V.no6], /^종합: 확인 필요/],
      [[V.post, V.bad2, V.na4, V.same5, V.yes6], /^종합: api 의 TRUST_PROXY 를 1 로 내린다/],
      [[V.post, V.ok2, V.na4, V.sep5, V.no6], /^종합: 다시 돌린다/],
      [[V.post, V.ok2, V.ok4, V.na5, V.no6], /^종합: 다시 돌린다/],
      [[V.post, V.ok2, V.ok4, V.sep5, V.na6], /^종합: 다시 돌린다/],
      [[V.post, V.bad2, V.ok4, V.na5, V.no6], /^종합: 다시 돌린다/],
      [[V.post, V.bad2, V.ok4, V.sep5, V.no6], /^종합: 그대로 두고 개발팀에 알린다/],
      [[V.post, V.ok2, V.bad4, V.sep5, V.no6], /^종합: 그대로 두고 개발팀에 알린다/],
      [[V.post, V.ok2, V.ok4, V.same5, V.no6], /^종합: 그대로 두고 개발팀에 알린다/],
      [[V.post, V.ok2, V.ok4, V.sep5, V.no6], /^종합: 끝/],
      [[V.pre, V.ok2, V.ok4, V.same5, V.yes6], /^종합: 다시 돌린다/],
      [[V.pre, V.ok2, V.na4, V.same5, V.no6], /^종합: 다시 돌린다/],
      [[V.pre, V.ok2, V.ok4, V.sep5, V.no6], /^종합: 반영을 멈춘다 — .*T-188 을 뺀 판/],
      [[V.pre, V.bad2, V.ok4, V.same5, V.no6], /^종합: 반영을 멈춘다/],
      [[V.pre, V.ok2, V.bad4, V.same5, V.no6], /^종합: 반영을 멈춘다/],
      [[V.pre, V.ok2, V.ok4, V.same5, V.na6], /^종합: 반영해도 된다/],
      [[V.pre, V.ok2, V.ok4, V.same5, V.no6], /^종합: 반영해도 된다/],
    ];
    for (const [v, want] of cases) expect(call('verdict_all', ...v), v.join(' | ')).toMatch(want);
  });

  it('단계가 2 보다 많은 api·앞단이 넘긴 위조 값·반영 전 2 다름·반영 전 4 만 다름 (T-188 최종 검토)', () => {
    const more = '1: 확인 필요 — api 가 믿는 앞단 단계가 3이다(운영은 2)';
    const less = '1: 확인 필요 — api 가 믿는 앞단 단계가 1이다(운영은 2)';
    const pass6 = '6: 위조가 먹힌다 — 앞단이 사용자가 보낸 X-Forwarded-For 를 넘긴다(위조 값이 맨 오른쪽인 표식 줄 1개). x';
    const diff4 = '4: 확인 필요 — 다르다(X-Forwarded-For 주소 1개). x';
    const noxff4 = '4: 확인 필요 — 다르다(X-Forwarded-For 없음 — x). x';
    const cases: [string[], RegExp][] = [
      [[more, V.ok2, V.ok4, V.sep5, V.yes6], /^종합: api 의 TRUST_PROXY 를 1 로 내린다/],
      [[less, V.ok2, V.ok4, V.same5, V.yes6], /^종합: 확인 필요/],
      [[more, V.ok2, V.ok4, V.sep5, V.no6], /^종합: 확인 필요/],
      [[V.post, V.ok2, V.ok4, V.sep5, pass6], /^종합: api 의 TRUST_PROXY 를 1 로 내린다/],
      [[V.pre, V.ok2, V.ok4, V.same5, pass6], /^종합: 반영을 멈춘다 — .*T-188 을 뺀 판/],
      [[V.pre, V.ok2, V.na4, V.na5, pass6], /^종합: 반영을 멈춘다/],
      [[V.pre, V.bad2, V.na4, V.same5, V.no6], /^종합: 반영을 멈춘다/],
      [[V.post, V.bad2, V.na4, V.sep5, V.no6], /^종합: 다시 돌린다/],
      [[V.pre, V.ok2, diff4, V.same5, V.no6], /^종합: 다른 망에서 한 번 더 돌린다 — .*그래도 다르면 반영을 멈춘다/],
      [[V.pre, V.ok2, diff4, V.sep5, V.no6], /^종합: 반영을 멈춘다/],
      [[V.pre, V.ok2, noxff4, V.same5, V.no6], /^종합: 반영을 멈춘다/],
      [[V.post, V.ok2, diff4, V.sep5, V.no6], /^종합: 그대로 두고 개발팀에 알린다/],
    ];
    for (const [v, want] of cases) expect(call('verdict_all', ...v), v.join(' | ')).toMatch(want);
    // 다시 돌린다가 세 번 이어지면 — 반영 전은 T-188 을 뺀 판, 반영 뒤는 판을 그대로 둔다
    expect(call('verdict_all', V.pre, V.ok2, V.na4, V.same5, V.no6)).toContain('세 번 이어지면 T-188 을 뺀 판으로 내고(대장 T-187)');
    expect(call('verdict_all', V.post, V.ok2, V.na4, V.sep5, V.no6)).toContain('세 번 이어지면 판은 그대로 두고 결과를 개발팀에 넘긴다');
  });
});

describe('source 와 실행 — 부르는 셸을 바꾸지 않고, 이 Mac 의 프록시 설정을 쓰지 않는다 (T-188)', () => {
  it('source 해도 부르는 셸에 set -u·pipefail 을 걸지 않고, 실행할 때만 건다', () => {
    const r = spawnSync('bash', ['-c', 'source "$1"; echo "flags=$-"; [[ -o pipefail ]] && echo pipefail-on || echo pipefail-off', 'x', SCRIPT], {
      env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8',
    });
    expect(r.stdout).toContain('pipefail-off');
    expect(r.stdout).toMatch(/^flags=[^u\n]*$/m);
    expect(text).toMatch(/\|\| return 0\nset -uo pipefail\n/);
  });

  it("공개 주소 호출은 ~/.curlrc(-q 맨 앞)와 프록시 환경 변수(--noproxy '*')를 쓰지 않는다", () => {
    expect(text.match(/curl -q -4 --noproxy '\*' -sS /g) ?? []).toHaveLength(2);
    expect(text).not.toMatch(/curl -4 /);
  });
});

describe('로그를 못 읽으면 빈 결과가 아니라 실패·판단 못 함이다 (T-188)', () => {
  it('compose logs 가 실패하면 1)·3)·4)·나간 주소 세기 본문이 3 으로 끝난다 — 예전에는 0줄·없음·표식 줄 없음으로 지나갔다', () => {
    const log = file(at('any.log'), `${nginxLine('172.18.0.1', MARK, '203.0.113.7')}\n`);
    const env = { COMPOSE_FAIL: 'logs', WEB_LOG: log, API_LOG: log, SSH_CONNECTION: '203.0.113.7 51234 10.0.0.5 22' };
    const bin = stubs('mark', { sleep: 'exit 0' });
    for (const name of ['api-log', 'web-shape', 'mark', 'mark-ways']) expect(run(name, env, bin, [MARK]).code, name).toBe(3);
  });

  it('앞단을 거친 줄이 없으면 3) 은 판단 못 함이고, 앞단 없이 온 줄의 바깥 주소 가짓수와 접근 로그가 아닌 줄을 센다', () => {
    const lines = [nginxLine('127.0.0.1', 'Wget', '-'), nginxLine('172.18.0.1', 'curl', '-'), '2026/12/08 09:00:00 [notice] 1#1: start worker'];
    const out = run('web-shape', { WEB_LOG: file(at('direct.log'), `${lines.join('\n')}\n`) }, stubs('none', {})).out;
    expect(out).toContain('앞단을 거친 줄 0 — 판단 못 함');
    expect(out).toContain('앞단 없이 온 줄의 127.0.0.1 밖 접속 주소 가짓수 1(');
    expect(out).toContain('접근 로그가 아닌 줄 1');
  });

  it("표식 뒤에 X-Forwarded-For 칸이 없는 형식이면 4) 는 다른 칸을 주소로 읽지 않고 판단 못 함이다", () => {
    const mark = (name: string, line: string) =>
      run('mark', { SSH_CONNECTION: '203.0.113.7 51234 10.0.0.5 22', WEB_LOG: file(at(`fmt-${name}.log`), `${line}\n`) }, stubs('mark', { sleep: 'exit 0' }), [MARK]).out;
    const combined = `172.18.0.1 - - [08/Dec/2026:09:00:00 +0000] "GET /api/health HTTP/1.1" 200 15 "-" "${MARK}"`;
    expect(mark('combined', combined)).toMatch(/^판단 못 함 — web 로그 형식을 읽지 못했다/);
    expect(mark('extra', `${nginxLine('172.18.0.1', MARK, '203.0.113.7')} 0.003`)).toMatch(/^판단 못 함 — web 로그 형식을 읽지 못했다/);
  });

  it('표식 줄 세기가 숫자 둘을 내지 않으면(서버 셸이 인사말을 찍는 등) 빈 값으로 판정하지 않고 멈춘다', () => {
    const r = e2e('post', { env: { FAKE_SSH_NOISE: 'mark-ways' } });
    expect(r.code).toBe(1);
    expect(r.err).toContain('멈춤: web 로그의 표식 줄을 세지 못했습니다.');
    expect(r.out).not.toContain('== 결과');
  });

  it('web(nginx) 설정은 접근 로그 형식을 바꾸지 않는다 — 4)·나간 주소 세기가 기본 main 형식을 읽는다', () => {
    const conf = readFileSync(join(__dirname, '..', 'apps/web/nginx.conf'), 'utf8');
    expect(conf).not.toMatch(/^\s*(log_format|access_log)\b/m);
  });
});

describe('처음부터 끝까지 — 종합 줄과 이 Mac 쪽 사정 (T-188)', () => {
  it('반영 뒤 바른 앞단은 1 이 2·2 맞음이고 종합은 끝, 반영 전은 1 없음이고 반영해도 된다', () => {
    const post = e2e('post');
    expect(post.code).toBe(0);
    expect(post.out).toMatch(/\n1: 2 — [^\n]*\n2: 맞음[^\n]*\n4: 맞음/);
    expect(lastLine(post.out)).toMatch(/^종합: 끝/);
    expect(post.out).toContain('Caddy 가 본 표식 호출의 주소 가짓수: 1(');
    expect(post.out).toContain('위조 값이 맨 오른쪽인 표식 줄: 0(');
    const pre = e2e('pre');
    expect(pre.code).toBe(0);
    expect(pre.out).toMatch(/\n1: 없음 — /);
    expect(lastLine(pre.out)).toMatch(/^종합: 반영해도 된다/);
  });

  it('반영 뒤 위조가 먹히면 다른 줄이 무엇이든 종합은 TRUST_PROXY 를 1 로 내린다 — X-Forwarded-For 를 달지 않는 앞단 포함', () => {
    expect(lastLine(e2e('spoofable').out)).toMatch(/^종합: api 의 TRUST_PROXY 를 1 로 내린다/);
    const r = e2e('noxff-spoof');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\n4: 확인 필요 — 다르다\(X-Forwarded-For 없음/);
    expect(r.out).toMatch(/\n5: 같은 칸/);
    expect(r.out).toMatch(/\n6: 위조가 먹힌다/);
    expect(lastLine(r.out)).toMatch(/^종합: api 의 TRUST_PROXY 를 1 로 내린다/);
  });

  it('앞단이 위조 값을 맨 오른쪽에 그대로 넘기면 그 줄을 따로 센다 — 주소 가짓수에는 넣지 않는다(넣으면 먹힌다가 판단 못 함에 가려진다)', () => {
    const r = e2e('spoofable', { env: { FAKE_XFF_SPOOF: '192.0.2.1' } });
    expect(r.out).toContain('Caddy 가 본 표식 호출의 주소 가짓수: 1(');
    expect(r.out).toContain('위조 값이 맨 오른쪽인 표식 줄: 1(');
    expect(r.out).toMatch(/\n6: 위조가 먹힌다 — 앞단이 사용자가 보낸 X-Forwarded-For 를 넘긴다/);
    expect(lastLine(r.out)).toMatch(/^종합: api 의 TRUST_PROXY 를 1 로 내린다/);
  });

  it('반영 전에도 앞단이 위조 값을 넘긴 줄이 있으면 종합은 반영을 멈춘다 — 남은 수로는 먹히지 않는다로 보여도 (T-188 최종 검토)', () => {
    const r = e2e('pre', { env: { FAKE_XFF_SPOOF: '192.0.2.1' } });
    expect(r.code).toBe(0);
    expect(r.out).toContain('이 Mac 의 남은 수: 93 → 92(위조) → 91');
    expect(r.out).toMatch(/\n6: 위조가 먹힌다 — 앞단이 사용자가 보낸/);
    expect(lastLine(r.out)).toMatch(/^종합: 반영을 멈춘다 — .*T-188 을 뺀 판/);
  });

  it('반영 전 https 만 다른 회선으로 나가 4 만 다르면 종합은 다른 망에서 한 번 더 돌린다 (T-188 최종 검토)', () => {
    const r = e2e('pre', { env: { FAKE_EGRESS: '203.0.113.8' } });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\n4: 확인 필요 — 다르다\(X-Forwarded-For 주소 1개\)/);
    expect(lastLine(r.out)).toMatch(/^종합: 다른 망에서 한 번 더 돌린다/);
  });

  it('api 단계가 2 보다 많고 위조가 먹히면 종합은 TRUST_PROXY 를 1 로 내린다 (T-188 최종 검토)', () => {
    const r = e2e('spoofable', { apiLog: '앞단 프록시 신뢰 단계: 3\n' });
    expect(r.out).toMatch(/\n1: 확인 필요 — api 가 믿는 앞단 단계가 3이다/);
    expect(lastLine(r.out)).toMatch(/^종합: api 의 TRUST_PROXY 를 1 로 내린다/);
  });

  it('위조 호출 앞에서 api 가 다시 떠 칸이 비면 먹힌다가 아니라 판단 못 함이고, 종합은 다시 돌린다', () => {
    const r = e2e('post', { env: { FAKE_RESET_AT: '8' } });
    expect(r.code).toBe(0);
    expect(r.out).toContain('이 Mac 의 남은 수: 98 → 99(위조) → 98');
    expect(r.out).toMatch(/\n6: 판단 못 함 — 위조 뒤 호출이 앞 칸을 잇지 않았다/);
    expect(lastLine(r.out)).toMatch(/^종합: 다시 돌린다/);
  });

  it('Caddy 가 본 이 Mac 의 주소가 호출마다 다르면 5·6 은 판단 못 함이다', () => {
    const r = e2e('post', { env: { FAKE_EGRESS: '203.0.113.7 203.0.113.8' } });
    expect(r.code).toBe(0);
    expect(r.out).toContain('Caddy 가 본 표식 호출의 주소 가짓수: 2(');
    expect(r.out).toMatch(/\n5: 판단 못 함 — Caddy 가 본 이 Mac 의 주소가 호출마다 달랐다\(2가지\. /);
    expect(r.out).toMatch(/\n6: 판단 못 함 — Caddy 가 본 이 Mac 의 주소가 호출마다 달랐다/);
    expect(lastLine(r.out)).toMatch(/^종합: 다시 돌린다/);
  });

  it('ssh 가 점프 호스트(ProxyJump·ProxyCommand)를 거치면 4 는 판단 못 함이다', () => {
    for (const g of ['proxyjump bastion.server.example', 'proxycommand ssh -W %h:%p bastion.server.example']) {
      const r = e2e('post', { env: { FAKE_SSH_G: g } });
      expect(r.code, g).toBe(0);
      expect(r.out, g).toMatch(/\n4: 판단 못 함 — ssh 가 점프 호스트/);
      expect(lastLine(r.out), g).toMatch(/^종합: 다시 돌린다/);
    }
  });

  it('api 단계가 2 도 없음도 아니면 종합은 확인 필요다', () => {
    const r = e2e('post', { apiLog: '앞단 프록시 신뢰 단계: 1\n' });
    expect(r.out).toMatch(/\n1: 확인 필요 — api 가 믿는 앞단 단계가 1이다/);
    expect(lastLine(r.out)).toMatch(/^종합: 확인 필요/);
  });

  it('로그·설정·서버 안 호출이 실패하면 빈 결과로 지나가지 않고 멈춘다', () => {
    const logs = e2e('post', { env: { COMPOSE_FAIL: 'logs' } });
    expect(logs.code).toBe(1);
    expect(logs.err).toContain('멈춤: api 컨테이너 로그를 읽지 못했습니다');
    const local = e2e('post', { env: { FAKE_LOCAL_FAIL: '1' } });
    expect(local.code).toBe(1);
    expect(local.err).toContain('멈춤: 서버 안에서 web 을 부르지 못했습니다.');
    const noEnv = e2e('post', { envOracle: null });
    expect(noEnv.code).toBe(1);
    expect(noEnv.err).toContain('멈춤: 서버 .env.oracle 에서 PUBLIC_URL 을 읽지 못했습니다.');
  });
});
