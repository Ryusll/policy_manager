import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'child_process';
import { randomUUID } from 'crypto';
import { api, createTenant, waitForApi } from './helpers';
import { quote } from './evidence-seed';
import { dropSeededLaws, holdRows, linksOf, seedLaw, seedPolicy, type SeededLaw, type SeededPolicy } from './law-bulk-seed';
import { sql } from './race';

/**
 * T-249 배포 뒤 기존 조문 일괄 찾기 — S15 반영 때 한 번 돌리는 명령(`law-find-backfill.cli.ts`)과, 옛 추천의 근거 채우기(화면의 찾기도 같은 함수).
 *
 * S15 마이그레이션은 기존 자료를 채우지 않는다 — 법령 언급(law_mentions)이 비어 있고, 반영 전 추천은 출처만 pattern 이고 근거(suggest_detail)가
 * 비어 한꺼번에 확정에 들지 않는다. 그 상태를 심고 명령을 돌린다. 공용 DB 라 다른 시험의 회사가 섞이므로 `--tenant` 로 이 시험 회사만 돌린다.
 * 컨테이너 안 dist 를 부른다 — api 이미지를 다시 빌드한 뒤에 돌린다.
 *
 * 막고 싶은 사고:
 * 1. 명령이 언급을 쓰지 않거나 옛 추천의 근거를 채우지 않아, 배포 뒤에도 '확인 필요' 알림·입법 동향·한꺼번에 확정에 닿지 않는다
 *    (본문과 관련 법령 메모가 같은 조항을 다른 꼴로 인용해 옛 찾기가 메모의 꼴을 저장한 추천도 채운다)
 * 2. 확정·반려한 연결, 사람이 만든 연결, 출처가 빈 연결, 근거가 이미 있는 추천, 근거 문구를 사람이 고친 추천을 고친다(updated_at 까지 그대로여야 한다)
 * 3. --tenant 가 아닌 회사를 건드린다, 알림·개정 후보가 생긴다
 * 4. 다시 돌리면 또 무언가 생기거나 고쳐진다
 * 5. 화면의 조문 하나 찾기는 옛 추천을 채우지 않는다(다른 규칙이 된다), 그 응답 모양이 계약과 달라진다
 * 6. 한 규정이 잠금에 막히면 명령이 멈추거나 성공으로 끝난다 — 잠시 뒤 한 번 더 훑고, 그래도 막히면 그 규정만 실패로 남기고 다음 규정을 훑는다
 * 7. 인자 오류·없는 회사가 0 으로 끝난다
 */

const CLI = process.env.LAW_FIND_BACKFILL_CLI || 'docker compose exec -T api node dist/law-links/law-find-backfill.cli.js';
function cli(args: string): { code: number; out: string; ms: number } {
  const started = Date.now();
  try {
    return { code: 0, out: execSync(`${CLI} ${args}`, { encoding: 'utf8', stdio: 'pipe' }), ms: Date.now() - started };
  } catch (e: any) {
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}`, ms: Date.now() - started };
  }
}
/** 회사 줄 — `  회사 <id>: …` */
const tenantLine = (out: string, tenantId: string) => out.split('\n').find((l) => l.startsWith(`  회사 ${tenantId}:`)) ?? '';

/** 반영 전 행의 종류 — 근거를 채울 것은 `bare`·`memo` 둘뿐이다 */
const KINDS = ['bare', 'memo', 'confirmed', 'rejected', 'person', 'detailed', 'edited', 'noSource'] as const;
const FILLED: readonly Kind[] = ['bare', 'memo'];
type Kind = (typeof KINDS)[number];

interface Seeded {
  tenantId: string;
  token: string;
  P: SeededPolicy;
  L: Record<Kind, string>;
}

/** 연결의 모든 칸을 한 줄로 — updated_at 까지. id → 줄 */
const linkRows = (tenantId: string): Map<string, string> =>
  new Map(
    sql(`SELECT id || '|' || confirm_state || '|' || coalesce(confirm_method, '-') || '|' || coalesce(suggest_source, '-') || '|' || coalesce(suggest_detail::text, '-')
           || '|' || coalesce(evidence_text, '-') || '|' || coalesce(confidence::text, '-') || '|' || relation_type || '|' || coalesce(scope, '-') || '|' || updated_at
         FROM law_links WHERE tenant_id='${tenantId}' ORDER BY id;`)
      .split('\n')
      .filter(Boolean)
      .map((line) => [line.split('|')[0], line]),
  );
const mentionRows = (tenantId: string): string[] =>
  sql(`SELECT id || '|' || article_id || '|' || law_id || '|' || coalesce(evidence_text, '-') || '|' || updated_at FROM law_mentions WHERE tenant_id='${tenantId}' ORDER BY id;`)
    .split('\n')
    .filter(Boolean);
const detailOf = (id: string) => JSON.parse(sql(`SELECT coalesce(suggest_detail::text, 'null') FROM law_links WHERE id='${id}';`));
/** 회사들의 알림·개정 후보 수 — 명령은 둘 다 만들지 않는다 */
const sideEffects = (tenantIds: string[]) => {
  const ids = tenantIds.map((id) => `'${id}'`).join(',');
  return sql(`SELECT (SELECT count(*) FROM user_notifications WHERE tenant_id IN (${ids})) || '|' || (SELECT count(*) FROM amendment_candidates WHERE tenant_id IN (${ids}));`);
};

describe('T-249 배포 뒤 기존 조문 일괄 찾기', () => {
  let A: SeededLaw; // 조 번호로 인용하는 법령
  let C: SeededLaw; // 조 번호 없이 언급만 하는 법령
  let t1: Seeded;
  let t2: Seeded;
  let afterFirst: { links: Map<string, string>; mentions: string[] };

  const preview = (s: Seeded) => api('/law-links/confirm-bulk/preview', { method: 'POST', token: s.token, json: { linkIds: [s.L.bare] } });

  /**
   * 마이그레이션 직후의 회사 — 규정 하나, 조문 셋. 조문 1 은 법령 A 제1~6조를 명시 인용하고 그 쌍마다 반영 전 연결이 있다. 조문 3 은 관련 법령
   * 메모가 제3조를 본문과 다른 꼴(낫표)로 인용한다 — 옛 찾기는 메모를 먼저 읽어 메모의 꼴을 근거 문구로 저장했다
   */
  const seedTenant = async (tag: string): Promise<Seeded> => {
    const t = await createTenant(tag);
    const tenantId = t.user.tenantId as string;
    const P = seedPolicy(tenantId, `BKF-${Date.now().toString(36)}`, '취업규칙', [
      [1, 2, 3, 4, 5, 6].map((n) => `${A.name} 제${n}조에 따른다.`).join(' '),
      `그 밖의 사항은 ${C.name}에 준하여 처리한다. ${A.name} 제1조를 따른다.`,
      `${A.name} 제2조에 따른다. ${A.name} 제3조에 따른다.`,
    ]);
    const L = Object.fromEntries(KINDS.map((k) => [k, randomUUID()])) as Record<Kind, string>;
    const [a0, , a2] = P.articleIds;
    sql(`UPDATE articles SET related_law_note = ${quote(`「${A.name}」 제3조`)} WHERE id = '${a2}';`);
    const ev = (n: number) => quote(`${A.name} 제${n}조`);
    const old = `now() - interval '2 days'`;
    const detail = quote(JSON.stringify({ rule: 'article', via: 'name', explicit: false }));
    // (id, 조문, 법령조항, 상태, 확정 방식, 출처, 근거, 근거 문구, 신뢰도) — 마이그레이션 20261219231000 이 남긴 모양 그대로
    sql(`
      INSERT INTO law_links (id, tenant_id, article_id, law_article_id, relation_type, confirm_state, confirm_method, confirmed_at, suggest_source, suggest_detail, evidence_text, confidence, created_at, updated_at) VALUES
        ('${L.bare}', '${tenantId}', '${a0}', '${A.la['1//']}', 'citation', 'suggested', NULL, NULL, 'pattern', NULL, ${ev(1)}, 0.9, ${old}, ${old}),
        ('${L.memo}', '${tenantId}', '${a2}', '${A.la['3//']}', 'citation', 'suggested', NULL, NULL, 'pattern', NULL, ${quote(`「${A.name}」 제3조`)}, 0.9, ${old}, ${old}),
        ('${L.confirmed}', '${tenantId}', '${a0}', '${A.la['2//']}', 'citation', 'confirmed', 'single', ${old}, 'pattern', NULL, ${ev(2)}, 0.9, ${old}, ${old}),
        ('${L.rejected}', '${tenantId}', '${a0}', '${A.la['3//']}', 'citation', 'rejected', NULL, NULL, 'pattern', NULL, ${ev(3)}, 0.9, ${old}, ${old}),
        ('${L.person}', '${tenantId}', '${a0}', '${A.la['4//']}', 'reference', 'suggested', NULL, NULL, 'person', NULL, ${ev(4)}, NULL, ${old}, ${old}),
        ('${L.detailed}', '${tenantId}', '${a0}', '${A.la['5//']}', 'citation', 'suggested', NULL, NULL, 'pattern', ${detail}::jsonb, ${ev(5)}, 0.9, ${old}, ${old}),
        ('${L.edited}', '${tenantId}', '${a0}', '${A.la['6//']}', 'citation', 'suggested', NULL, NULL, 'pattern', NULL, '담당자가 고쳐 쓴 근거 문구', 0.9, ${old}, ${old}),
        ('${L.noSource}', '${tenantId}', '${a2}', '${A.la['2//']}', 'citation', 'suggested', NULL, NULL, NULL, NULL, ${ev(2)}, 0.9, ${old}, ${old});
    `);
    return { tenantId, token: t.token, P, L };
  };

  beforeAll(async () => {
    await waitForApi();
    A = seedLaw('채움', 6);
    C = seedLaw('언급채움', 1);
    t1 = await seedTenant('backfill-1');
    t2 = await seedTenant('backfill-2');
  }, 120_000);

  afterAll(() => dropSeededLaws([A, C].filter(Boolean)));

  it('명령 전 — 언급이 없고, 근거가 빈 옛 추천은 한꺼번에 확정 미리 보기에 들지 않는다', async () => {
    expect(mentionRows(t1.tenantId)).toEqual([]);
    const res = await preview(t1);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ confirmable: 0, skippedDetail: { notExplicit: 1, notSuggested: 0, notFound: 0 } });
  });

  it('--tenant 하나 — 언급을 쓰고 새 인용을 추천하고 옛 추천의 근거를 채운다. 다른 행·다른 회사·알림·후보는 그대로다', async () => {
    const before = { t1: linkRows(t1.tenantId), t2: linkRows(t2.tenantId), t2m: mentionRows(t2.tenantId), side: sideEffects([t1.tenantId, t2.tenantId]) };
    const r = cli(`--tenant ${t1.tenantId}`);
    console.log(`[T-249 명령] ${r.ms}ms\n${r.out}`);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('[law-find-backfill] 시작');
    expect(tenantLine(r.out, t1.tenantId)).toContain('규정 1개 · 조문 3개 · 새 추천 1건 · 쓴 언급 1건 · 근거를 채운 옛 추천 2건 · 등록되지 않은 법령 이름 0개');
    // 근거 문구를 사람이 고친 추천은 채우지 않고 남는다 — 하나씩 보고 확정한다
    expect(tenantLine(r.out, t1.tenantId)).toContain('근거가 빈 옛 추천 1');
    expect(r.out).toMatch(/\[law-find-backfill\] 합계 — 회사 1곳 · 규정 1개 · 조문 3개 · 새 추천 1건 · 쓴 언급 1건 · 근거를 채운 옛 추천 2건/);
    expect(r.out).not.toContain('실패:');

    // 언급 — 조문 2 가 법령 C 를 조 번호 없이 언급한다
    expect(mentionRows(t1.tenantId).map((m) => m.split('|').slice(1, 4))).toEqual([[t1.P.articleIds[1], C.id, `${C.name}에 준하여`]]);
    // 새 추천 — 조문 2 의 법령 A 제1조(전에 없던 쌍). 조문 1 의 여섯 쌍은 이미 있어 만들지 않는다
    const fresh = linksOf(t1.tenantId, t1.P.articleIds).filter((l) => !Object.values(t1.L).includes(l.id));
    expect(fresh.map((l) => [l.article, l.la, l.state, l.src, l.detail])).toEqual([
      [t1.P.articleIds[1], A.la['1//'], 'suggested', 'pattern', { rule: 'article', via: 'name', explicit: true }],
    ]);
    // 옛 추천의 근거 — 찾기가 만든 세부 그대로. 근거 문구·신뢰도·관계 유형은 그대로다
    expect(detailOf(t1.L.bare)).toEqual({ rule: 'article', via: 'name', explicit: true });
    // 메모의 꼴로 저장된 옛 추천 — 본문의 맨 꼴 인용이 아니라 메모의 인용과 맞춰 채운다
    expect(detailOf(t1.L.memo)).toEqual({ rule: 'article', via: 'name', explicit: true });
    const after = linkRows(t1.tenantId);
    const unchanged = (id: string) => after.get(id) === before.t1.get(id);
    expect(after.get(t1.L.bare)?.split('|').slice(5, 8)).toEqual([`${A.name} 제1조`, '0.9', 'citation']);
    expect(after.get(t1.L.memo)?.split('|').slice(5, 8)).toEqual([`「${A.name}」 제3조`, '0.9', 'citation']);
    expect(unchanged(t1.L.bare)).toBe(false);
    // 확정·반려·사람이 만든 것·근거가 있는 것·근거 문구가 다른 것·출처가 빈 것은 updated_at 까지 그대로
    expect(KINDS.filter((k) => !FILLED.includes(k) && !unchanged(t1.L[k]))).toEqual([]);

    // 이제 한꺼번에 확정 미리 보기에 든다
    const res = await preview(t1);
    expect(res.body).toMatchObject({ confirmable: 1, skipped: 0 });

    // 다른 회사는 그대로, 알림·개정 후보도 그대로
    expect(linkRows(t2.tenantId)).toEqual(before.t2);
    expect(mentionRows(t2.tenantId)).toEqual(before.t2m);
    expect(sideEffects([t1.tenantId, t2.tenantId])).toBe(before.side);
    afterFirst = { links: after, mentions: mentionRows(t1.tenantId) };
  }, 60_000);

  it('다시 돌리면 새 추천·쓴 언급·채움이 0건이고 행은 id·updated_at 까지 그대로다', () => {
    const r = cli(`--tenant ${t1.tenantId}`);
    console.log(`[T-249 명령 다시] ${r.ms}ms`);
    expect(r.code, r.out).toBe(0);
    expect(tenantLine(r.out, t1.tenantId)).toContain('새 추천 0건 · 쓴 언급 0건 · 근거를 채운 옛 추천 0건');
    expect(linkRows(t1.tenantId)).toEqual(afterFirst.links);
    expect(mentionRows(t1.tenantId)).toEqual(afterFirst.mentions);
  }, 60_000);

  it('화면의 조문 하나 찾기도 같은 함수로 근거를 채운다 — 응답 모양은 계약 그대로다', async () => {
    const before = linkRows(t2.tenantId);
    const res = await api('/law-links/suggest', { method: 'POST', token: t2.token, json: { articleId: t2.P.articleIds[0] } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(['created', 'mentions', 'scanned', 'scannedVersion', 'unregistered']);
    expect(res.body.created).toEqual([]);
    expect(detailOf(t2.L.bare)).toEqual({ rule: 'article', via: 'name', explicit: true });
    const after = linkRows(t2.tenantId);
    expect(KINDS.filter((k) => k !== 'bare' && after.get(t2.L[k]) !== before.get(t2.L[k]))).toEqual([]);
    // 다시 눌러도 더 고치지 않는다
    await api('/law-links/suggest', { method: 'POST', token: t2.token, json: { articleId: t2.P.articleIds[0] } });
    expect(linkRows(t2.tenantId)).toEqual(after);
  });

  it('인자 오류와 없는 회사는 종료 코드 1 — 아무것도 훑지 않는다', () => {
    const cases: [string, string][] = [
      ['--tenant not-a-uuid', '회사 id(uuid)'],
      ['--tenant', '값을 적으세요'],
      ['--frobnicate', '알 수 없는 인자'],
      [`--tenant=${t1.tenantId}`, '알 수 없는 인자'],
      [`--tenant ${randomUUID()}`, '찾을 수 없습니다'],
    ];
    for (const [args, text] of cases) {
      const r = cli(args);
      expect([args, r.code], r.out).toEqual([args, 1]);
      expect(r.out).toContain(text);
      expect(r.out).not.toContain('합계');
    }
  }, 60_000);

  it('잠금에 막힌 규정은 잠시 뒤 한 번 더 훑고, 그래도 막히면 그 규정만 실패로 남긴다 — 다음 규정은 훑고 종료 코드 1', async () => {
    const t3 = await createTenant('backfill-3');
    const tenantId = t3.user.tenantId as string;
    const Q1 = seedPolicy(tenantId, `BKF-Q1-${Date.now().toString(36)}`, '막힌 규정', [`${A.name} 제1조에 따른다.`]);
    const Q2 = seedPolicy(tenantId, `BKF-Q2-${Date.now().toString(36)}`, '다음 규정', [`${A.name} 제2조에 따른다.`]);
    // 다른 사람이 조문을 지우는 중이다(조문 FOR UPDATE) — 찾기의 조문 잡기(FOR KEY SHARE)가 3초 기다리다 멈춘다
    const hold = holdRows('t249', `SELECT id FROM articles WHERE id='${Q1.articleIds[0]}' FOR UPDATE`, 60);
    await expect.poll(hold.held, { timeout: 15_000, interval: 200 }).toBe(true);
    const r = cli(`--tenant ${tenantId}`);
    // 붙든 세션을 끝낸다 — 60초를 다 기다리지 않는다
    sql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 't166_t249';`);
    await hold.done;
    console.log(`[T-249 잠금] ${r.ms}ms\n${r.out}`);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain(`  실패: 회사 ${tenantId} 규정 ${Q1.policyId} — 다른 작업이 같은 규정을 고치는 중입니다`);
    expect(tenantLine(r.out, tenantId)).toContain('규정 2개');
    expect(tenantLine(r.out, tenantId)).toContain('실패한 규정 1');
    // 잠금 3초 + 다시 해 보기까지 10초 + 잠금 3초 — 기다리는 사이 프로세스가 끝나지 않았다
    expect(r.ms).toBeGreaterThanOrEqual(13_000);
    expect(linksOf(tenantId, Q1.articleIds)).toEqual([]);
    expect(linksOf(tenantId, Q2.articleIds).map((l) => l.la)).toEqual([A.la['2//']]);

    // 풀린 뒤 다시 돌리면 남은 규정만 쓴다
    const again = cli(`--tenant ${tenantId}`);
    expect(again.code, again.out).toBe(0);
    expect(tenantLine(again.out, tenantId)).toContain('새 추천 1건');
    expect(linksOf(tenantId, Q1.articleIds).map((l) => l.la)).toEqual([A.la['1//']]);
  }, 120_000);
});
