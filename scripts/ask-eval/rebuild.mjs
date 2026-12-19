// T-207 ⑤ 규정 질문 실측 — 앞 실행의 재료('<보고서>.json')로 보고서만 다시 만든다(run-ask-eval.mjs --from). 로그인하지 않는다.
// api 로그를 주면 '넘어간 시도' 줄을 기록 id 로 맞춘다(tried.mjs, 런북 7-9-1 9번).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { aggregate, summaryTable, toMarkdown } from './lib.mjs';
import { mergeTried } from './tried.mjs';

/**
 * @param {{ from: string, apiLog: string | null, out: string }} opts
 * @param {{ out: (s: string) => void, err: (s: string) => void }} io
 * @param {{ readFile?: (path: string) => string, writeFile?: (path: string, text: string) => void, exists?: (path: string) => boolean }} deps
 * @returns {number} 0 끝남, 1 api 로그가 비었거나 이 실행의 기록을 하나도 찾지 못함(보고서는 쓴다), 2 인자·재료·이미 있는 --out
 */
export function rebuild(opts, io, deps = {}) {
  // 하나뿐인 재료나 받은 로그를 보고서로 덮지 않는다
  if ([opts.from, opts.apiLog].filter(Boolean).some((p) => resolve(p) === resolve(opts.out))) {
    io.err('--out 이 --from·--api-log 와 같은 파일입니다 — 재료와 로그를 덮지 않게 다른 파일을 줍니다');
    return 2;
  }
  // 있는 파일도 덮지 않는다 — 다른 실행의 재료·보고서를 잃지 않게. 대소문자만 다른 --from 경로(macOS)도 여기서 막힌다(S11 마지막 검토)
  if ((deps.exists ?? existsSync)(opts.out)) {
    io.err(`--out 에 이미 파일이 있습니다(${opts.out}) — 앞 보고서·다른 실행의 재료를 덮지 않게 다른 이름을 줍니다`);
    return 2;
  }
  const read = deps.readFile ?? ((path) => readFileSync(path, 'utf8'));
  let saved;
  try {
    saved = JSON.parse(read(opts.from));
  } catch (e) {
    io.err(`앞 실행의 재료를 읽지 못했습니다: ${e.message}`);
    return 2;
  }
  if (!saved?.meta || typeof saved.meta !== 'object' || ![saved.rows, saved.answers, saved.questions].every(Array.isArray)) {
    io.err('앞 실행의 재료가 아닙니다 — 실행이 --out 옆에 쓴 <보고서>.json 을 줍니다');
    return 2;
  }
  let rows = saved.rows;
  let unmatched;
  let code = 0;
  if (opts.apiLog) {
    let text;
    try {
      text = read(opts.apiLog);
    } catch (e) {
      io.err(`api 로그를 읽지 못했습니다: ${e.message}`);
      return 2;
    }
    if (!/\S/.test(text)) {
      // 빈 파일은 맞추지 않는다 — 받는 명령(ssh)이 실패해도 '> 파일'이 빈 파일을 만든다. 모든 기록을 '로그에 없음'으로 적지 않게
      io.err('api 로그 파일이 비었습니다 — 받는 명령(ssh)이 실패했는지 봅니다(실패했으면 그 오류가 터미널에 나왔다). 다시 받은 뒤 돌립니다.');
      code = 1;
    } else {
      let missing;
      ({ rows, unmatched, missing } = mergeTried(rows, text));
      const withId = rows.filter((r) => typeof r.logged === 'boolean').length;
      io.out(
        `api 로그: 줄을 찾은 기록 ${withId - missing}/${withId}건 · 넘어간 시도가 있던 기록 ${rows.filter((r) => r.tried?.length).length}건 · 이 실행의 기록이 아닌 줄 ${unmatched.length}개`,
      );
      if (withId && missing === withId) {
        io.err(
          unmatched.length
            ? '이 실행의 기록이 api 로그에 하나도 없습니다 — 보고서 머리의 api 로그 범위로 받았는지, 그사이 api 컨테이너를 다시 만들지 않았는지 봅니다.'
            : "api 로그에 '넘어간 시도' 줄이 하나도 없습니다 — api 컨테이너의 로그를 받았는지, 보고서 머리의 범위로 받았는지, 그사이 api 컨테이너를 다시 만들지 않았는지 봅니다.",
        );
        code = 1;
      } else if (missing) {
        io.err(`api 로그에 줄이 없는 기록 ${missing}건은 세지 않았습니다 — 로그 범위를 확인합니다.`);
      }
    }
  }
  const summary = aggregate(rows);
  io.out(summaryTable(summary));
  (deps.writeFile ?? writeFileSync)(opts.out, toMarkdown({ meta: saved.meta, rows, summary, questions: saved.questions, answers: saved.answers, unmatched }));
  io.out(`보고서: ${opts.out}`);
  return code;
}
