// T-207 ⑤ 규정 질문 실측 — 질문 세트 검사, 응답 한 건 요약, 질문별 집계, 보고서 글. 네트워크·파일을 건드리지 않는 순수 함수다.
// 실행은 run-ask-eval.mjs. 답한 모델은 API 가 내보내지 않으므로 기록 id 로 점검 SQL(t207-ask-eval-models.sql)에서 보고,
// 모델이 칸을 못 채워 다음 모델로 넘어간 일은 api 로그의 '넘어간 시도' 줄로 센다(tried.mjs, --from·--api-log).
import { triedKind } from './tried.mjs';

export { answerText, summaryTable, toMarkdown } from './report.mjs';

/**
 * 서버가 조립하는 답 블록 순서(T-207) — 직답, 검토 표, 우선 개정 권고·핵심 정리, 종합 의견, 근거 요약(비면 빠진다).
 * 서버가 늘 이 순서로 만드므로 이것은 배포한 서버의 확인이고, 모델이 칸을 지켰는지는 넘어간 시도(tried.mjs)로 본다
 */
export const FIXED_ORDER = ['paragraph', 'review', 'priorities', 'paragraph', 'paragraph'];
/**
 * 형식 미달로 끝난 502 — '정해진 모양으로 받지 못했습니다'(ASK_FORMAT_FAILED), Anthropic 의 길이 제한('너무 길어 끊겼습니다')·
 * JSON 아님('답을 읽지 못했습니다' — ask-provider.ts). 무료 제공사는 이 둘도 형식 종류로 센다(tried.mjs triedKind, T-207 검토)
 */
const FORMAT_FAILED = /정해진 모양으로 받지 못했습니다|너무 길어 끊겼습니다|답을 읽지 못했습니다/;
/** 답하지 못했는데 까닭이 없으면 모르는 결과로 센다 — 근거 없음으로 뭉뚱그리지 않는다. 서버가 처리하기 전에 거절한 행은 빼고 센다 */
const OTHER_FAILED = ['error', 'unavailable', 'refused', 'no_regulations', 'unknown'];

/**
 * 서버가 답하기 전에 거절한 행(4xx — 로그인·권한·입력·월 한도·요청 수 제한) — AI 를 부르지 않아 한도를 쓰지 않았다.
 * '처리 안 됨'으로 따로 세고 실패·걸린 시간·기록 id 없음에 넣지 않는다(T-207 검토)
 */
export const refusedBefore = (r) => r.status >= 400 && r.status < 500;

export const USAGE = `사용법: node scripts/ask-eval/run-ask-eval.mjs [--plan] [--rounds N] [--only Q1,Q3] [--pace 초] --out 보고서.md
       node scripts/ask-eval/run-ask-eval.mjs --from 보고서.md.json --api-log api.log --out 보고서2.md
  --plan      보낼 질문만 보이고 끝낸다(로그인하지 않는다)
  --rounds N  질문 세트를 N 번 돈다(1~10, 기본 1) — 질문 하나가 한도 1회다. AI 호출은 질문마다 최소 2번(고르기·답하기)이고,
              한도·형식 미달이면 허용 모델 수만큼 더 부른다
  --only      이 질문만(쉼표)
  --pace 초   앞 질문이 끝난 뒤 이만큼 쉬고 다음 질문을 보낸다(0~600, 기본 0) — 무료 등급의 분당 한도로 503 이 이어지면 늘린다
  --out       보고서(요약 표·답 본문·채점할 것)를 이 파일에, 다시 만들 재료를 '<파일>.json'에 쓴다(질문마다 갱신) — 저장소 밖에 둔다.
              실행에는 꼭 준다 — 답 본문과 기록 id 가 없으면 채점도 로그 맞추기도 못 한 채 한도만 쓴다. 둘 중 하나라도 이미 있으면
              보내지 않고 멈춘다(앞 실행의 결과를 덮지 않게 — 이름에 날짜·시각을 붙인다)
  --from      앞 실행의 '<보고서>.json'으로 보고서만 다시 만든다(묻지 않는다) — --api-log 와 함께 쓴다. --out 은 다른 파일로
  --api-log   서버에서 받은 api 로그 — '넘어간 시도' 줄을 기록 id 로 맞춰 모델별 형식 미달·한도를 센다(런북 7-9-1 9번)
환경변수(시연 데이터 채우기와 같다, 값은 출력하지 않는다): VEDA_DEMO_URL · VEDA_DEMO_TENANT · VEDA_DEMO_EMAIL · VEDA_DEMO_PASSWORD(비우면 숨김 입력)`;

/** @returns {{ opts: { plan: boolean, rounds: number, only: string[] | null, out: string | null, help: boolean, paceMs: number | null, from: string | null, apiLog: string | null } } | { error: string }} */
export function parseArgs(argv) {
  const opts = { plan: false, rounds: 1, only: null, out: null, help: false, paceMs: null, from: null, apiLog: null };
  const given = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    const needsValue = ['--rounds', '--only', '--out', '--pace', '--from', '--api-log'].includes(a);
    if (needsValue && (next === undefined || next.startsWith('--'))) return { error: `${a} 뒤에 값이 없습니다` };
    given.add(a);
    if (a === '--plan') opts.plan = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--rounds') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 10) return { error: '--rounds 는 1~10 의 정수입니다' };
      opts.rounds = n;
    } else if (a === '--pace') {
      const sec = Number(argv[++i]);
      if (!Number.isFinite(sec) || sec < 0 || sec > 600) return { error: '--pace 는 0~600 초입니다' };
      opts.paceMs = Math.round(sec * 1000);
    } else if (a === '--only') opts.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--from') opts.from = argv[++i];
    else if (a === '--api-log') opts.apiLog = argv[++i];
    else return { error: `알 수 없는 인자: ${a}` };
  }
  if (opts.help) return { opts };
  if (opts.apiLog && !opts.from) return { error: '--api-log 는 --from 과 함께 씁니다(실행이 끝난 뒤 서버에서 받은 로그로 보고서를 다시 만든다)' };
  if (opts.from) {
    const extra = ['--plan', '--rounds', '--only', '--pace'].filter((f) => given.has(f));
    if (extra.length) return { error: `--from 은 보내지 않고 보고서만 다시 만듭니다 — ${extra.join(', ')} 는 쓰지 않습니다` };
  }
  if (opts.from && !opts.out) return { error: '--from 에는 --out 이 필요합니다(재료·로그와 다른 파일)' };
  if (!opts.plan && !opts.out) return { error: '--out 이 필요합니다 — 답 본문과 기록 id 를 남겨야 채점하고 api 로그를 맞춥니다' };
  return { opts };
}

/** 질문 세트의 문제 — 없으면 빈 배열. 서버가 거절할 질문(2~500자)·겹친 id·모양이 틀린 기대를 미리 잡는다 */
export function questionProblems(set) {
  const qs = Array.isArray(set?.questions) ? set.questions : null;
  if (!qs || !qs.length) return ['questions 가 비었거나 배열이 아닙니다'];
  const problems = [];
  const seen = new Set();
  for (const q of qs) {
    const hasId = typeof q?.id === 'string' && q.id !== '';
    const where = hasId ? q.id : '(id 없음)';
    if (!hasId) problems.push('id 가 없는 질문이 있습니다');
    else if (seen.has(q.id)) problems.push(`${q.id}: id 가 겹칩니다`);
    if (hasId) seen.add(q.id);
    const len = typeof q?.question === 'string' ? q.question.trim().length : 0;
    if (len < 2 || len > 500) problems.push(`${where}: 질문은 2~500자여야 합니다`);
    const e = q?.expect ?? {};
    for (const a of e.articles ?? []) {
      if (!Array.isArray(a) || typeof a[0] !== 'string' || !Number.isInteger(a[1])) problems.push(`${where}: expect.articles 는 [규정 코드, 조 번호]`);
    }
    for (const l of e.laws ?? []) {
      if (!Array.isArray(l) || typeof l[0] !== 'string' || typeof l[1] !== 'string') problems.push(`${where}: expect.laws 는 [법령 이름, 조 표기]`);
    }
    if (q?.scope !== undefined && (!Array.isArray(q.scope) || q.scope.some((c) => typeof c !== 'string'))) problems.push(`${where}: scope 는 규정 코드 배열`);
  }
  return problems;
}

/** 고른 질문 — --only 에 질문 세트에 없는 id 가 있으면 그 까닭 */
export function pickQuestions(set, only) {
  if (!only) return { questions: set.questions };
  const unknown = only.filter((id) => !set.questions.some((q) => q.id === id));
  if (unknown.length) return { error: `질문 세트에 없는 id: ${unknown.join(', ')}` };
  return { questions: set.questions.filter((q) => only.includes(q.id)) };
}

const shortType = { paragraph: 'p', review: 'review', priorities: 'pri', list: 'list', table: 'table' };
/** 법령 이름 견주기 — 가운뎃점(·ㆍ・‧)과 띄어쓰기 차이는 같은 이름으로 본다 */
const lawKey = (s) => String(s ?? '').replace(/[·ㆍ・‧]/g, '·').replace(/\s+/g, ' ').trim();

/** 법령 조 표기가 기대한 조인가 — '제8조'는 '제8조'·'제8조제1항'에 맞고 '제8조의2'·'제80조'에는 맞지 않는다 */
const joIs = (label, jo) => {
  const l = String(label ?? '').replace(/\s+/g, '');
  const j = String(jo ?? '').replace(/\s+/g, '');
  return l.startsWith(j) && !/^(?:의|\d)/.test(l.slice(j.length));
};

/**
 * 503 의 까닭 — 서버 설정·점검이 필요한 문구(키·설정 준비, 허용 밖 제공사 뒤 점검 차단, 준비 중 — '설정'·'준비 중'·'문의')면
 * 'setup'(기다려도 풀리지 않아 다시 돌리기 전에 서버를 본다). 그 밖(제공사 사용량, 요청이 몰려 처리를 시작하지 못함 — 전역 필터,
 * 앞단의 JSON 아닌 장애 응답)은 'busy' — 잠시 뒤 풀릴 수 있어 이어 가다가 이어지면 멈춘다(send.mjs, T-207 검토)
 */
export const unavailableKind = (message) => (/설정|준비 중|문의/.test(String(message ?? '')) ? 'setup' : 'busy');

/** 기대한 근거가 나왔는가 — 기대가 없으면 null(채점하지 않음) */
function hit(expected, got, match) {
  if (!expected?.length) return null;
  return expected.some((e) => got.some((g) => match(e, g)));
}

/**
 * 응답 한 건 요약. status·body 는 API 응답(오류면 오류 본문), ms 는 걸린 시간.
 * 결과: answered·no_basis·no_candidates·no_regulations·refused·unknown(200), format_failed(502 정해진 모양), quota(429 업무 한도 —
 * 본문에 code), throttled(429 요청 수 제한 — code 없음), unavailable(503), error(그 밖)
 */
export function summarize({ q, round, status, body, ms }) {
  const row = { id: q.id, round, status, ms: Math.round(ms), outcome: 'error', blocks: '', fixedOrder: false, verdicts: [], listKind: '', items: 0, refs: 0, lawRefs: 0, articleHit: null, lawHit: null, answerableOk: null, recordId: '', message: '', code: '', tried: null };
  if (status === 200 && body && typeof body === 'object') {
    const blocks = Array.isArray(body.blocks) ? body.blocks : [];
    const types = blocks.map((b) => b?.type);
    row.outcome = body.answerable ? 'answered' : (body.reason ?? 'unknown');
    row.blocks = types.map((t) => shortType[t] ?? String(t)).join(',');
    row.fixedOrder = types.length >= FIXED_ORDER.length - 1 && types.length <= FIXED_ORDER.length && types.every((t, i) => t === FIXED_ORDER[i]);
    const review = blocks.find((b) => b?.type === 'review');
    row.verdicts = (review?.rows ?? []).map((r) => r?.verdict);
    const pri = blocks.find((b) => b?.type === 'priorities');
    row.listKind = pri?.kind ?? '';
    row.items = pri?.items?.length ?? 0;
    const cites = Array.isArray(body.citations) ? body.citations : [];
    const laws = Array.isArray(body.lawCitations) ? body.lawCitations : [];
    row.refs = cites.length;
    row.lawRefs = laws.length;
    // 가지 조(제6조의2)는 제6조가 아니다
    row.articleHit = hit(q.expect?.articles, cites, ([code, n], c) => c?.policyCode === code && c?.number === n && !c?.branchNumber);
    row.lawHit = hit(q.expect?.laws, laws, ([name, jo], l) => lawKey(l?.lawName) === lawKey(name) && joIs(l?.label, jo));
    if (typeof q.expect?.answerable === 'boolean') row.answerableOk = Boolean(body.answerable) === q.expect.answerable;
    row.recordId = typeof body.id === 'string' ? body.id : '';
    return row;
  }
  const msg = typeof body?.message === 'string' ? body.message : Array.isArray(body?.message) ? body.message.join(', ') : '';
  row.message = msg.slice(0, 120);
  row.code = typeof body?.code === 'string' ? body.code : '';
  if (status === 502 && FORMAT_FAILED.test(msg)) row.outcome = 'format_failed';
  else if (status === 429) row.outcome = row.code ? 'quota' : 'throttled';
  else if (status === 503) row.outcome = 'unavailable';
  return row;
}

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/**
 * 답하기 단계에서 형식 미달로 다음 모델에 넘어간 질문 수 — api 로그를 맞췄을 때만(아니면 '-'). 조 고르기 단계의 형식 미달은
 * 답 모양과 상관없어 세지 않는다(단계·모델별 표에 따로). 셀 수 없던 행은 따로 붙인다 — 로그에서 줄을 찾지 못한 기록 '(로그에 없음 n)',
 * 오류로 끝나 기록 id 를 찾지 못한 행 '(기록 id 없음 n)'(서버가 처리하기 전에 거절한 행은 빼고) — 모르는 것을 0 으로 세지 않게(T-207 검토)
 */
function formatRetried(rs) {
  if (!rs.some((r) => typeof r.logged === 'boolean')) return '-';
  const answerFormat = (e) => {
    const t = triedKind(e);
    return t.step === 'answer' && t.kind === 'format';
  };
  const n = rs.filter((r) => r.logged && r.tried.some(answerFormat)).length;
  const missing = rs.filter((r) => r.logged === false).length;
  const noId = rs.filter((r) => r.logged === null && !refusedBefore(r)).length;
  const notes = [...(missing ? [`로그에 없음 ${missing}`] : []), ...(noId ? [`기록 id 없음 ${noId}`] : [])];
  return notes.length ? `${n} (${notes.join(', ')})` : n;
}

/**
 * 질문별 집계 — 보낸 수, 처리 안 됨(4xx), 답함, 블록 순서, 형식 미달로 끝남(502), 답하기 단계에서 형식 미달로 다른 모델에
 * 넘어감(api 로그를 맞췄을 때만, 아니면 '-'), 근거 없음, 그 밖의 실패, 기대 적중, 걸린 시간 중앙값·최대(처리한 행만, 없으면 null)
 */
export function aggregate(rows) {
  const byId = new Map();
  for (const r of rows) byId.set(r.id, [...(byId.get(r.id) ?? []), r]);
  return [...byId.entries()].map(([id, rs]) => {
    const answered = rs.filter((r) => r.outcome === 'answered');
    const handled = rs.filter((r) => !refusedBefore(r));
    const count = (f) => rs.filter(f).length;
    const rate = (k) => {
      const scored = rs.filter((r) => r[k] !== null);
      return scored.length ? `${scored.filter((r) => r[k]).length}/${scored.length}` : '-';
    };
    const ms = handled.map((r) => r.ms);
    return {
      id,
      sent: rs.length,
      notProcessed: rs.length - handled.length,
      answered: answered.length,
      fixedOrder: answered.filter((r) => r.fixedOrder).length,
      formatFailed: count((r) => r.outcome === 'format_failed'),
      formatRetried: formatRetried(rs),
      noBasis: count((r) => r.outcome === 'no_basis' || r.outcome === 'no_candidates'),
      otherFailed: handled.filter((r) => OTHER_FAILED.includes(r.outcome)).length,
      articleHit: rate('articleHit'),
      lawHit: rate('lawHit'),
      answerableOk: rate('answerableOk'),
      medianMs: ms.length ? median(ms) : null,
      maxMs: ms.length ? Math.max(...ms) : null,
    };
  });
}
