import { describe, expect, it, vi } from 'vitest';
import { aggregate, parseArgs, summarize, toMarkdown } from '../scripts/ask-eval/lib.mjs';
import { IN_PROGRESS, main } from '../scripts/ask-eval/run-ask-eval.mjs';
import { mergeTried, modelTable, modelTally, triedByRecord, triedKind } from '../scripts/ask-eval/tried.mjs';
import { ENV, answered, deps, fakeServer, io, lastSaved, logLine, q2, set, writtenReport } from './askEvalHarness';

/**
 * T-207 ⑤ 실측 도구 — 모델이 칸을 못 채워 다음 모델로 넘어간 일을 api 로그(ask-failure.ts logTried)로 세는 것, 받은 데까지
 * 보고서를 남기고 멈추는 조건(한도·503 이어짐·응답 없음), 질문 사이 쉬기, 앞 실행의 재료로 보고서를 다시 만드는 것을 본다.
 */

const ID1 = '0b6f3a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const ID2 = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
const ID3 = '3c2b1a0f-9e8d-4c7b-a6f5-e4d3c2b1a0f9';

describe('넘어간 시도 로그 읽기 (T-207 ⑤)', () => {
  it('기록 id 별로 모으고 색 코드·컨테이너 머리는 걷으며, 다른 줄은 지나치고 같은 id 는 뒤 줄로 (T-207)', () => {
    const text = [logLine(ID1, 'select m1 한도'), 'api-1  | 다른 줄', logLine(ID2, 'answer m1 형식 미달, answer m2 JSON 아님'), logLine(ID1, 'answer m1 시간 초과')].join('\n');
    expect([...triedByRecord(text)]).toEqual([
      [ID1, ['answer m1 시간 초과']],
      [ID2, ['answer m1 형식 미달', 'answer m2 JSON 아님']],
    ]);
    expect(triedByRecord('').size).toBe(0);
    // 기록 id 가 uuid 가 아니면 이 줄이 아니다
    expect(triedByRecord('질문 기록 rec-1 — 넘어간 시도: answer m1 한도').size).toBe(0);
  });

  it('까닭을 형식·한도·시간·허용 밖·그 밖으로 가른다 — 서버가 남기는 문구 그대로 (T-207)', () => {
    const kinds = ['answer m1 형식 미달', 'answer m1 JSON 아님', 'answer m1 길이 제한', 'select m2 한도', 'answer m3 시간 초과', 'answer 시간 상한', 'select m1 허용 밖 제공사', 'answer m1 HTTP 500', 'answer m1 거절', 'answer m1 목록 밖 모델(x)', '엉뚱한 글'].map((e) => [
      triedKind(e).model,
      triedKind(e).kind,
    ]);
    expect(kinds).toEqual([
      ['m1', 'format'],
      ['m1', 'format'],
      ['m1', 'format'],
      ['m2', 'limit'],
      ['m3', 'time'],
      ['-', 'time'],
      ['m1', 'offlist'],
      ['m1', 'other'],
      ['m1', 'other'],
      ['m1', 'other'],
      ['-', 'other'],
    ]);
  });

  it('단계·모델별로 세어 형식 미달이 많은 순으로 표를 만든다 — 조 고르기와 답하기는 따로 (T-207)', () => {
    const tally = modelTally([{ tried: ['answer a 한도', 'answer b 형식 미달', 'select a 한도'] }, { tried: ['answer b JSON 아님', 'answer a 형식 미달'] }, { tried: null }]);
    expect(tally).toEqual([
      { step: 'answer', model: 'b', format: 2, limit: 0, time: 0, offlist: 0, other: 0 },
      { step: 'answer', model: 'a', format: 1, limit: 1, time: 0, offlist: 0, other: 0 },
      { step: 'select', model: 'a', format: 0, limit: 1, time: 0, offlist: 0, other: 0 },
    ]);
    expect(modelTable(tally).split('\n')).toEqual([
      '| 단계 | 모델 | 형식 미달 | 한도 | 시간 | 허용 밖 제공사 | 그 밖 |',
      '|---|---|---|---|---|---|---|',
      '| answer | b | 2 | 0 | 0 | 0 | 0 |',
      '| answer | a | 1 | 1 | 0 | 0 | 0 |',
      '| select | a | 0 | 1 | 0 | 0 | 0 |',
    ]);
  });

  it('실행 결과에 맞추면 줄이 있는 기록은 그 시도(\'없음\'이면 빈 목록), 줄이 없는 기록은 로그에 없음, 기록 id 가 없는 행은 null — 받은 행은 그대로 (T-207)', () => {
    const rows = [
      summarize({ q: q2, round: 1, status: 200, body: answered({ id: ID1 }), ms: 1 }),
      summarize({ q: q2, round: 2, status: 200, body: answered({ id: ID2 }), ms: 1 }),
      summarize({ q: q2, round: 3, status: 200, body: answered({ id: ID3 }), ms: 1 }),
      summarize({ q: q2, round: 4, status: 502, body: { message: '정해진 모양으로 받지 못했습니다' }, ms: 1 }),
    ];
    const other = '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d';
    const merged = mergeTried(rows, [logLine(ID1, 'answer m1 형식 미달'), logLine(ID2, '없음'), logLine(other, 'answer m1 형식 미달, answer m2 형식 미달')].join('\n'));
    expect(merged.rows.map((r: { logged: unknown; tried: unknown }) => [r.logged, r.tried])).toEqual([
      [true, ['answer m1 형식 미달']],
      [true, []],
      [false, null],
      [null, null],
    ]);
    expect(merged.missing).toBe(1);
    expect(merged.unmatched).toEqual([['answer m1 형식 미달', 'answer m2 형식 미달']]);
    expect(rows.every((r) => r.tried === null)).toBe(true);
    // 질문별 집계의 '형식 미달로 넘어감' — 로그를 맞추기 전에는 '-', 줄이 없는 기록은 세지 않고 그 수를 붙인다
    expect(aggregate(rows)[0].formatRetried).toBe('-');
    expect(aggregate(merged.rows)[0]).toMatchObject({ formatRetried: '1 (로그에 없음 1, 기록 id 없음 1)', formatFailed: 1 });
    // 로그에 하나도 없으면 0 이 아니라 모른다는 것을 보인다
    expect(aggregate(mergeTried(rows, '').rows)[0].formatRetried).toBe('0 (로그에 없음 3, 기록 id 없음 1)');
  });

  it('보고서 — 맞추기 전에는 로그 범위와 맞추는 방법, 맞춘 뒤에는 단계·모델별 표와 이 실행의 것이 아닌 줄, 다 보내지 못했으면 그 까닭 (T-207)', () => {
    const meta = {
      when: '2026-12-07T00:00:00Z',
      provider: 'freellmapi',
      rounds: 1,
      usedBefore: 3,
      usedAfter: null,
      limit: 300,
      stopped: '월 한도(429)에 걸림',
      logSince: '2026-12-06T23:55:00Z',
      logUntil: '2026-12-07T00:15:00Z',
    };
    const rows = [summarize({ q: q2, round: 1, status: 200, body: answered({ id: ID1 }), ms: 1 })];
    const answers = [{ id: 'Q2', round: 1, outcome: 'answered', body: answered() }];
    const before = toMarkdown({ meta, rows, summary: aggregate(rows), questions: [q2], answers });
    for (const s of ['--from <이 보고서>.json --api-log <로그>', '- 다 보내지 못함: 월 한도(429)에 걸림', '3 → 알 수 없음 / 300', '- api 로그 범위: `--since 2026-12-06T23:55:00Z --until 2026-12-07T00:15:00Z`']) {
      expect(before, s).toContain(s);
    }
    const { rows: merged, unmatched } = mergeTried(rows, [logLine(ID1, 'select m1 한도, answer m1 형식 미달'), logLine(ID2, 'answer m2 길이 제한')].join('\n'));
    const after = toMarkdown({ meta, rows: merged, summary: aggregate(merged), questions: [q2], answers, unmatched });
    for (const s of ['| select | m1 | 0 | 1 | 0 | 0 | 0 |', '| answer | m1 | 1 | 0 | 0 | 0 | 0 |', '이 실행의 기록이 아닌 줄 1개', '| answer | m2 | 1 | 0 | 0 | 0 | 0 |', `| ${ID1} | select m1 한도, answer m1 형식 미달 |`]) {
      expect(after, s).toContain(s);
    }
    expect(after).not.toContain('--from <이 보고서>.json');
    // 줄을 찾았는데 넘어간 시도가 없으면 첫 모델이 받았다고 쓰고, 회차 칸은 '없음'
    const none = mergeTried(rows, logLine(ID1, '없음'));
    const plain = toMarkdown({ meta, rows: none.rows, summary: aggregate(none.rows), questions: [q2], answers, unmatched: none.unmatched });
    for (const s of ['줄을 찾은 기록은 모두 첫 모델이 받았다', `| ${ID1} | 없음 |`]) expect(plain, s).toContain(s);
    // 이 실행의 기록이 로그에 하나도 없으면 첫 모델이 받았다고 쓰지 않는다 — 로그가 실행 시각을 덮지 못한 것이다
    const lost = mergeTried(rows, logLine(ID2, '없음'));
    const empty = toMarkdown({ meta, rows: lost.rows, summary: aggregate(lost.rows), questions: [q2], answers, unmatched: lost.unmatched });
    for (const s of ['이 실행의 기록 1건이 api 로그에 하나도 없다', `| ${ID1} | 로그에 없음 |`]) expect(empty, s).toContain(s);
    expect(empty).not.toContain('첫 모델이 받았다');
  });
});

describe('법령 근거 적중 (T-207 ⑤)', () => {
  it('법령 이름의 가운뎃점(·ㆍ・‧)과 띄어쓰기 차이는 같은 이름으로 본다 — 다른 이름·조는 아니다 (T-207)', () => {
    const q3 = set.questions.find((q: { id: string }) => q.id === 'Q3');
    expect(q3.expect.laws[0][0]).toContain('ㆍ');
    const law = (lawName: string, label = '제12조제1항') => answered({ lawCitations: [{ ref: 'L1', lawName, label, scheduledOn: null }] });
    for (const name of ['남녀고용평등과 일·가정 양립 지원에 관한 법률', '남녀고용평등과 일ㆍ가정 양립 지원에 관한 법률', '남녀고용평등과  일・가정 양립 지원에 관한 법률']) {
      expect(summarize({ q: q3, round: 1, status: 200, body: law(name), ms: 1 }).lawHit, name).toBe(true);
    }
    expect(summarize({ q: q3, round: 1, status: 200, body: law('남녀고용평등과 일가정 양립 지원에 관한 법률'), ms: 1 }).lawHit).toBe(false);
    expect(summarize({ q: q3, round: 1, status: 200, body: law('남녀고용평등과 일·가정 양립 지원에 관한 법률', '제13조'), ms: 1 }).lawHit).toBe(false);
  });
});

describe('실측 실행 — 멈춤과 다시 만들기 (T-207 ⑤)', () => {
  it('인자 — 보내려면 --out 이 있어야 하고, 쉬기는 0~600초, api 로그는 --from 과, --from 은 --out 과 함께이며 보내기 인자와 섞지 않는다 (T-207)', () => {
    expect(parseArgs(['--pace', '2.5', '--out', 'r.md'])).toMatchObject({ opts: { paceMs: 2500, out: 'r.md' } });
    for (const bad of [['--pace', '-1'], ['--pace', '601'], ['--pace', 'x']]) expect(parseArgs(bad)).toEqual({ error: '--pace 는 0~600 초입니다' });
    // 보고서 없이 보내면 한도만 쓰고 채점할 답 본문과 기록 id 가 남지 않는다 — 계획(--plan)·도움말은 보내지 않아 필요 없다
    expect(parseArgs([])).toMatchObject({ error: expect.stringContaining('--out 이 필요합니다') });
    expect(parseArgs(['--rounds', '3', '--pace', '30'])).toMatchObject({ error: expect.stringContaining('--out 이 필요합니다') });
    expect(parseArgs(['--plan'])).toMatchObject({ opts: { plan: true, out: null } });
    expect(parseArgs(['--help'])).toMatchObject({ opts: { help: true } });
    expect(parseArgs(['--api-log', 'a.log'])).toMatchObject({ error: expect.stringContaining('--api-log 는 --from 과 함께') });
    expect(parseArgs(['--from', 'r.md.json'])).toMatchObject({ error: expect.stringContaining('--from 에는 --out 이 필요합니다') });
    expect(parseArgs(['--from', 'r.md.json', '--api-log', 'a.log', '--out', 'r2.md'])).toMatchObject({ opts: { from: 'r.md.json', apiLog: 'a.log', out: 'r2.md' } });
    // --from 은 보내지 않는다 — 보내기 인자를 주면 쓰지 않는다고 알린다(되돌려 보낸 줄 알지 않게)
    for (const flag of [['--rounds', '3'], ['--only', 'Q1'], ['--pace', '30'], ['--plan']]) {
      expect(parseArgs(['--from', 'r.md.json', ...flag, '--out', 'r2.md']), flag[0]).toMatchObject({ error: expect.stringContaining(`${flag[0]} 는 쓰지 않습니다`) });
    }
  });

  it('사용량 503 이 세 번 이어지면 남은 질문을 보내지 않고 받은 데까지 보고서를 쓴다 — 사이에 답이 있으면 이어 간다 (T-207)', async () => {
    let n = 0;
    const busy = { status: 503, body: { message: '무료 AI 사용량이 지금 모두 찼습니다. 잠시 후 다시 물어 주세요.' } };
    // 1 503, 2 답, 3·4·5 503 → 다섯째에서 멈춘다(여섯째부터 보내지 않음)
    const { asked, fetchImpl } = fakeServer({ ask: () => (++n === 2 ? { status: 200, body: answered() } : busy) });
    const { lines, io: o } = io();
    const writeFile = vi.fn();
    const now = () => Date.parse('2026-12-07T00:10:00Z');
    expect(await main(['--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile, now }))).toBe(1);
    expect(asked()).toHaveLength(5);
    expect(lines.join('\n')).toContain('멈춥니다(사용량 503 이 3번 이어짐)');
    expect(lines.join('\n')).toContain('--pace 를 늘리거나');
    // 재료는 보내기 전·질문마다·끝에 쓰고 보고서는 끝에 한 번
    expect(writeFile.mock.calls.map((c) => c[0])).toEqual([...Array(7).fill('/tmp/r.md.json'), '/tmp/r.md']);
    expect(JSON.parse(writeFile.mock.calls[0][1]).meta).toEqual({ when: null, stopped: '보내기 전' });
    expect(JSON.parse(writeFile.mock.calls[3][1])).toMatchObject({ meta: { stopped: IN_PROGRESS, logSince: '2026-12-06T23:55:00Z', logUntil: '2026-12-07T00:15:00Z' }, rows: [{}, {}, {}] });
    expect(writtenReport(writeFile)).toContain('- 다 보내지 못함: 사용량 503 이 3번 이어짐');
    expect(writtenReport(writeFile)).toContain('- api 로그 범위: `--since 2026-12-06T23:55:00Z --until 2026-12-07T00:15:00Z`');
    const saved = lastSaved(writeFile);
    expect(saved.meta).toMatchObject({
      when: '2026-12-07T00:00:00Z',
      endedAt: '2026-12-07T00:10:00.000Z',
      logSince: '2026-12-06T23:55:00Z',
      logUntil: '2026-12-07T00:15:00Z',
      stopped: '사용량 503 이 3번 이어짐',
      usedBefore: 10,
      usedAfter: 10,
    });
    expect(saved.rows).toHaveLength(5);
    expect(saved.questions.map((q: { id: string }) => q.id)).toEqual(set.questions.map((q: { id: string }) => q.id));
    expect(lines.join('\n')).toContain('--since 2026-12-06T23:55:00Z --until 2026-12-07T00:15:00Z 로 받아');
    // 답한 모델을 볼 점검 SQL 도 같은 범위로 — 회사 코드(환경변수 값)는 출력하지 않는다
    const sqlArgs = 'since=2026-12-06T23:55:00Z until=2026-12-07T00:15:00Z tenant=<시연 회사 코드>';
    expect(lines.join('\n')).toContain(`t207-ask-eval-models.sql ${sqlArgs}`);
    expect(writtenReport(writeFile)).toContain(sqlArgs);
    expect(lines.join('\n')).not.toContain(`tenant=${ENV.VEDA_DEMO_TENANT}`);
  });

  it('응답을 받지 못하면(연결 끊김) 그 질문을 오류로 남기고 멈추며 받은 데까지 보고서를 쓴다 (T-207)', async () => {
    let n = 0;
    const { asked, fetchImpl } = fakeServer({
      ask: () => {
        if (++n === 2) throw new TypeError('fetch failed');
        return { status: 200, body: answered() };
      },
    });
    const { lines, io: o } = io();
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1,Q2,Q3', '--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile }))).toBe(1);
    expect(asked()).toHaveLength(2);
    expect(lines.join('\n')).toContain('멈춥니다(Q2 1회차의 응답을 받지 못함(fetch failed))');
    const saved = lastSaved(writeFile);
    expect(saved.rows.map((r: { id: string; status: number; outcome: string }) => [r.id, r.status, r.outcome])).toEqual([
      ['Q1', 200, 'answered'],
      ['Q2', 0, 'error'],
    ]);
    expect(writtenReport(writeFile)).toContain('응답을 받지 못함 — fetch failed');
  });

  it('끝난 뒤 한도를 읽지 못해도 받은 결과로 보고서를 쓴다 (T-207)', async () => {
    const { fetchImpl } = fakeServer({ askStatusAfter: () => ({ status: 500, body: { message: '서버 오류' } }) });
    const { lines, io: o } = io();
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1', '--out', '/tmp/r.md'], ENV, o, deps(fetchImpl, { writeFile }))).toBe(0);
    expect(lines.join('\n')).toContain('끝난 뒤 한도를 읽지 못했습니다');
    expect(writtenReport(writeFile)).toContain('10 → 알 수 없음 / 300');
  });

  it('--pace 는 앞 질문이 끝난 뒤 그만큼 쉬고 다음 질문을 보낸다 — 첫 질문 앞에서는 쉬지 않는다 (T-207)', async () => {
    const { fetchImpl } = fakeServer();
    const sleepImpl = vi.fn(() => Promise.resolve());
    expect(await main(['--only', 'Q1,Q2,Q3', '--pace', '20', '--out', '/tmp/r.md'], ENV, io().io, deps(fetchImpl, { sleepImpl, writeFile: vi.fn() }))).toBe(0);
    expect(sleepImpl.mock.calls.filter((c) => (c as unknown[])[0] === 20000)).toHaveLength(2);
  });

  it('--from 은 묻지 않고 앞 실행의 재료로 보고서를 다시 쓰고, --api-log 로 넘어간 시도를 맞춘다 (T-207)', async () => {
    const first = fakeServer({ ask: (b) => ({ status: 200, body: answered({ id: b.question === q2.question ? ID1 : ID2 }) }) });
    const writeFile = vi.fn();
    expect(await main(['--only', 'Q1,Q2', '--out', '/tmp/r.md'], ENV, io().io, deps(first.fetchImpl, { writeFile }))).toBe(0);
    const files: Record<string, string> = {
      '/tmp/r.md.json': JSON.stringify(lastSaved(writeFile)),
      '/tmp/api.log': [logLine(ID1, 'answer m1 형식 미달'), logLine(ID2, '없음')].join('\n'),
      '/tmp/old.log': logLine(ID3, '없음'),
      '/tmp/half.log': logLine(ID1, 'answer m1 형식 미달'),
    };
    const readFile = vi.fn((path: string) => {
      if (!(path in files)) throw new Error(`ENOENT: ${path}`);
      return files[path];
    });
    const again = fakeServer();
    const rewrite = vi.fn();
    const { lines, io: o } = io();
    expect(await main(['--from', '/tmp/r.md.json', '--api-log', '/tmp/api.log', '--out', '/tmp/r2.md'], {}, o, deps(again.fetchImpl, { writeFile: rewrite, readFile }))).toBe(0);
    expect(again.calls).toEqual([]);
    expect(lines[0]).toBe('api 로그: 줄을 찾은 기록 2/2건 · 넘어간 시도가 있던 기록 1건 · 이 실행의 기록이 아닌 줄 0개');
    expect(lines.join('\n')).not.toContain('ERR');
    expect(rewrite.mock.calls.map((c) => c[0])).toEqual(['/tmp/r2.md']);
    const md = rewrite.mock.calls[0][1] as string;
    for (const s of ['| Q2 | 1 | 0 | 1 | 1 | 0 | 1 |', '| Q1 | 1 | 0 | 1 | 1 | 0 | 0 |', '| answer | m1 | 1 | 0 | 0 | 0 | 0 |', q2.check]) expect(md, s).toContain(s);

    // 받은 로그가 실행 시각을 덮지 못했으면(이 실행의 기록이 하나도 없음) 보고서는 쓰되 1 로 끝내고 첫 모델이 받았다고 쓰지 않는다
    const old = io();
    const w1 = vi.fn();
    expect(await main(['--from', '/tmp/r.md.json', '--api-log', '/tmp/old.log', '--out', '/tmp/r3.md'], {}, old.io, deps(again.fetchImpl, { writeFile: w1, readFile }))).toBe(1);
    expect(old.lines.join('\n')).toContain('이 실행의 기록이 api 로그에 하나도 없습니다');
    expect(w1.mock.calls[0][1]).not.toContain('첫 모델이 받았다');
    expect(w1.mock.calls[0][1]).toContain('| Q2 | 1 | 0 | 1 | 1 | 0 | 0 (로그에 없음 1) |');
    // 일부만 있으면 0 으로 끝내되 세지 않은 수를 알린다
    const half = io();
    expect(await main(['--from', '/tmp/r.md.json', '--api-log', '/tmp/half.log', '--out', '/tmp/r4.md'], {}, half.io, deps(again.fetchImpl, { writeFile: vi.fn(), readFile }))).toBe(0);
    expect(half.lines.join('\n')).toContain('ERR api 로그에 줄이 없는 기록 1건은 세지 않았습니다');

    // 재료가 아니거나 읽지 못하면 쓰지 않고 2
    files['/tmp/bad.json'] = JSON.stringify({ meta: {}, rows: [] });
    for (const [args, msg] of [
      [['--from', '/tmp/none.json', '--out', '/tmp/x.md'], '앞 실행의 재료를 읽지 못했습니다'],
      [['--from', '/tmp/bad.json', '--out', '/tmp/x.md'], '앞 실행의 재료가 아닙니다'],
      [['--from', '/tmp/r.md.json', '--api-log', '/tmp/none.log', '--out', '/tmp/x.md'], 'api 로그를 읽지 못했습니다'],
      // 하나뿐인 재료나 받은 로그를 보고서로 덮지 않는다
      [['--from', '/tmp/r.md.json', '--out', '/tmp/r.md.json'], '--out 이 --from·--api-log 와 같은 파일입니다'],
      [['--from', '/tmp/r.md.json', '--api-log', '/tmp/api.log', '--out', '/tmp/../tmp/api.log'], '--out 이 --from·--api-log 와 같은 파일입니다'],
    ] as const) {
      const w = vi.fn();
      const out = io();
      expect(await main([...args], {}, out.io, deps(again.fetchImpl, { writeFile: w, readFile })), msg).toBe(2);
      expect(out.lines.join('\n'), msg).toContain(msg);
      expect(w, msg).not.toHaveBeenCalled();
    }
  });
});
