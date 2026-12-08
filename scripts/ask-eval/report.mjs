// T-207 ⑤ 규정 질문 실측 — 콘솔·보고서의 표와 보고서 글. 네트워크·파일을 건드리지 않는 순수 함수다(lib.mjs 가 다시 내보낸다).
import { modelTable, modelTally } from './tried.mjs';

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
/** 초 — 잴 행이 없으면(모두 처리 안 됨) '-' */
const sec = (ms) => (typeof ms === 'number' ? (ms / 1000).toFixed(1) : '-');

/** 요약 표(마크다운) — 콘솔과 보고서가 같이 쓴다 */
export function summaryTable(summary) {
  const head =
    '| 질문 | 보냄 | 처리 안 됨 | 답함 | 블록 순서 맞음 | 형식 미달로 끝(502) | 형식 미달로 넘어감 | 근거 없음 | 그 밖의 실패 | 근거 조 적중 | 법령 근거 적중 | 답함 여부 맞음 | 중앙값 초 | 최대 초 |';
  const lines = summary.map(
    (s) =>
      `| ${s.id} | ${s.sent} | ${s.notProcessed} | ${s.answered} | ${s.fixedOrder} | ${s.formatFailed} | ${s.formatRetried} | ${s.noBasis} | ${s.otherFailed} | ${s.articleHit} | ${s.lawHit} | ${s.answerableOk} | ${sec(s.medianMs)} | ${sec(s.maxMs)} |`,
  );
  return [head, `|${'---|'.repeat(14)}`, ...lines].join('\n');
}

/** 답 본문을 읽을 글로 — 블록 순서 그대로, 검토 행은 칸을 ' / ' 로 잇는다 */
export function answerText(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.blocks)) return ['(답 본문 없음)'];
  const lines = [];
  for (const b of body.blocks) {
    if (b?.type === 'paragraph') lines.push(b.text, '');
    else if (b?.type === 'review') for (const r of b.rows ?? []) lines.push(`- [${r.verdict}] ${r.area} / ${r.law} / ${r.current} / ${r.advice}`);
    else if (b?.type === 'priorities') {
      lines.push('', `${b.kind === 'amend' ? '우선 개정 권고' : '핵심 정리'} ${b.items?.length ?? 0}건`);
      lines.push(...(b.items ?? []).map((it, i) => `${i + 1}. ${it.title} — ${it.detail}`), '');
    } else lines.push(`(${b?.type} 블록)`);
  }
  const cites = (body.citations ?? []).map((c) => `${c.ref} ${c.policyCode} ${c.label}`);
  const laws = (body.lawCitations ?? []).map((l) => `${l.ref} ${l.lawName} ${l.label}${l.scheduledOn ? ` (${l.scheduledOn} 시행 예정 개정)` : ''}`);
  lines.push(`- 근거 조문: ${cites.join(', ') || '없음'}`, `- 법령 근거: ${laws.join(', ') || '없음'}`);
  return lines;
}

/**
 * 단계·모델별 넘어간 시도 — api 로그를 맞췄으면(rows 의 logged 가 참·거짓) 이 실행의 기록에서 센다. 로그에서 줄을 찾지 못한
 * 기록은 세지 않고 그 수를 알린다 — 하나도 못 찾았으면 '첫 모델이 받았다'고 쓰지 않는다(받은 로그가 실행 시각을 덮지 못했다).
 * 이 실행의 기록이 아닌 줄(unmatched)은 따로 센다
 */
function triedSection(rows, unmatched, hasWindow) {
  const withId = rows.filter((r) => typeof r.logged === 'boolean');
  if (!withId.length && !unmatched) {
    const where = hasWindow ? "위 'api 로그 범위'로" : '실행 시각 앞뒤로 넉넉히';
    return [`api 로그를 아직 맞추지 않았다 — ${where} 받은 api 로그로 \`--from <이 보고서>.json --api-log <로그>\` 를 돌린다(런북 7-9-1 9번).`];
  }
  const found = withId.filter((r) => r.logged);
  const missing = withId.length - found.length;
  const out = [];
  if (withId.length && !found.length) {
    out.push(
      `이 실행의 기록 ${withId.length}건이 api 로그에 하나도 없다 — 로그가 위 범위를 덮는지, 그사이 api 컨테이너를 다시 만들지 않았는지 보고 다시 받는다. 넘어간 시도는 세지 않았다.`,
    );
  } else if (withId.length) {
    const tally = modelTally(found);
    out.push(`이 실행의 기록(줄을 찾은 ${found.length}건):`, '', tally.length ? modelTable(tally) : '넘어간 시도가 없다 — 줄을 찾은 기록은 모두 첫 모델이 받았다.');
    if (missing) out.push('', `api 로그에 줄이 없는 기록 ${missing}건은 세지 않았다 — 로그 범위를 확인한다.`);
  }
  const rest = unmatched ?? [];
  if (rest.length) {
    out.push(
      '',
      `이 실행의 기록이 아닌 줄 ${rest.length}개 — 같은 시간대 다른 질문(다른 사용자·회사)의 것이거나 기록 id 를 찾지 못한 오류 행의 것이다:`,
      '',
      modelTable(modelTally(rest.map((tried) => ({ tried })))),
    );
  }
  return out;
}

/** 회차별 표의 넘어간 시도 칸 */
const triedCell = (r) => (r.logged === true ? r.tried.join(', ') || '없음' : r.logged === false ? '로그에 없음' : '-');

/**
 * 보고서 — 실행 정보, 요약 표, 모델별 넘어간 시도, 회차별 결과(기록 id 포함), 질문마다 답 본문과 채점할 것.
 * 토큰·비밀번호는 넘겨받지 않는다. meta.stopped 가 있으면 다 보내지 못한 까닭이다
 */
export function toMarkdown({ meta, rows, summary, questions, answers, unmatched }) {
  const out = [
    `# 규정 질문 실측 (T-207 ⑤) — ${meta.when}`,
    '',
    `- 제공사: ${meta.provider ?? '알 수 없음'} · 회차: ${meta.rounds} · 질문: ${questions.length}개 · 회사 한도 사용 ${meta.usedBefore} → ${meta.usedAfter ?? '알 수 없음'} / ${meta.limit}`,
    ...(meta.stopped ? [`- 다 보내지 못함: ${meta.stopped}`] : []),
    ...(meta.logSince ? [`- api 로그 범위: \`--since ${meta.logSince} --until ${meta.logUntil}\`(서버 시계가 어긋나도 덮게 앞뒤로 5분 넓혔다)`] : []),
    `- 답한 모델은 API 가 내보내지 않는다. 아래 기록 id 를 점검 SQL \`scripts/oracle/sql/t207-ask-eval-models.sql\`${meta.logSince ? `(\`since=${meta.logSince} until=${meta.logUntil} tenant=<시연 회사 코드>\`)` : ''} 결과와 맞춰 본다(런북 7-6 방식).`,
    '',
    '## 요약',
    '',
    summaryTable(summary),
    '',
    '- 처리 안 됨: 서버가 답하기 전에 거절한 요청(401·403·429 등) — AI 를 부르지 않아 한도를 쓰지 않았고, 실패·걸린 시간에 세지 않는다.',
    '- 형식 미달로 끝(502): 고르기·답하기 어느 단계든 허용 모델이 모두 칸을 못 채워 끝난 질문.',
    '- 형식 미달로 넘어감: 답하기 단계에서 모델이 칸을 못 채워 다음 모델로 넘어간 일이 한 번이라도 있던 질문 수(그 끝이 502 여도 든다). api 로그를 맞춰야 센다. 조 고르기 단계의 형식 미달은 아래 단계·모델별 표에 있다. 괄호의 \'로그에 없음\'·\'기록 id 없음\'은 세지 못한 질문이다.',
    '',
    '## 단계·모델별 넘어간 시도',
    '',
    ...triedSection(rows, unmatched, Boolean(meta.logSince)),
    '',
    '## 회차별',
    '',
    '| 질문 | 회차 | 상태 | 결과 | 블록 | 판단 | 목록 | 근거 R·L | 초 | 기록 id | 넘어간 시도 | 메시지 |',
    `|${'---|'.repeat(12)}`,
    ...rows.map(
      (r) =>
        `| ${r.id} | ${r.round} | ${r.status} | ${r.outcome} | ${cell(r.blocks)} | ${cell(r.verdicts.join(', '))} | ${cell(r.listKind && `${r.listKind} ${r.items}`)} | ${r.refs}·${r.lawRefs} | ${sec(r.ms)} | ${r.recordId} | ${cell(triedCell(r))} | ${cell(r.message)} |`,
    ),
    '',
    '## 답 본문과 채점할 것',
  ];
  for (const q of questions) {
    out.push('', `### ${q.id} ${q.kind ?? ''} — ${q.question}`, '', `- 채점할 것: ${q.check ?? '-'}`);
    for (const a of answers.filter((x) => x.id === q.id)) out.push('', `#### ${a.round}회차 (${a.outcome})`, '', ...answerText(a.body));
  }
  return `${out.join('\n')}\n`;
}
