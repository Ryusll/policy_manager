// T-207 ⑤ 규정 질문 실측 — 질문을 하나씩 보내고 멈출 때를 가린다(run-ask-eval.mjs 가 부른다). 네트워크는 넘겨받은 api
// (scripts/demo/lib/api.mjs 의 공용 클라이언트)로만 한다. 토큰·비밀번호는 다루지 않는다.
import { ApiError, StopError } from '../demo/lib/api.mjs';
import { summarize, unavailableKind } from './lib.mjs';

/**
 * 답을 받지 못한 5xx(사용량 503, 요청이 몰린 503, 형식 미달이 아닌 502 — 제공사 연결 실패·시간 초과, 앞단 장애 응답 등)가
 * 이어서 이만큼이면 멈춘다 — 서버가 AI 를 불렀으면 질문마다 한도를 쓰는데 결과는 남지 않는다(T-207 검토)
 */
export const STOP_AFTER_5XX = 3;

/** 답을 받지 못한 5xx 인가 — 형식 미달(502)은 잰 결과라 세지 않는다(설정 503 은 이어지기 전에 첫 번에 멈춘다) */
const failed5xx = (row) => row.status >= 500 && row.outcome !== 'format_failed';
/** 업무 한도(429 의 code) — 기다려도 풀리지 않는다 */
const QUOTA = { AI_QA_MONTHLY_LIMIT: '회사 월 한도', AI_QA_USER_MONTHLY_LIMIT: '내 월 한도' };

/**
 * 이 계정의 가장 최근 질문 기록 — 오류로 끝난 질문(502·503 등)의 기록 id 를 찾는 데 쓴다(오류 응답에는 id 가 없다).
 * AI 를 부르지 않아 한도에 세지 않는다. 기록이 없으면 null, 읽지 못하면 까닭을 알리고 undefined(모름)
 */
async function newestRecord(api, io) {
  try {
    const page = await api.get('/ask/history?limit=1');
    const item = page?.items?.[0];
    return item && typeof item.id === 'string' ? { id: item.id, question: String(item.question ?? '') } : null;
  } catch (e) {
    if (e instanceof StopError) throw e;
    io.err(`  지난 질문 목록을 읽지 못해 오류로 끝난 질문의 기록 id 를 찾지 못합니다 — ${e.message}`);
    return undefined;
  }
}

/** 이 행에서 멈출 까닭과 안내 — 멈추지 않으면 null. failRun 은 이 행까지 이어진 '답을 받지 못한 5xx' 행들 */
function stopFor(row, failRun) {
  if (row.outcome === 'quota') return { reason: `${QUOTA[row.code] ?? `업무 한도(${row.code})`}(429)에 걸림`, advice: '' };
  if (row.outcome === 'throttled') {
    return { reason: '요청 수 제한(429)이 다시 보내도 풀리지 않음', advice: '같은 주소에서 요청이 몰렸을 수 있습니다 — 잠시 뒤 --pace 를 늘려 다시 돌리세요.' };
  }
  if (row.status === 401 || row.status === 403) {
    return { reason: `${row.status} 거절(${row.message || '로그인·권한'})`, advice: '화면에서 로그인과 규정 질문 켜짐(고지 확인)을 본 뒤 다시 돌립니다.' };
  }
  if (row.outcome === 'unavailable' && unavailableKind(row.message) === 'setup') {
    return {
      reason: `서버 설정·점검이 필요한 503(${row.message})`,
      advice: '기다려도 풀리지 않습니다 — 다시 돌리기 전에 런북 7-9-1 8번(허용 밖 제공사가 답했으면 사고 절차)으로 서버를 봅니다.',
    };
  }
  if (failRun.length >= STOP_AFTER_5XX) {
    if (failRun.every((r) => r.outcome === 'unavailable' && /사용량/.test(r.message))) {
      return { reason: `사용량 503 이 ${STOP_AFTER_5XX}번 이어짐`, advice: '무료 등급 한도일 수 있습니다 — --pace 를 늘리거나 나중에 다시 돌리세요.' };
    }
    return {
      reason: `답을 받지 못한 5xx 가 ${STOP_AFTER_5XX}번 이어짐(마지막 ${row.status}${row.message ? ` ${row.message}` : ''})`,
      advice: '서버가 AI 를 불렀으면 질문마다 한도를 씁니다 — 런북 7-9-1 8번(고장 확인)으로 api·freellmapi 를 본 뒤 다시 돌리세요.',
    };
  }
  return null;
}

/**
 * 질문 세트를 rounds 번 보낸다. 행이 늘 때마다 onRow(rows, answers)를 부른다(재료 파일을 그때마다 쓴다). 어디서 끝나든
 * 받은 데까지 돌려준다 — stopped 는 다 보내지 못한 까닭, fatal 은 멈추게 한 예외(사람이 먼저 할 일이면 StopError).
 * 멈춤: 월 한도·요청 수 제한(429), 401·403, 설정·점검 503(첫 번에), 답을 받지 못한 5xx 가 STOP_AFTER_5XX 번 이어짐,
 * 응답 없음, 토큰 갱신 실패
 */
export async function askAll({ api, questions, rounds, paceMs, scope, io, now, pause, onRow }) {
  const rows = [];
  const answers = [];
  let stopped = '';
  let fatal = null;
  let failRun = [];
  try {
    // 보내기 전의 가장 최근 기록 — 모르면(목록을 읽지 못함) 오류 행에 id 를 붙이지 않는다(이 계정이 전에 같은 글로 남긴 기록이 붙지 않게)
    let base = await newestRecord(api, io);
    run: for (let round = 1; round <= rounds; round++) {
      for (const q of questions) {
        if (rows.length && paceMs) await pause(paceMs);
        const policyIds = scope.ids(q);
        const started = now();
        let res;
        let advice = '';
        try {
          res = { status: 200, body: await api.post('/ask', { question: q.question, ...(policyIds.length ? { policyIds } : {}) }) };
        } catch (e) {
          if (e instanceof StopError || (e instanceof ApiError && e.config)) throw e;
          if (e instanceof ApiError && e.path !== '/ask') {
            // 질문이 아니라 토큰 갱신이 거절됐다 — 질문은 처리되지 않았다(한도도 쓰지 않음). 이 질문은 남기지 않고 멈춘다
            stopped = `${q.id} ${round}회차를 보내지 못함(${e.message})`;
            io.err(`멈춥니다(${stopped}) — 남은 질문은 보내지 않았습니다.`);
            break run;
          }
          if (e instanceof ApiError) res = { status: e.status, body: e.body };
          else {
            // 응답을 받지 못했다(연결 끊김 등) — 서버에서는 끝났을 수 있어 이 질문을 오류로 남기고 멈춘다
            res = { status: 0, body: { message: `응답을 받지 못함 — ${e.message}` } };
            stopped = `${q.id} ${round}회차의 응답을 받지 못함(${e.message})`;
          }
        }
        const row = summarize({ q, round, status: res.status, body: res.body, ms: now() - started });
        // 행을 먼저 남긴다 — 기록 id 를 찾다가 멈춰도(비밀번호 변경 요구) 한도를 썼을 이 질문이 보고서에서 빠지지 않게
        rows.push(row);
        answers.push({ id: q.id, round, outcome: row.outcome, body: res.status === 200 ? res.body : null });
        if (row.recordId) base = { id: row.recordId };
        else if (row.status === 0 || row.status >= 500) {
          // 보내기 전에 본 기록 다음에 생긴 가장 최근 기록이 이 질문이면(같은 글) 그 id — 넘어간 시도를 로그에서 맞춘다
          const newest = await newestRecord(api, io);
          if (base !== undefined && newest && newest.id !== base?.id && newest.question === q.question.trim()) row.recordId = newest.id;
          base = newest;
        }
        io.out(`  ${q.id} ${round}회차 — ${row.outcome} (${row.status}, ${(row.ms / 1000).toFixed(1)}초)${row.message ? ` ${row.message}` : ''}`);
        failRun = failed5xx(row) ? [...failRun, row] : [];
        const stop = stopped ? null : stopFor(row, failRun);
        if (stop) ({ reason: stopped, advice } = stop);
        onRow(rows, answers);
        if (stopped) {
          io.err(`멈춥니다(${stopped}) — 남은 질문은 보내지 않았습니다.`);
          if (advice) io.err(advice);
          break run;
        }
      }
    }
  } catch (e) {
    fatal = e;
    stopped = e instanceof StopError ? e.message : `예기치 않은 오류로 멈춤 — ${e.message}`;
    io.err(`멈춥니다(${stopped}) — 받은 데까지 보고서를 씁니다.`);
  }
  return { rows, answers, stopped, fatal };
}

/** 서버 api 로그를 받을 범위 — 실행 앞뒤로 5분 넓힌다(서버와 이 컴퓨터의 시계가 어긋나도 덮게). docker 가 받는 RFC3339 초 단위 */
export function logWindow(startedIso, endedIso) {
  const at = (iso, shift) => new Date(new Date(iso).getTime() + shift).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return { since: at(startedIso, -5 * 60_000), until: at(endedIso, 5 * 60_000) };
}
