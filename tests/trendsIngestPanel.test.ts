import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import RegulatoryIngestPanel from '../apps/web/src/components/platform/RegulatoryIngestPanel';
import { REGULATORY_ADMIN_RUNS_KEY, REGULATORY_ADMIN_STATUS_KEY, type RegulatoryRun } from '../apps/web/src/api/regulatoryAdmin';
import {
  INGEST_STATE_CLASS,
  RUN_ERROR_MAX,
  ingestSourceState,
  pollsRuns,
  runFailure,
  runFailureNotice,
  runOutcome,
  runResultNotice,
  runStatusBadge,
  shortError,
} from '../apps/web/src/lib/regulatoryIngest';
import { en, failQuery, inside, ko, notStarted, render, source, t, textOf } from './trendsKit';

/*
 * 통합 관리의 입법 동향 수집 패널(T-243, SRS LAW-31) — 원천 상태(설정 필요·멈춤), 지금 수집, 실행 이력.
 * 판정은 lib/regulatoryIngest 의 순수 함수, 그리기는 조회 캐시를 채워 본다. 누르는 동작은 서버가 필요해 통합 뒤에 확인한다.
 */
const ROOT = join(__dirname, '..');
const src = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const run = (over: Partial<RegulatoryRun> = {}): RegulatoryRun => ({
  id: 'run-1',
  source: 'assembly_bill',
  trigger: 'schedule',
  status: 'succeeded',
  startedAt: '2026-12-19T00:00:00.000Z',
  finishedAt: '2026-12-19T00:03:10.000Z',
  fetchedCount: 1520,
  newCount: 12,
  changedCount: 7,
  eventCount: 19,
  error: null,
  ...over,
});

describe('원천 상태 판정 (T-243)', () => {
  it('인증키가 없으면 설정 필요 — 멈춤이나 성공 기록보다 먼저 알린다(멈춘 까닭이 그것이다)', () => {
    expect(ingestSourceState(notStarted('assembly_bill', false))).toBe('needsConfig');
    expect(ingestSourceState(source('assembly_bill', { configured: false, stale: true }))).toBe('needsConfig');
    expect(ingestSourceState(source('assembly_bill', { configured: false }))).toBe('needsConfig');
  });

  it('36시간 넘게 성공이 없으면 멈춤, 성공한 적이 없으면 성공 기록 없음, 그 밖은 정상', () => {
    expect(ingestSourceState(source('moleg_law', { stale: true }))).toBe('stale');
    expect(ingestSourceState(notStarted('moleg_law', true))).toBe('never');
    expect(ingestSourceState(source('moleg_law'))).toBe('ok');
  });

  it('상태마다 이름과 서로 다른 색이 있다', () => {
    const states = ['needsConfig', 'stale', 'never', 'ok'] as const;
    expect(states.map((s) => ko[`regulatory.admin.state.${s}`])).toEqual(['설정 필요', '멈춤', '성공 기록 없음', '정상']);
    expect(new Set(states.map((s) => INGEST_STATE_CLASS[s])).size).toBe(4);
    expect(INGEST_STATE_CLASS.stale).toContain('red');
    expect(INGEST_STATE_CLASS.ok).toContain('green');
  });
});

describe('실행 결과와 실패의 갈래 (T-243)', () => {
  it('실행 상태 배지 — 진행 중·성공·실패·설정 필요, 모르는 값은 성공처럼 칠하지 않고 그 값을 그대로 보인다', () => {
    expect((['running', 'succeeded', 'failed', 'not_configured'] as const).map((s) => ko[runStatusBadge(s).labelKey ?? ''])).toEqual(['진행 중', '성공', '실패', '설정 필요']);
    expect(runStatusBadge('succeeded').className).toContain('green');
    expect(runStatusBadge('failed').className).toContain('red');
    const odd = runStatusBadge('partial');
    expect(odd.labelKey).toBeNull();
    expect(odd.className).not.toMatch(/green|red/);
    // 물려받은 이름(constructor 등)을 아는 상태로 읽지 않는다
    expect(runStatusBadge('constructor').labelKey).toBeNull();
  });

  const MATCH = { events: 14, tenants: 3, items: 5, notified: 2, failed: 0 };
  const TWO = [run(), run({ id: 'r2', source: 'moleg_law' })];

  it('지금 수집 한 번의 요약 — 실패가 하나라도 있으면 오류, 모두 설정 필요면 안내, 아니면 성공', () => {
    expect(runOutcome({ runs: TWO, match: MATCH })).toEqual({ ok: 2, failed: 0, skipped: 0, variant: 'success' });
    expect(runOutcome({ runs: [run(), run({ id: 'r2', status: 'failed' })], match: MATCH })).toEqual({ ok: 1, failed: 1, skipped: 0, variant: 'error' });
    expect(runOutcome({ runs: [run({ status: 'not_configured' }), run({ id: 'r2', status: 'not_configured' })], match: MATCH })).toEqual({ ok: 0, failed: 0, skipped: 2, variant: 'info' });
    expect(runOutcome({ runs: [run(), run({ id: 'r2', status: 'not_configured' })], match: MATCH }).variant).toBe('success');
    expect(runOutcome({ runs: [], match: MATCH }).variant).toBe('info');
  });

  it('수집은 됐어도 회사별 맞추기를 끝내지 못했거나(match 가 null) 실패한 회사가 있으면 오류다 — 검토 항목·알림이 덜 만들어졌다', () => {
    expect(runOutcome({ runs: TWO, match: null }).variant).toBe('error');
    expect(runOutcome({ runs: TWO, match: { ...MATCH, failed: 1 } }).variant).toBe('error');
    // 모두 설정 필요여도 맞추기가 끝나지 못한 것은 안내가 아니라 오류다
    expect(runOutcome({ runs: [run({ status: 'not_configured' })], match: null }).variant).toBe('error');
  });

  it('지금 수집의 결과 알림 — 수집 한 줄과 회사별 맞추기 한 줄(실패한 회사 수까지)을 줄을 바꿔 잇는다', () => {
    expect(runResultNotice({ runs: TWO, match: MATCH }, t)).toEqual({
      message: '수집을 마쳤습니다. 성공 2 · 실패 0 · 설정 필요 0\n회사별 맞추기: 변경 기록 14건, 검토 항목 5건, 알림 2건, 실패 0곳',
      variant: 'success',
    });
    expect(runResultNotice({ runs: TWO, match: { ...MATCH, failed: 2 } }, t)).toEqual({
      message: '수집을 마쳤습니다. 성공 2 · 실패 0 · 설정 필요 0\n회사별 맞추기: 변경 기록 14건, 검토 항목 5건, 알림 2건, 실패 2곳',
      variant: 'error',
    });
  });

  it("알림 창은 문구의 줄 바꿈을 살린다 — '… 설정 필요 0 회사별 맞추기'처럼 두 줄이 한 문장으로 붙어 읽히지 않게", () => {
    // 서버 그리기에서는 zustand 가 처음 상태(빈 목록)만 읽어 알림 창을 그릴 수 없다 — 문구를 그리는 줄을 본다
    const host = src('apps/web/src/components/ui/ToastHost.tsx');
    expect(host).toMatch(/<p className="[^"]*\bwhitespace-pre-line\b[^"]*">\{item\.message\}<\/p>/);
  });

  it("맞추기 결과가 없으면 끝내지 못했다고 알리고 '회사별 맞추기 다시 돌리기'를 누르게 한다 — 수집만 됐다고 넘어가지 않는다", () => {
    const notice = runResultNotice({ runs: TWO, match: null }, t);
    expect(notice.variant).toBe('error');
    expect(notice.message).toBe(
      "수집을 마쳤습니다. 성공 2 · 실패 0 · 설정 필요 0\n회사별 맞추기는 끝내지 못했습니다. 검토 항목과 알림이 빠졌을 수 있으니 '회사별 맞추기 다시 돌리기'를 눌러 주세요.",
    );
    // 안내가 가리키는 버튼 이름이 실제 버튼과 같다
    expect(ko['regulatory.admin.runMatchFailed']).toContain(`'${ko['regulatory.admin.match']}'`);
    expect(en['regulatory.admin.runMatchFailed']).toContain(`“${en['regulatory.admin.match']}”`);
  });

  it('겹친 실행(409)은 안내로, 응답을 받지 못한 것(대기 시간 초과·연결 끊김·앞단의 502·504)은 "계속되고 있을 수 있다"로 가른다', () => {
    expect(runFailure({ response: { status: 409 } })).toBe('conflict');
    expect(runFailure({ response: { status: 504 } })).toBe('timeout');
    expect(runFailure({ response: { status: 502 } })).toBe('timeout');
    for (const code of ['ECONNABORTED', 'ETIMEDOUT', 'ERR_NETWORK']) expect(runFailure({ code }), code).toBe('timeout');
  });

  it('서버가 오류로 답했거나 요청과 상관없는 오류는 실패다 — 계속되고 있다고 잘못 알리지 않는다', () => {
    for (const status of [400, 401, 403, 500, 503]) expect(runFailure({ response: { status } }), String(status)).toBe('error');
    expect(runFailure({ code: 'ECONNABORTED', response: { status: 500 } })).toBe('error');
    expect(runFailure(new Error('boom'))).toBe('error');
    expect(runFailure({ code: 'ERR_CANCELED' })).toBe('error');
    expect(runFailure(null)).toBe('error');
    expect(runFailure(undefined)).toBe('error');
  });

  it('실패 알림 — 겹친 실행은 서버가 적어 준 까닭을 안내로, 응답 없음은 앞단의 본문을 쓰지 않고 정해 둔 안내로, 그 밖은 서버 문구를 오류로', () => {
    const texts = { conflict: '겹침', timeout: '응답 없음', error: '실패' };
    const busy = '입법 동향 검토 항목을 다른 작업이 고치는 중입니다 — 잠시 뒤 다시 시도하세요.';
    expect(runFailureNotice({ response: { status: 409, data: { message: busy } } }, texts)).toEqual({ message: busy, variant: 'info' });
    expect(runFailureNotice({ response: { status: 409 } }, texts)).toEqual({ message: '겹침', variant: 'info' });
    expect(runFailureNotice({ response: { status: 504, data: '<html><h1>504 Gateway Time-out</h1></html>' } }, texts)).toEqual({ message: '응답 없음', variant: 'info' });
    expect(runFailureNotice({ response: { status: 502, data: { message: 'Bad Gateway' } } }, texts)).toEqual({ message: '응답 없음', variant: 'info' });
    expect(runFailureNotice({ code: 'ECONNABORTED' }, texts)).toEqual({ message: '응답 없음', variant: 'info' });
    expect(runFailureNotice({ response: { status: 400, data: { message: ['source 가 올바르지 않습니다.'] } } }, texts)).toEqual({ message: 'source 가 올바르지 않습니다.', variant: 'error' });
    // 서버 기본 문구는 할 일을 알려 주지 않는다 — 정해 둔 안내로 바꾼다
    expect(runFailureNotice({ response: { status: 500, data: { statusCode: 500, message: 'Internal server error' } } }, texts)).toEqual({ message: '실패', variant: 'error' });
    expect(runFailureNotice(new Error('boom'), texts)).toEqual({ message: '실패', variant: 'error' });
  });
});

describe('실행 이력의 오류 문구 줄이기 (T-243)', () => {
  it('여러 줄을 한 줄로 줄이고 정해진 길이에서 자른다', () => {
    expect(shortError('  첫 줄\n   둘째 줄\t셋째  ')).toBe('첫 줄 둘째 줄 셋째');
    const long = shortError('가'.repeat(500));
    expect(long).toHaveLength(RUN_ERROR_MAX);
    expect(long?.endsWith('…')).toBe(true);
    expect(shortError('가'.repeat(RUN_ERROR_MAX))).toBe('가'.repeat(RUN_ERROR_MAX));
    expect(shortError('abcdef', 4)).toBe('abc…');
  });

  it('오류가 없으면 아무것도 그리지 않는다', () => {
    for (const empty of [null, undefined, '', '  \n ']) expect(shortError(empty)).toBeNull();
  });

  it('주소에 실린 인증값은 가려서 보인다 — OC, KEY, 그 밖의 key·token 쿼리 값', () => {
    const masked = shortError('GET https://www.law.go.kr/DRF/lawSearch.do?OC=t243-oc-value&target=eflaw&type=JSON failed: 500');
    expect(masked).toBe('GET https://www.law.go.kr/DRF/lawSearch.do?OC=***&target=eflaw&type=JSON failed: 500');
    expect(shortError('https://open.assembly.go.kr/portal/openapi/x?KEY=t243-key-value&pIndex=1')).toBe('https://open.assembly.go.kr/portal/openapi/x?KEY=***&pIndex=1');
    expect(shortError('url?serviceKey=abc123&x=1 url?access_token=zzz url?oc=lower')).toBe('url?serviceKey=***&x=1 url?access_token=*** url?oc=***');
    // 길게 잘려도 인증값이 앞부분에 남지 않는다
    expect(shortError(`OC=${'s'.repeat(300)}`)).toBe('OC=***');
  });

  it('인증값이 아닌 것은 건드리지 않는다', () => {
    expect(shortError('status=500 page=3 monkey business')).toBe('status=500 page=3 monkey business');
    expect(shortError('BLOC=1')).toBe('BLOC=1');
  });
});

describe('수집 패널 그리기 (T-243, SRS LAW-31)', () => {
  const SOURCES = [source('assembly_bill'), notStarted('moleg_law', false)];
  const draw = (seed?: (qc: QueryClient) => void) => render(createElement(RegulatoryIngestPanel), { path: '/admin', seed });
  const seeded = (sources: unknown, runs: RegulatoryRun[]) => (qc: QueryClient) => {
    qc.setQueryData(REGULATORY_ADMIN_STATUS_KEY, sources);
    qc.setQueryData(REGULATORY_ADMIN_RUNS_KEY, runs);
  };
  const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => textOf(m[1]));

  it('원천마다 상태 배지와 마지막 성공·문서 수를 그리고, 설정 필요인 원천에는 할 일을 적는다', () => {
    const html = draw(seeded(SOURCES, [run()]));
    expect(textOf(html)).toContain('입법 동향 수집');
    const bill = textOf(inside(html, 'regulatory-ingest-source-assembly_bill', '</li>'));
    expect(bill).toBe('열린국회정보 정상 마지막 성공 2026-12-19 10:02 문서 1,234건 이 원천만 수집');
    const law = textOf(inside(html, 'regulatory-ingest-source-moleg_law', '</li>'));
    expect(law).toBe('국가법령정보센터 설정 필요 문서 0건 이 원천만 수집 인증키가 서버에 없어 수집하지 않습니다. 서버 환경 변수에 키를 넣고 다시 실행하세요.');
  });

  it('멈춘 원천과 성공 기록이 없는 원천을 가른다', () => {
    const html = draw(seeded([source('assembly_bill', { stale: true, lastSuccessAt: '2026-12-17T01:00:00.000Z' }), notStarted('moleg_law', true)], []));
    const bill = textOf(inside(html, 'regulatory-ingest-source-assembly_bill', '</li>'));
    expect(bill).toContain('열린국회정보 멈춤 마지막 성공 2026-12-17 10:00');
    expect(bill).toContain('마지막 성공이 36시간을 넘었습니다. 서버 예약 작업과 아래 실행 이력의 오류를 확인하세요.');
    const law = textOf(inside(html, 'regulatory-ingest-source-moleg_law', '</li>'));
    expect(law).toContain('국가법령정보센터 성공 기록 없음');
    expect(law).toContain('성공한 수집이 아직 없습니다.');
  });

  it('지금 수집(전체·원천별)과 회사별 맞추기 버튼이 있고, 처음에는 잠겨 있지 않다', () => {
    const html = draw(seeded(SOURCES, []));
    expect(buttons(html)).toEqual(['전체 지금 수집', '회사별 맞추기 다시 돌리기', '이 원천만 수집', '이 원천만 수집']);
    expect(html).not.toMatch(/<button[^>]*disabled=""/);
    // 기다리는 동안의 안내는 실행 중에만 보인다
    expect(textOf(html)).not.toContain('수집은 몇 분 걸릴 수 있습니다.');
    expect(textOf(html)).toContain('아직 실행 기록이 없습니다.');
  });

  it('실행 이력 표 — 시각, 원천, 구분, 상태, 받은 수·새 문서·바뀐 문서·변경 기록, 오류', () => {
    const html = draw(seeded(SOURCES, [run(), run({ id: 'run-2', source: 'moleg_law', trigger: 'manual', status: 'not_configured', fetchedCount: 0, newCount: 0, changedCount: 0, eventCount: 0 })]));
    expect([...html.matchAll(/<th scope="col"[^>]*>([^<]+)<\/th>/g)].map((m) => m[1])).toEqual(['시각', '원천', '구분', '상태', '받은 수', '새 문서', '바뀐 문서', '변경 기록', '오류']);
    const rows = html.split('data-testid="regulatory-ingest-run"').slice(1).map((r) => textOf(`<tr ${r.split('</tr>')[0]}`));
    expect(rows).toEqual(['2026-12-19 09:00 열린국회정보 예약 성공 1,520 12 7 19', '2026-12-19 09:00 국가법령정보센터 수동 설정 필요 0 0 0 0']);
  });

  it('실패한 실행의 오류는 줄여서, 인증값을 가려서 보인다 — 풀이(title)에도 인증값이 없다', () => {
    const error = `GET https://www.law.go.kr/DRF/lawSearch.do?OC=t243-oc-value&target=eflaw failed\n${'원인 '.repeat(200)}`;
    const html = draw(seeded(SOURCES, [run({ status: 'failed', error })]));
    expect(html).not.toContain('t243-oc-value');
    expect(html).toContain('OC=***');
    const cell = html.match(/<td[^>]*text-red-700[^>]*>([^<]*)<\/td>/)?.[1] ?? '';
    expect(cell.replace(/&amp;/g, '&')).toHaveLength(RUN_ERROR_MAX);
    expect(cell.endsWith('…')).toBe(true);
    expect(textOf(html)).toContain('실패');
  });

  it('원천 상태·실행 이력을 받는 중과 받지 못했을 때를 그린다 — 받지 못하면 옛 상태를 지금 것처럼 보이지 않는다', () => {
    const pending = draw();
    expect(pending).toMatch(/<p[^>]*role="status"[^>]*>원천 상태를 불러오는 중…<\/p>/);
    expect(pending).toMatch(/<p[^>]*role="status"[^>]*>실행 이력을 불러오는 중…<\/p>/);
    const failed = draw((qc) => {
      failQuery(qc, REGULATORY_ADMIN_STATUS_KEY, [source('assembly_bill')]);
      failQuery(qc, REGULATORY_ADMIN_RUNS_KEY, [run()]);
    });
    expect(failed).toMatch(/<p[^>]*role="alert"[^>]*>원천 상태를 불러오지 못해 멈췄는지 알 수 없습니다\./);
    expect(failed).toMatch(/<p[^>]*role="alert"[^>]*>실행 이력을 불러오지 못했습니다\. 새로 고침해 보세요\.<\/p>/);
    expect(failed).not.toContain('regulatory-ingest-sources');
    expect(failed).not.toContain('regulatory-ingest-run"');
    // 상태를 몰라도 수집은 돌릴 수 있다
    expect(buttons(failed)).toEqual(['전체 지금 수집', '회사별 맞추기 다시 돌리기']);
  });
});

describe('수집 패널의 배선 (T-243)', () => {
  it('통합 관리 화면은 법령 동기화 패널 다음에 수집 패널을 그린다 — 큰 화면 파일에는 호출만 넣는다', () => {
    const page = src('apps/web/src/pages/PlatformAdminPage.tsx');
    expect(page).toContain("import RegulatoryIngestPanel from '../components/platform/RegulatoryIngestPanel';");
    expect(page.match(/<RegulatoryIngestPanel \/>/g)).toHaveLength(1);
    expect(page.indexOf('<RegulatoryIngestPanel />')).toBeGreaterThan(page.indexOf('<LawSyncPanel />'));
    expect(page).not.toContain('regulatory.admin.');
  });

  it('기다리는 동안 버튼을 모두 잠그고, 결과와 실패는 판정 함수가 정한 문구와 색으로 알린다', () => {
    const panel = src('apps/web/src/components/platform/RegulatoryIngestPanel.tsx');
    expect(panel).toContain('const busy = run.isPending || match.isPending;');
    // 수집 버튼 둘은 이력에 진행 중인 수집이 있는 동안에도 잠근다(아래 '지금 수집 중인 원천') — 기다리는 동안에는 셋 다
    expect(panel.match(/disabled=\{busy[^}]*\}/g)).toEqual(['disabled={busy || collecting.size > 0}', 'disabled={busy}', 'disabled={busy || collecting.has(s.code)}']);
    expect(panel).toContain('const notice = runResultNotice(result, t);');
    expect(panel).toContain('const notice = runFailureNotice(err, { conflict: t(keys.conflict), timeout: t(keys.timeout), error: t(keys.error) });');
    expect(panel.match(/toast\(notice\.message, notice\.variant, TOAST_LONG_MS\);/g)).toHaveLength(2);
    expect(panel).toContain("{ conflict: 'regulatory.admin.runConflict', timeout: 'regulatory.admin.runTimeout', error: 'regulatory.admin.runFailed' }");
    expect(panel).toContain("{ conflict: 'regulatory.admin.matchConflict', timeout: 'regulatory.admin.matchTimeout', error: 'regulatory.admin.matchFailed' }");
    // 수집·맞추기 뒤에는 상태·이력과 고객 화면의 요약·목록을 함께 다시 읽는다
    expect(panel.match(/onSettled: \(\) => void invalidateRegulatory\(qc\)/g)).toHaveLength(2);
    expect(REGULATORY_ADMIN_STATUS_KEY[0]).toBe('regulatory');
    expect(REGULATORY_ADMIN_RUNS_KEY[0]).toBe('regulatory');
  });

  it('진행 중인 실행이 있으면 이력을 다시 읽는다 — 내가 돌린 수집을 기다리는 동안에도', () => {
    const panel = src('apps/web/src/components/platform/RegulatoryIngestPanel.tsx');
    expect(panel).toContain('refetchInterval: (query) => (pollsRuns(query.state.data, run.isPending) ? POLL_MS : false),');
    expect(pollsRuns([run(), run({ id: 'r2', status: 'running' })], false)).toBe(true);
    expect(pollsRuns([run(), run({ id: 'r2', status: 'failed' })], false)).toBe(false);
    expect(pollsRuns([], false)).toBe(false);
    expect(pollsRuns(undefined, false)).toBe(false);
    expect(pollsRuns([run()], true)).toBe(true);
    expect(pollsRuns(undefined, true)).toBe(true);
  });
});
