// freellmapi 부팅 정책 — VEDA T-208, ADR-0028. 컨테이너 안에서 node 사용자로 돈다(freellm-run.sh).
// 서버가 뜨면 관리 API 로
//  1) 허용 제공사이면서 키를 넣은 곳(Google·Groq) 밖의 키를 모두 끈다 — 키 없이 쓰는 제공사(AI Horde 등)로 새지 않게
//  2) 같은 모델을 여러 제공사가 줄 때 그 모델 안에서만 넘어가게(unify) 한다 — 다른(약한) 모델로 바뀌지 않게
//  3) 끈 뒤 키 목록을 다시 읽어 허용 밖 제공사가 하나도 켜져 있지 않은지, 키를 넣은 허용 제공사는 목록에 보이는지 확인한다 —
//     어긋나면 실패(통합 키를 쓰지 않는다). 키 목록 응답이 모르는 모양이면 빈 목록으로 보지 않고 실패한다(T-208 검토)
//  4) 통합 키를 공유 볼륨에 쓴다 — api 가 AI_QA_API_KEY_FILE 로 읽는다
// --recheck: 10분마다 다시 돈다(freellm-run.sh). 바뀐 것이 없으면 조용히 끝낸다. 키·비밀번호·통합 키 값은 출력하지 않는다.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PROVIDERS } from './freellm-config.mjs';

const BASE = `http://127.0.0.1:${process.env.PORT || 3001}`;
const OUT = process.env.FREELLMAPI_KEY_OUT || '/veda-shared/unified-key';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RECHECK = process.argv.includes('--recheck');

/**
 * 키 목록 응답의 행 — 배열이거나 { keys: [] }. 모르는 모양이거나 제공사 이름이 없는 행이 있으면 던진다 — 빈 목록으로 보면
 * 아무것도 끄지 않은 채 확인을 통과한다(T-208 검토)
 */
export function keyRows(listed) {
  const rows = Array.isArray(listed) ? listed : Array.isArray(listed?.keys) ? listed.keys : null;
  if (!rows) throw new Error('키 목록 응답 모양을 알 수 없음 — freellmapi 판이 바뀌었는지 본다');
  if (rows.some((k) => !k || typeof k.platform !== 'string' || !k.platform)) throw new Error('키 목록에 제공사 이름이 없는 행이 있음');
  return rows;
}

/** 켜진 키의 제공사 목록 */
export function enabledPlatforms(listed) {
  return [...new Set(keyRows(listed).filter((k) => k.enabled !== false && k.enabled !== 0).map((k) => k.platform))];
}

/**
 * 끈 뒤 다시 읽은 목록의 문제 — 허용 밖 제공사가 켜져 있거나, 키를 넣은 허용 제공사가 목록에 없으면(목록을 제대로 읽지
 * 못했다는 뜻이다) 그 까닭, 없으면 null. 넣은 키가 꺼져 있는 것은 문제로 보지 않는다(제공사 쪽 사정으로 꺼질 수 있다)
 */
export function policyProblem(listed, keep) {
  const rows = keyRows(listed);
  const extra = enabledPlatforms(rows).filter((p) => !keep.includes(p));
  if (extra.length) return `허용 밖 제공사 키가 아직 켜져 있음: ${extra.join(',')}`;
  const missing = keep.filter((p) => !rows.some((k) => k.platform === p));
  if (missing.length) return `넣은 키가 키 목록에 보이지 않음: ${missing.join(',')} — 키 목록을 제대로 읽었는지 본다`;
  return null;
}

/**
 * 넣은 키가 키 목록에 보일 때까지 잠깐 기다렸다가 그 목록을 돌려준다 — 설정(FREEAPI_CONFIG_JSON) 반영이 ping 보다 늦는 판이면
 * 첫 부팅이 괜히 실패하지 않게(T-208 마지막 검토). 끝내 보이지 않으면 마지막 목록을 돌려주고 정책 확인이 실패로 알린다
 */
export async function listedWith(read, keep, { tries = 10, waitMs = 3000, sleepImpl = sleep } = {}) {
  for (let i = 1; ; i++) {
    const listed = await read();
    const rows = keyRows(listed);
    if (i >= tries || keep.every((p) => rows.some((k) => k.platform === p))) return listed;
    await sleepImpl(waitMs);
  }
}

/**
 * 허용 밖 제공사 키를 끄고 정책을 확인한다 — 문제가 있으면 그 까닭(통합 키를 쓰지 않는다), 없으면 null. call(path, opts)은
 * 로그인한 관리 API 부르기다. 허용 밖 키부터 끈다 — 넣은 키가 목록에 보이기를 기다리는 동안(--recheck 면 통합 키를 이미 쓰는
 * 중) 허용 밖 제공사로 나가지 않게(T-208 검토). 기다린 뒤 새로 보인 허용 밖 키도 끈다
 */
export async function enforcePolicy(call, keep, { wait = listedWith, log = console.log } = {}) {
  const off = async (listed) => {
    for (const platform of enabledPlatforms(listed).filter((p) => !keep.includes(p))) {
      await call(`/api/keys/platform/${encodeURIComponent(platform)}`, { method: 'PATCH', body: { enabled: false } });
      log(`freellm-init: ${platform} 키를 껐다(허용 제공사 밖)`);
    }
  };
  await off(await call('/api/keys'));
  await off(await wait(() => call('/api/keys'), keep));
  // 정말 꺼졌는지, 넣은 키는 보이는지 다시 읽어 본다 — 어긋나면 통합 키를 쓰지 않는다(고지 밖으로 새지 않게)
  return policyProblem(await call('/api/keys'), keep);
}

/** 허용 목록(FREELLMAPI_ALLOWED_PLATFORMS) 가운데 키를 넣은 제공사만 켠다 */
export function keepPlatforms(env) {
  const allowed = (env.FREELLMAPI_ALLOWED_PLATFORMS || 'google,groq')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const provided = PROVIDERS.filter(([, name]) => (env[name] || '').trim()).map(([platform]) => platform);
  return allowed.filter((p) => provided.includes(p));
}

/** 관리 API 한 번의 상한 — 응답을 붙잡거나 한 바이트씩 흘려도 끝난다(본문 읽기까지 끊는다). 뜨기를 기다리는 것은 모두 3분까지 */
const TIMEOUT_MS = 30_000;
const READY_MS = 180_000;

/**
 * 관리 API 부르기 — 요청마다 시간 상한을 걸고, JSON 이 아닌 응답은 본문 없이 알린다(세션·통합 키가 든 응답일 수 있어 오류 문구로
 * 컨테이너 로그에 남지 않게, S11 마지막 검토). call(path, opts)와 waitReady()를 돌려준다
 */
export function requester(base, timeoutMs = TIMEOUT_MS) {
  const call = async (path, { token, method = 'GET', body } = {}) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${path} → HTTP ${r.status}`);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${method} ${path} → JSON 이 아닌 응답(HTTP ${r.status})`);
    }
  };
  const waitReady = async (readyMs = READY_MS) => {
    const until = Date.now() + readyMs;
    while (Date.now() < until) {
      try {
        const r = await fetch(`${base}/api/ping`, { signal: AbortSignal.timeout(timeoutMs) });
        if (r.ok) return;
      } catch {
        // 아직 뜨는 중이거나 응답이 늦다 — 2초 뒤 다시 본다(기한을 넘기면 아래에서 실패로 알린다)
      }
      await sleep(2000);
    }
    throw new Error('freellmapi 가 3분 안에 뜨지 않음');
  };
  return { call, waitReady };
}

async function main() {
  const { call, waitReady } = requester(BASE);
  await waitReady();
  const password = (process.env.FREELLMAPI_ADMIN_PASSWORD || '').trim();
  if (!password) throw new Error('FREELLMAPI_ADMIN_PASSWORD 가 비어 있음');
  const email = (process.env.FREELLMAPI_ADMIN_EMAIL || 'admin@veda.example').trim();
  const { token } = await call('/api/auth/login', { method: 'POST', body: { email, password } });
  if (!token) throw new Error('관리자 로그인 응답에 세션이 없음');

  const keep = keepPlatforms(process.env);
  const problem = await enforcePolicy((path, o = {}) => call(path, { ...o, token }), keep);
  if (problem) throw new Error(problem);
  await call('/api/settings/unify', { token, method: 'PUT', body: { enabled: true } });

  const { apiKey } = (await call('/api/settings/api-key', { token })) ?? {};
  if (!apiKey) throw new Error('통합 키를 받지 못함');
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(`${OUT}.tmp`, apiKey, { mode: 0o600 });
  renameSync(`${OUT}.tmp`, OUT);
  if (!RECHECK) console.log(`freellm-init: 켠 제공사 ${keep.join(',') || '없음(키를 넣지 않음)'} · 통합 키를 공유 볼륨에 씀`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`freellm-init: 실패 — ${e.message}`);
    process.exit(1);
  });
}
