#!/usr/bin/env node
// T-207 ⑤ 규정 질문 실측 — 시연 회사에 질문 세트(questions.json)를 보내 답의 모양·판단·근거·걸린 시간을 표로 남긴다.
//
//   VEDA_DEMO_URL=https://<도메인> VEDA_DEMO_TENANT=<회사 구분자> VEDA_DEMO_EMAIL=<관리자> \
//     node scripts/ask-eval/run-ask-eval.mjs --rounds 3 --pace 30 --out ~/ask-eval-$(date +%Y%m%d-%H%M).md
//   node scripts/ask-eval/run-ask-eval.mjs --from ~/ask-eval-<날짜-시각>.md.json --api-log ~/ask-eval-tried.log --out ~/ask-eval-<날짜-시각>-2.md
//
// 보내기 전에 보고서 자리가 비어 있고 쓸 수 있는지, 규정 질문이 켜져 있는지, 남은 한도(회사·내 월 한도)가 보낼 질문 수보다 많은지
// 본다. 월 한도·요청 수 제한(429)·401·403·설정 503 이면 바로, 답을 받지 못한 5xx 가 3번 이어지거나 응답을 받지 못하면 멈춘다.
// 어디서 끝나든 받은 데까지 보고서를 쓴다(재료 '<보고서>.json'은 질문마다 api 로그 범위와 함께 쓴다 — 실행이 끊겨도 남는다). 모델이 칸을 못 채워 넘어간 일은 실행이 끝난 뒤 보고서 머리의 범위로
// 서버 api 로그를 받아 --from·--api-log 로 맞춘다(런북 7-9-1 9번).
// 시연 회사에만 쓴다 — 무료 제공사(Google 무료 등급)는 보낸 내용을 학습에 쓸 수 있다(D-26). 토큰·비밀번호는 출력하지 않는다.
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { StopError, createClient } from '../demo/lib/api.mjs';
import { promptHidden, readConfig } from '../demo/lib/config.mjs';
import { USAGE, aggregate, parseArgs, pickQuestions, questionProblems, summaryTable, toMarkdown } from './lib.mjs';
import { rebuild } from './rebuild.mjs';
import { askAll, logWindow } from './send.mjs';

export { STOP_AFTER_5XX } from './send.mjs';
export const QUESTIONS_FILE = join(dirname(fileURLToPath(import.meta.url)), 'questions.json');
/** 질문마다 쓰는 재료의 '다 보내지 못함' — 실행이 끝나면 덮는다. 이 값이 남은 재료는 실행이 끝나기 전에 끊긴 것이다 */
export const IN_PROGRESS = '진행 중 — 이 재료로 다시 만든 보고서라면 실행이 끝나기 전에 끊겼다(마지막으로 받은 질문까지 있다)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 질문 범위의 규정 코드 → 규정 id. 없는 코드면 그 까닭(시연 규정을 채웠는지 본다) */
export function scopeIds(questions, policies) {
  const byCode = new Map((Array.isArray(policies) ? policies : []).map((p) => [p?.code, p?.id]));
  const missing = [...new Set(questions.flatMap((q) => q.scope ?? []).filter((c) => !byCode.get(c)))];
  if (missing.length) return { error: `질문 범위의 규정이 이 회사에 없습니다: ${missing.join(', ')} — seed-demo 로 시연 규정을 채웠는지 봅니다` };
  return { ids: (q) => (q.scope ?? []).map((c) => byCode.get(c)) };
}

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 * @param {{ out: (s: string) => void, err: (s: string) => void }} io
 * @param {{ fetchImpl?: typeof fetch, paceMs?: number, sleepImpl?: (ms: number) => Promise<void>, prompt?: (q: string) => Promise<string | null>, now?: () => number, writeFile?: (path: string, text: string, options?: { flag: string }) => void, exists?: (path: string) => boolean, readFile?: (path: string) => string, questionsFile?: string, when?: string }} deps
 * @returns {Promise<number>} 종료 코드 — 0 끝남, 1 실패·다 보내지 못함, 2 설정·인자, 3 사람이 먼저 할 일
 */
export async function main(argv, env, io, deps = {}) {
  const parsed = parseArgs(argv);
  if ('error' in parsed || parsed.opts.help) {
    if ('error' in parsed) io.err(parsed.error);
    io.out(USAGE);
    return 'error' in parsed ? 2 : 0;
  }
  const { opts } = parsed;
  if (opts.from) return rebuild(opts, io, deps);
  let set;
  try {
    set = JSON.parse(readFileSync(deps.questionsFile ?? QUESTIONS_FILE, 'utf8'));
  } catch (e) {
    io.err(`질문 세트를 읽지 못했습니다: ${e.message}`);
    return 2;
  }
  const problems = questionProblems(set);
  if (problems.length) {
    io.err(`질문 세트에 문제가 있습니다:\n- ${problems.join('\n- ')}`);
    return 2;
  }
  const picked = pickQuestions(set, opts.only);
  if (picked.error) {
    io.err(picked.error);
    return 2;
  }
  const questions = picked.questions;
  const planned = questions.length * opts.rounds;
  if (opts.plan) {
    io.out(`보낼 질문 ${questions.length}개 × ${opts.rounds}회 = ${planned}건(한도 ${planned}회) — AI 호출은 질문마다 최소 2번, 한도·형식 미달이면 허용 모델 수만큼 더`);
    for (const q of questions) io.out(`- ${q.id} [${q.kind ?? '-'}] ${q.question}${q.scope ? ` (범위 ${q.scope.join(',')})` : ''}`);
    return 0;
  }

  const cfg = readConfig(env);
  if ('error' in cfg) {
    io.err(cfg.error);
    io.out(USAGE);
    return 2;
  }
  // 앞 실행의 결과(보고서·재료)를 덮지 않는다 — 같은 날 다시 돌려도 앞 실행의 기록 id·답 본문이 남게(T-207 검토)
  const taken = [opts.out, `${opts.out}.json`].filter((p) => (deps.exists ?? existsSync)(p));
  if (taken.length) {
    io.err(`보고서 자리에 이미 파일이 있습니다(${taken.join(', ')}) — 앞 실행의 결과를 덮지 않게 다른 이름을 줍니다(예: --out ~/ask-eval-$(date +%Y%m%d-%H%M).md)`);
    return 2;
  }
  // 보고서 자리에 먼저 써 본다 — 한도를 쓴 뒤에 쓰지 못해 결과를 잃지 않게. 처음은 새 파일로만 쓰고(그사이 생긴 파일도 덮지 않는다)
  // 재료는 질문마다 다시 쓴다
  const write = deps.writeFile ?? writeFileSync;
  const save = (meta, rows, answers, flag = 'w') => write(`${opts.out}.json`, `${JSON.stringify({ meta, questions, rows, answers }, null, 2)}\n`, { flag });
  try {
    save({ when: null, stopped: '보내기 전' }, [], [], 'wx');
  } catch (e) {
    io.err(`보고서 자리에 쓰지 못했습니다(${opts.out}.json) — ${e.message}`);
    return 2;
  }
  // 보내기 전에 멈추면(비밀번호·로그인·켜짐·한도·범위) 방금 쓴 빈 재료를 지운다 — 같은 --out 으로 다시 돌릴 수 있게. 보낸 뒤에는
  // 받은 행이 든 재료라 남긴다(S11 마지막 검토)
  let sent = false;
  const stopBeforeSend = (code) => {
    if (sent) return code;
    try {
      (deps.unlink ?? unlinkSync)(`${opts.out}.json`);
    } catch (e) {
      io.err(`빈 재료를 지우지 못했습니다(${opts.out}.json) — ${e.message}. 같은 --out 으로 다시 돌리려면 이 파일을 지웁니다.`);
    }
    return code;
  };
  const config = cfg.config;
  if (!config.password) config.password = (await (deps.prompt ?? promptHidden)('관리자 비밀번호: ')) ?? '';
  if (!config.password) {
    io.err('비밀번호가 없습니다 — VEDA_DEMO_PASSWORD 를 주거나 터미널에서 입력하세요.');
    return stopBeforeSend(2);
  }
  const now = deps.now ?? Date.now;
  const api = createClient({ base: config.base, fetchImpl: deps.fetchImpl, paceMs: deps.paceMs, sleepImpl: deps.sleepImpl, log: io.out });
  try {
    const user = await api.login({ tenant: config.tenant, email: config.email, password: config.password });
    config.password = '';
    if (user.mustChangePassword) throw new StopError('PASSWORD_CHANGE_REQUIRED', '이 계정은 비밀번호를 먼저 바꿔야 합니다. 화면에서 한 번 로그인해 바꾼 뒤 다시 실행하세요.');
    const status = await api.get('/ask/status');
    if (!status.configured) throw new StopError('NOT_CONFIGURED', '서버에 규정 질문 제공사가 설정되어 있지 않습니다(런북 7-9-1).');
    if (!status.enabled) throw new StopError('NOT_ENABLED', '이 회사의 규정 질문이 꺼져 있습니다 — 관리자로 고지를 확인하고 켠 뒤 다시 실행하세요.');
    const room = Math.min(status.limit - status.used, status.userLimit - status.userUsed);
    if (planned > room) throw new StopError('QUOTA', `보낼 질문 ${planned}건이 남은 월 한도 ${room}건보다 많습니다 — --rounds·--only 를 줄입니다.`);
    const scope = scopeIds(questions, questions.some((q) => q.scope) ? await api.get('/policies') : []);
    if (scope.error) throw new StopError('SCOPE', scope.error);
    const when = deps.when ?? new Date(now()).toISOString();
    io.out(`제공사 ${status.provider} · 질문 ${questions.length}개 × ${opts.rounds}회 · 회사 한도 ${status.used}/${status.limit} · 시작 ${when}`);

    const head = { when, provider: status.provider, rounds: opts.rounds, usedBefore: status.used, limit: status.limit };
    // api 로그 범위 — 시작 5분 전부터 지금 5분 뒤까지. 재료를 쓸 때마다 넣어 실행이 끊겨도 받은 행의 줄을 덮는다(T-207 검토)
    const windowNow = () => {
      const endedAt = new Date(Math.max(now(), new Date(when).getTime())).toISOString();
      const w = logWindow(when, endedAt);
      return { endedAt, logSince: w.since, logUntil: w.until };
    };
    sent = true;
    const run = await askAll({
      api,
      questions,
      rounds: opts.rounds,
      paceMs: opts.paceMs,
      scope,
      io,
      now,
      pause: deps.sleepImpl ?? sleep,
      onRow: (rows, answers) => save({ ...head, usedAfter: null, ...windowNow(), stopped: IN_PROGRESS }, rows, answers),
    });
    // 끝난 뒤 한도를 읽지 못해도 받은 결과는 버리지 않는다
    const after = run.fatal
      ? null
      : await api.get('/ask/status').catch((e) => {
          io.err(`끝난 뒤 한도를 읽지 못했습니다 — ${e.message}`);
          return null;
        });
    const { endedAt, logSince, logUntil } = windowNow();
    const meta = { ...head, usedAfter: after?.used ?? null, endedAt, logSince, logUntil, ...(run.stopped ? { stopped: run.stopped } : {}) };
    const summary = aggregate(run.rows);
    io.out(`\n${summaryTable(summary)}`);
    save(meta, run.rows, run.answers);
    write(opts.out, toMarkdown({ meta, rows: run.rows, summary, questions, answers: run.answers }));
    io.out(`보고서: ${opts.out}(다시 만들 재료 ${opts.out}.json)`);
    io.out(
      `답한 모델: ORACLE_SSH=ubuntu@<서버주소> bash scripts/oracle/run-readonly-sql.sh scripts/oracle/sql/t207-ask-eval-models.sql since=${logSince} until=${logUntil} tenant=<시연 회사 코드>`,
    );
    io.out(`넘어간 시도: 런북 7-9-1 9번의 명령으로 서버 api 로그를 --since ${logSince} --until ${logUntil} 로 받아 --from·--api-log 로 맞춘다`);
    if (run.fatal instanceof StopError) return 3;
    return run.rows.length < planned || run.stopped ? 1 : 0;
  } catch (e) {
    if (e instanceof StopError) {
      io.err(e.message);
      return stopBeforeSend(3);
    }
    io.err(`실패 — ${e.message}`);
    return stopBeforeSend(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2), process.env, { out: (s) => console.log(s), err: (s) => console.error(s) }).then((code) => process.exit(code));
}
