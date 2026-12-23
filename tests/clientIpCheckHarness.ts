import { afterAll, beforeAll, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 운영 점검 scripts/oracle/client-ip-check.sh 를 서버 없이 돌리는 틀(T-188, 런북 7-12) — tests/clientIpCheck*.test.ts 가 함께 쓴다.
 * 서버로 보내는 본문(`# client-ip-check: <이름>` 이 붙은 heredoc)은 가짜 서버 홈에서 그대로 돌리고, compose·caddy·tailscale·sleep 은
 * 흉내 낸다. 판정 함수는 스크립트를 source 해서 부른다 — source 하면 함수만 정의하고 서버에 붙지 않는다.
 * 주소는 문서용 예시 대역(RFC 5737)·사설 대역·tailnet 대역이다. bash 는 PATH 의 /bin/bash 라 macOS 에서는 3.2 로 돈다.
 */

export const SCRIPT = join(__dirname, '..', 'scripts/oracle/client-ip-check.sh');
export const text = readFileSync(SCRIPT, 'utf8');
export const MARK = 'veda-ip-check-1700000000-42';

/** 서버로 보내는 본문 하나 */
export function body(name: string): string {
  const m = new RegExp(`<<'EOS'[^\\n]*\\n(# client-ip-check: ${name}\\n[\\s\\S]*?)\\nEOS\\n`).exec(text);
  if (!m) throw new Error(`본문 ${name} 이 스크립트에 없다`);
  return m[1];
}

/** nginx:alpine 기본 'main' 형식 — 끝 칸이 받은 X-Forwarded-For */
export const nginxLine = (remote: string, ua: string, xff: string) =>
  `${remote} - - [08/Dec/2026:09:00:00 +0000] "GET /api/health HTTP/1.1" 200 15 "-" "${ua}" "${xff}"`;

/** 판정 함수 하나를 source 해서 부른다 — 표준 오류는 비어 있어야 한다 */
export function call(fn: string, ...args: string[]): string {
  const r = spawnSync('bash', ['-c', `source "$1"; shift; ${fn} "$@"`, 'client-ip-check-test', SCRIPT, ...args], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 20_000 });
  expect(r.stderr, fn).toBe('');
  return r.stdout.trim();
}

/** compose 흉내 — 스크립트가 부르는 인자 그대로만 받는다(인자가 바뀌면 2 로 끝나 시험이 깨진다). COMPOSE_FAIL=ps|logs 면 그 동작이 1 로 끝난다 */
const COMPOSE = [
  '#!/usr/bin/env bash',
  'case "$1" in (ps|logs) [ "${COMPOSE_FAIL:-}" = "$1" ] && exit 1 ;; esac',
  'case "$*" in',
  "  ('ps --status running -q api'|'ps --status running -q web') echo cid ;;",
  "  ('logs --no-log-prefix api') cat \"$API_LOG\" ;;",
  "  ('logs --no-log-prefix --tail 2000 web'|'logs --no-log-prefix --since 10m web') cat \"$WEB_LOG\" ;;",
  '  (*) echo "compose 흉내: 모르는 인자 $*" >&2; exit 2 ;;',
  'esac',
  '',
].join('\n');

/**
 * ssh 흉내 — 명령을 가짜 서버 홈에서 그대로 돌린다. -G 는 진짜처럼 서버 이름이 든 설정을 찍는다(FAKE_SSH_G 줄을 더한다).
 * FAKE_SSH_NOISE 에 본문 이름을 적으면 그 본문을 돌리기 전에 서버 셸이 인사말을 찍은 것처럼 한 줄을 먼저 낸다
 */
const SSH = [
  'while [ $# -gt 0 ]; do case "$1" in (-4) shift ;; (-i|-o) shift 2 ;;',
  "  (-G) printf 'user ubuntu\\nhostname server.example\\nproxyusefdpass no\\n%s\\n' \"${FAKE_SSH_G:-}\"; exit 0 ;; (*) break ;; esac; done",
  'shift',
  'export HOME="$FAKE_HOME" SSH_CONNECTION="203.0.113.7 51234 10.0.0.5 22"',
  '[ -z "${FAKE_SSH_NOISE:-}" ] && exec bash -c "$*"',
  'in=$(cat); case "$in" in (*"# client-ip-check: $FAKE_SSH_NOISE"*) echo \'Welcome to Ubuntu\' ;; esac',
  'printf \'%s\\n\' "$in" | bash -c "$*"',
].join('\n');

/**
 * curl 흉내 — api 의 요청 횟수 칸을 파일로 세고(FAKE_MODE 파일이 호출 종류 → 칸 이름을 정한다), 부를 때마다 web 접근 로그에
 * nginx 형식 줄을 남긴다. 공개 주소 호출은 -q 가 맨 앞이고 --noproxy '*' 가 있어야 한다(아니면 2). 공개 호출의 X-Forwarded-For 는
 * Caddy 가 본 주소 — FAKE_EGRESS 에 여럿을 적으면 호출마다 돌려 쓰고 칸 'mac' 도 주소마다 따로 센다. FAKE_RESET_AT 번째 호출 앞에서
 * api 가 다시 뜬 것처럼 칸을 비우고, 서버 안 호출은 FAKE_LOCAL_FAIL 번째 하나만 실패한다(뒤 호출이 성공해도 멈추는지 본다).
 */
const CURL = [
  "ua=''; hdr=''; url=''; noproxy=''; first=${1:-}",
  'while [ $# -gt 0 ]; do case "$1" in (-A) ua=$2; shift 2 ;; (-H) hdr=$2; shift 2 ;; (--noproxy) noproxy=$2; shift 2 ;;',
  '  (-m|-o|-D) shift 2 ;; (-*) shift ;; (*) url=$1; shift ;; esac; done',
  'case "$url" in (http://127.0.0.1:*) kind=local ;; (*) case "$hdr" in (X-Forwarded-For:*) kind=spoof ;; (*) kind=public ;; esac ;; esac',
  "if [ \"$kind\" != local ] && { [ \"$first\" != -q ] || [ \"$noproxy\" != '*' ]; }; then echo 'curl 흉내: -q·--noproxy 없음' >&2; exit 2; fi",
  'calls=$(($(cat "$FAKE_STATE/calls" 2>/dev/null || echo 0) + 1)); echo "$calls" > "$FAKE_STATE/calls"',
  '[ "$calls" = "${FAKE_RESET_AT:-}" ] && rm -f "$FAKE_STATE"/b-*',
  'if [ "$kind" = local ]; then',
  '  loc=$(($(cat "$FAKE_STATE/loc" 2>/dev/null || echo 0) + 1)); echo "$loc" > "$FAKE_STATE/loc"',
  '  [ "$loc" = "${FAKE_LOCAL_FAIL:-}" ] && exit 7; xff=-',
  'else',
  '  pub=$(($(cat "$FAKE_STATE/pub" 2>/dev/null || echo 0) + 1)); echo "$pub" > "$FAKE_STATE/pub"',
  '  set -- ${FAKE_EGRESS:-203.0.113.7}; shift $(( (pub - 1) % $# )); egress=$1',
  '  if [ "$kind" = spoof ]; then xff=${FAKE_XFF_SPOOF-$egress}; else xff=${FAKE_XFF_PUBLIC-$egress}; fi',
  'fi',
  'key=$(sed -n "s/^$kind=//p" "$FAKE_MODE"); [ "$key" = mac ] && key="mac-$egress"',
  'n=$(cat "$FAKE_STATE/b-$key" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$FAKE_STATE/b-$key"',
  'printf \'172.18.0.1 - - [08/Dec/2026:09:00:00 +0000] "GET /api/health HTTP/1.1" 200 15 "-" "%s" "%s"\\n\' "${ua:-curl}" "$xff" >> "$WEB_LOG"',
  '[ "$kind" = local ] && exit 0',
  'printf \'HTTP/2 200\\r\\nx-ratelimit-limit: 100\\r\\nx-ratelimit-remaining: %s\\r\\n\\r\\n\' "$((100 - n))"',
].join('\n');

/** 앞단 꼴 — 호출 종류별 칸. pre 는 모두 호스트 쪽 주소 하나, post 는 이 Mac 만 따로, spoofable 은 위조 주소로 새 칸,
 * noxff-spoof 는 X-Forwarded-For 를 달지 않는 앞단(공개 호출 '-', 위조 값은 그대로 넘어간다)에 2단계를 믿는 api 다 */
const KEYS = {
  pre: 'public=host\nlocal=host\nspoof=host',
  post: 'public=mac\nlocal=host\nspoof=mac',
  spoofable: 'public=mac\nlocal=host\nspoof=spoof',
  'noxff-spoof': 'public=host\nlocal=host\nspoof=spoof',
};
export type Mode = keyof typeof KEYS;
export interface E2EOptions {
  /** FAKE_RESET_AT·FAKE_EGRESS·FAKE_LOCAL_FAIL(몇 번째 서버 안 호출)·FAKE_SSH_G·FAKE_SSH_NOISE·FAKE_XFF_PUBLIC·FAKE_XFF_SPOOF·COMPOSE_FAIL */
  env?: Record<string, string>;
  /** api 기동 로그 — 기본은 pre 면 빈 파일, 그 밖은 2단계 줄 */
  apiLog?: string;
  /** 서버 .env.oracle — null 이면 지운다 */
  envOracle?: string | null;
}
/** 출력에 나오면 안 되는 주소·호스트 이름 — 공인 주소, 서버·점프 호스트 이름, 서버 쪽 사설 주소(ssh 접속·docker 다리) */
const LEAK = /203\.0\.113|192\.0\.2\.|198\.51\.100|veda\.example|server\.example|10\.0\.0\.5|172\.18\./;

/** 파일마다 가짜 서버 홈 하나 — beforeAll 에서 만들고 afterAll 에서 지운다 */
export function fakeServer() {
  let home = '';
  const at = (...parts: string[]) => join(home, ...parts);
  const file = (path: string, content: string, exec = false) => {
    writeFileSync(path, content);
    if (exec) chmodSync(path, 0o755);
    return path;
  };
  /** 명령 흉내 — 이름별 본문을 담은 디렉터리를 PATH 맨 앞에 둔다 */
  const stubs = (name: string, cmds: Record<string, string>) => {
    const dir = at(`bin-${name}`);
    mkdirSync(dir, { recursive: true });
    for (const [cmd, script] of Object.entries(cmds)) file(join(dir, cmd), `#!/bin/sh\n${script}\n`, true);
    return dir;
  };
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'client-ip-check-'));
    mkdirSync(at('policy_manager/scripts/oracle'), { recursive: true });
    file(at('policy_manager/scripts/oracle/compose.sh'), COMPOSE);
  });
  afterAll(() => {
    if (home) rmSync(home, { recursive: true, force: true });
  });

  /** 서버로 보내는 본문 하나를 가짜 서버 홈에서 돌린다 */
  const run = (name: string, env: Record<string, string>, pathFirst: string, args: string[] = []) => {
    const r = spawnSync('bash', ['-s', '--', ...args], {
      input: body(name),
      env: { PATH: `${pathFirst}:/usr/bin:/bin`, HOME: home, ...env },
      encoding: 'utf8',
      timeout: 20_000,
    });
    return { code: r.status, out: r.stdout.trim() };
  };

  /** 스크립트 전체를 ssh·curl 흉내로 돌린다 — 출력(표준 출력·오류)에 주소가 나오지 않는지도 늘 본다 */
  const e2e = (mode: Mode, opts: E2EOptions = {}) => {
    const dir = mkdtempSync(at(`e2e-${mode}-`));
    const envOracle = opts.envOracle === undefined ? 'PUBLIC_URL="https://veda.example"\nORACLE_WEB_PORT=8080\n' : opts.envOracle;
    if (envOracle === null) rmSync(at('policy_manager/.env.oracle'), { force: true });
    else file(at('policy_manager/.env.oracle'), envOracle);
    const bin = stubs(`e2e-${mode}`, { ssh: SSH, curl: CURL, sleep: 'exit 0', systemctl: 'echo active', caddy: 'echo "v2.7.6 h1:abc"' });
    mkdirSync(join(dir, 'state'));
    const env = {
      PATH: `${bin}:/usr/bin:/bin`, HOME: dir, FAKE_HOME: home, ORACLE_SSH: 'ubuntu@server.example',
      FAKE_MODE: file(join(dir, 'mode'), `${KEYS[mode]}\n`), FAKE_STATE: join(dir, 'state'),
      // 3) 도 주소를 찍지 않는지 보게 다른 사용자의 앞단 줄과 헬스체크 줄을 미리 둔다
      WEB_LOG: file(join(dir, 'web.log'), `${nginxLine('172.18.0.1', 'Mozilla/5.0', '198.51.100.20')}\n${nginxLine('127.0.0.1', 'Wget', '-')}\n`),
      API_LOG: file(join(dir, 'api.log'), opts.apiLog ?? (mode === 'pre' ? '' : '앞단 프록시 신뢰 단계: 2\n')),
      CADDYFILE: file(join(dir, 'Caddyfile'), 'veda.example {\n  reverse_proxy 127.0.0.1:8080\n}\n'),
      ...(mode === 'noxff-spoof' ? { FAKE_XFF_PUBLIC: '-', FAKE_XFF_SPOOF: '192.0.2.1' } : {}),
      ...opts.env,
    };
    const r = spawnSync('bash', [SCRIPT], { env, encoding: 'utf8', timeout: 60_000 });
    expect(`${r.stdout}\n${r.stderr}`, '출력에 주소·호스트 이름이 없다').not.toMatch(LEAK);
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  return { at, file, stubs, run, e2e };
}
