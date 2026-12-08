import { describe, expect, it, vi } from 'vitest';
import { ASK_FORMAT_FAILED } from '../apps/api/src/ask/ask-provider';
import { aggregate, summarize, summaryTable } from '../scripts/ask-eval/lib.mjs';
import { toMarkdown } from '../scripts/ask-eval/report.mjs';
import { main } from '../scripts/ask-eval/run-ask-eval.mjs';
import { mergeTried, modelTally } from '../scripts/ask-eval/tried.mjs';
import { answered, deps, io, logLine, q2 } from './askEvalHarness';

/**
 * T-207 ⑤ 실측 도구의 집계 — 서버가 답하기 전에 거절한 요청(4xx)을 실패·걸린 시간에서 빼는 것, '형식 미달로 넘어감'을 답하기
 * 단계만 세고 셀 수 없던 행을 밝히는 것, 받은 api 로그가 비었을 때를 본다(T-207 검토).
 */

const ID1 = '0b6f3a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const ID2 = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
const QUOTA_429 = { message: '이번 달 회사의 규정 질문 한도를 모두 썼습니다.', code: 'AI_QA_MONTHLY_LIMIT' };

describe('처리 안 됨과 셀 수 없던 행 (T-207 ⑤ 검토)', () => {
  it('서버가 답하기 전에 거절한 요청(401·429)은 처리 안 됨으로 따로 세고 그 밖의 실패·걸린 시간에 넣지 않는다 (T-207)', () => {
    const rows = [
      summarize({ q: q2, round: 1, status: 200, body: answered(), ms: 1000 }),
      summarize({ q: q2, round: 2, status: 401, body: { message: 'Unauthorized' }, ms: 10 }),
      summarize({ q: q2, round: 3, status: 429, body: QUOTA_429, ms: 5 }),
      summarize({ q: q2, round: 4, status: 502, body: { message: 'AI 답변을 받지 못했습니다. 잠시 후 다시 물어 주세요.' }, ms: 3000 }),
    ];
    expect(aggregate(rows)[0]).toMatchObject({ sent: 4, notProcessed: 2, answered: 1, otherFailed: 1, medianMs: 2000, maxMs: 3000 });
    // 모두 처리 안 됨이면 잴 시간이 없다 — 0 초가 아니라 '-'
    const refused = [summarize({ q: q2, round: 1, status: 403, body: { message: '규정 질문이 꺼져 있습니다' }, ms: 7 })];
    expect(aggregate(refused)[0]).toMatchObject({ notProcessed: 1, otherFailed: 0, medianMs: null, maxMs: null });
    expect(summaryTable(aggregate(refused))).toContain('| Q2 | 1 | 1 | 0 | 0 | 0 | - | 0 | 0 | - | - | - | - | - |');
  });

  it('형식 미달로 넘어감은 답하기 단계만 센다 — 조 고르기의 형식 미달은 단계·모델별 표에만 (T-207)', () => {
    const rows = [
      summarize({ q: q2, round: 1, status: 200, body: answered({ id: ID1 }), ms: 1 }),
      summarize({ q: q2, round: 2, status: 200, body: answered({ id: ID2 }), ms: 1 }),
    ];
    const merged = mergeTried(rows, [logLine(ID1, 'select m1 JSON 아님'), logLine(ID2, 'select m1 한도, answer m2 길이 제한')].join('\n'));
    expect(aggregate(merged.rows)[0].formatRetried).toBe(1);
    expect(modelTally(merged.rows)).toContainEqual({ step: 'select', model: 'm1', format: 1, limit: 1, time: 0, offlist: 0, other: 0 });
  });

  it('기록 id 를 찾지 못한 오류 행은 세지 못했다고 밝힌다 — 서버가 답하기 전에 거절한 행은 넣지 않는다 (T-207)', () => {
    const rows = [
      summarize({ q: q2, round: 1, status: 200, body: answered({ id: ID1 }), ms: 1 }),
      summarize({ q: q2, round: 2, status: 502, body: { message: ASK_FORMAT_FAILED }, ms: 1 }),
      summarize({ q: q2, round: 3, status: 429, body: QUOTA_429, ms: 1 }),
    ];
    expect(aggregate(mergeTried(rows, logLine(ID1, 'answer m1 형식 미달')).rows)[0].formatRetried).toBe('1 (기록 id 없음 1)');
  });
});

describe('받은 api 로그가 비었을 때 (T-207 ⑤ 검토)', () => {
  const meta = { when: '2026-12-07T00:00:00Z', provider: 'freellmapi', rounds: 1, usedBefore: 1, usedAfter: 2, limit: 300, logSince: '2026-12-06T23:55:00Z', logUntil: '2026-12-07T00:15:00Z' };
  const saved = JSON.stringify({ meta, questions: [q2], rows: [summarize({ q: q2, round: 1, status: 200, body: answered({ id: ID1 }), ms: 1 })], answers: [] });
  const rebuildWith = async (log: string) => {
    const files: Record<string, string> = { '/tmp/r.md.json': saved, '/tmp/api.log': log };
    const writeFile = vi.fn();
    const { lines, io: o } = io();
    const code = await main(['--from', '/tmp/r.md.json', '--api-log', '/tmp/api.log', '--out', '/tmp/r2.md'], {}, o, deps(vi.fn(), { writeFile, readFile: (p: string) => files[p] }));
    return { code, said: lines.join('\n'), md: String(writeFile.mock.calls[0]?.[1]) };
  };

  it('빈 파일이면 맞추지 않고 1 로 끝낸다 — 받는 명령이 실패했는지 보게 하고, 기록을 로그에 없음으로 적지 않는다 (T-207)', async () => {
    const r = await rebuildWith('\n');
    expect(r.code).toBe(1);
    expect(r.said).toContain('api 로그 파일이 비었습니다 — 받는 명령(ssh)이 실패했는지');
    expect(r.md).toContain('api 로그를 아직 맞추지 않았다');
    expect(r.md).toContain("위 'api 로그 범위'로 받은 api 로그로");
    expect(r.md).not.toContain('| 로그에 없음 |');
  });

  it('재료에 api 로그 범위가 없으면(범위를 넣기 전의 재료) 실행 시각 앞뒤로 넉넉히 받으라고 쓴다 (T-207)', () => {
    const rows = [summarize({ q: q2, round: 1, status: 200, body: answered({ id: ID1 }), ms: 1 })];
    const old = { ...meta, logSince: undefined, logUntil: undefined };
    const md = toMarkdown({ meta: old, rows, summary: aggregate(rows), questions: [q2], answers: [] });
    expect(md).toContain('실행 시각 앞뒤로 넉넉히 받은 api 로그로');
    expect(md).not.toContain("위 'api 로그 범위'로");
  });

  it("줄은 있는데 '넘어간 시도' 줄이 하나도 없으면 그렇다고 알리고 1 로 끝낸다 (T-207)", async () => {
    const r = await rebuildWith('api-1  | [Nest] 7  - 12/07/2026, 3:04:05 PM     LOG [RouterExplorer] Mapped {/api/ask, POST} route\n');
    expect(r.code).toBe(1);
    expect(r.said).toContain("api 로그에 '넘어간 시도' 줄이 하나도 없습니다");
    expect(r.md).toContain('이 실행의 기록 1건이 api 로그에 하나도 없다');
  });
});
