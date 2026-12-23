import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { api, createTenant, createPolicyWithArticle, waitForApi } from './helpers';
import { FakeLaw, requireRedis, type FakeVersion } from './lawgokr-seed';
import { dropLaws, seedVersions } from './evidence-seed';
import { sql } from './race';

/**
 * 개정 후보 알림 — 처리 상한에 걸린 판, 다른 회사의 팀 (T-159 검토 반영, SRS LAW-6a ②).
 *
 * 동기화 끝 처리는 한 번에 변경 100개를 집는다(상한). 상한이 판을 중간에서 가르면 같은 판의 알림이 실행마다 한 건씩 간다 —
 * 그래서 잘린 판은 처리 전 변경이 1,000개 이하면 그 실행에서 끝까지 처리한다. 가짜 DB 로는 볼 수 없는 것(실제로 읽는 순서,
 * 한 실행이 처리하는 양)을 세 경우로 본다.
 *
 *  ① 판 둘을 한 번에 반영(각 조항 60개) — 상한이 둘째 판을 중간에서 자른다
 *  ② 조항 120개가 바뀐 판 — 판 하나가 상한보다 크다. 규정에는 다른 회사의 팀 id 가 지정돼 있다
 *  ③ 조항 1,001개가 바뀐 판 — 채우지 않는 크기. 실행마다 나뉘고, 남은 변경이 1,000개 이하가 된 실행에서 끝난다
 *
 * 우리 조문은 늘 둘이다: 변경을 읽는 순서(조항 키의 글자 순)로 맨 앞인 제1조와, 상한 뒤에 오는 조항 하나.
 */
const ymd = (offset: number) => new Date(Date.now() + 9 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
const PW = 'IntegrationTest!234';
const BASE_TEXT = '직원에게는 매년 15일의 연차휴가를 준다.';
const body = (no: number, days: number) => `사용자는 근로자에게 ${days}일의 유급휴가를 주어야 한다(${no}).`;
/** 조항 total 개짜리 본문 — 조항마다 휴가 일수만 다르다 */
const articles = (total: number, days: (no: number) => number) => Array.from({ length: total }, (_, i) => ({ no: String(i + 1), title: `조${i + 1}`, body: body(i + 1, days(i + 1)) }));
/** 조항 키 1..n 을 읽는 순서로 세웠을 때 그 조항의 자리(0 부터) */
const place = (n: number, no: number) =>
  Array.from({ length: n }, (_, i) => `${i + 1}//`)
    .sort()
    .indexOf(`${no}//`);

type Tenant = Awaited<ReturnType<typeof createTenant>>;
type Note = { title: string; body: string; link: string | null };

describe('T-159 개정 후보 알림 — 처리 상한에 걸린 판', () => {
  let pf: Tenant;
  const lawIds: string[] = [];
  const laws: FakeLaw[] = [];

  const sync = async (lawId: string) => {
    const res = await api('/platform-admin/law-sync/run', { method: 'POST', token: pf.token, json: { lawId } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const notes = (userId: string) =>
    JSON.parse(
      sql(`SELECT coalesce(jsonb_agg(jsonb_build_object('title', title, 'body', body, 'link', link) ORDER BY created_at, title), '[]'::jsonb)
             FROM user_notifications WHERE user_id='${userId}' AND kind='law_amendment';`),
    ) as Note[];
  const unprocessed = (lawId: string) => sql(`SELECT count(*) FROM law_change_events WHERE law_id='${lawId}' AND amendments_processed_at IS NULL;`);
  const sent = (lawId: string) => sql(`SELECT count(*) FROM user_notifications WHERE link LIKE '/laws/${lawId}?change=%';`);
  /** 그 판(공포번호)에서 그 조항이 바뀐 변경의 id */
  const eventOf = (lawId: string, nodeKey: string, v: FakeVersion) =>
    sql(`SELECT e.id FROM law_change_events e JOIN law_versions lv ON lv.id = e.law_version_id
          WHERE e.law_id='${lawId}' AND e.node_key='${nodeKey}' AND lv.promulgation_no='${v.promulgationNo}';`);

  /** 회사 하나 — 관리자와 편집자 */
  const company = async (tag: string) => {
    const t = await createTenant(tag);
    const added = await api('/users', { method: 'POST', token: t.token, json: { email: `editor-${t.slug}@example.test`, password: PW, name: 'editor', role: 'editor' } });
    expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
    return { t, admin: t.user.id as string, editor: added.body.id as string };
  };
  type Company = Awaited<ReturnType<typeof company>>;
  /** 가짜 법령의 판을 모두 심고 첫 판으로 등록한다 — 법령 id 와 조항 키별 조항 행 id. 나머지 판은 동기화가 반영한다 */
  const register = async (law: FakeLaw, versions: FakeVersion[]) => {
    laws.push(law);
    law.seedAll(versions);
    const reg = await api('/laws', { method: 'POST', token: pf.token, json: { mst: versions[0].mst } });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    const lawId = reg.body.id as string;
    lawIds.push(lawId);
    const la: Record<string, string> = {};
    for (const row of sql(`SELECT node_key || '|' || id FROM law_articles WHERE law_id='${lawId}';`).split('\n')) la[row.split('|')[0]] = row.split('|')[1];
    return { lawId, la };
  };
  /** 취업규칙 하나에 조문 둘 — 법령의 두 조항에 하나씩 확정 연결한다 */
  const linkedPolicy = async (token: string, la: Record<string, string>, lawNos: [number, number]) => {
    const made = await createPolicyWithArticle(token, `NL-${randomUUID().slice(0, 8)}`, '취업규칙');
    const second = await api(`/policies/${made.policy.id}/chapters/${made.chapter.id}/articles`, { method: 'POST', token, json: { number: 2, title: '조문 2', content: '2 본문' } });
    expect(second.status, JSON.stringify(second.body)).toBeLessThan(300);
    const pairs: Array<[string, number]> = [
      [made.article.id as string, lawNos[0]],
      [second.body.id as string, lawNos[1]],
    ];
    for (const [articleId, no] of pairs) {
      seedVersions(articleId, [[randomUUID(), 1, 'published', '2020-01-01', BASE_TEXT]]);
      const link = await api('/law-links', { method: 'POST', token, json: { lawArticleId: la[`${no}//`], articleId, relationType: 'delegation', evidenceText: '연차휴가 일수' } });
      expect(link.status, JSON.stringify(link.body)).toBe(201);
    }
    return made.policy.id as string;
  };

  beforeAll(async () => {
    await waitForApi();
    requireRedis();
    pf = await createTenant('nl-pf');
    sql(`UPDATE users SET platform_role='global_admin' WHERE id='${pf.user.id}';`);
  }, 120_000);

  afterAll(() => {
    dropLaws(lawIds);
    for (const law of laws) law.cleanup();
  });

  describe('① 판 둘을 한 번에 반영(각 조항 60개) — 상한이 둘째 판을 중간에서 자른다', () => {
    const law = new FakeLaw('알림판둘시험법');
    const [TOTAL, CHANGED] = [70, 60];
    const A: FakeVersion = { mst: law.mst(1), promulgated: ymd(-200), promulgationNo: '401', effective: ymd(-190), articles: articles(TOTAL, () => 15) };
    const B: FakeVersion = { mst: law.mst(2), promulgated: ymd(-20), promulgationNo: '402', effective: ymd(20), articles: articles(TOTAL, (no) => (no <= CHANGED ? 20 : 15)) };
    const C: FakeVersion = { mst: law.mst(3), promulgated: ymd(-10), promulgationNo: '403', effective: ymd(50), articles: articles(TOTAL, (no) => (no <= CHANGED ? 25 : 15)) };
    let lawId = '';
    let one: Company;

    beforeAll(async () => {
      one = await company('nl-two');
      const reg = await register(law, [A, B, C]);
      lawId = reg.lawId;
      // 제9조는 조항 60개 가운데 맨 끝에 읽힌다 — 판 B 의 60개 뒤에 판 C 를 40개만 집으면 그 뒤에 남는다
      await linkedPolicy(one.t.token, reg.la, [1, 9]);
    }, 240_000);

    it('처리 전 120건을 한 실행에 끝까지 처리한다 — 사람마다 판마다 1건', async () => {
      expect(place(CHANGED, 1)).toBe(0);
      expect(place(CHANGED, 9)).toBeGreaterThanOrEqual(100 - CHANGED);

      const res = await sync(lawId);
      expect(res.results[0]).toMatchObject({ outcome: 'updated', toMst: C.mst, events: 2 * CHANGED });
      expect(res.amendments).toMatchObject({ created: 4, tenants: 1, failed: 0, noticeFailed: 0 });
      expect(res.amendments.events).toBeGreaterThanOrEqual(2 * CHANGED);
      expect(unprocessed(lawId)).toBe('0');
      for (const userId of [one.admin, one.editor]) {
        const mine = notes(userId);
        // 판마다 한 건 — 둘 다 그 판에서 바뀐 우리 조문 2곳을 담고, 그 판의 제1조 변경으로 이동한다
        expect(mine.map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제1조 외 1개 조항`, `[법령 개정] ${law.name} 제1조 외 1개 조항`]);
        expect(mine.map((n) => n.body.split('\n')[0])).toEqual(['우리 조문 2곳에 개정 후보를 만들었습니다.', '우리 조문 2곳에 개정 후보를 만들었습니다.']);
        expect(mine.map((n) => n.link).sort()).toEqual([`/laws/${lawId}?change=${eventOf(lawId, '1//', B)}`, `/laws/${lawId}?change=${eventOf(lawId, '1//', C)}`].sort());
        expect(mine.filter((n) => n.body.includes(`제${B.promulgationNo}호`))).toHaveLength(1);
        expect(mine.filter((n) => n.body.includes(`제${C.promulgationNo}호`))).toHaveLength(1);
      }
    }, 120_000);

    it('다시 돌려도 더 가지 않는다', async () => {
      const res = await sync(lawId);
      expect(res.amendments).toMatchObject({ created: 0, failed: 0, noticeFailed: 0 });
      expect(sent(lawId)).toBe('4');
    }, 120_000);
  });

  describe('② 조항 120개가 바뀐 판 — 판 하나가 상한보다 크다. 다른 회사의 팀이 지정된 규정', () => {
    const law = new FakeLaw('알림큰판시험법');
    const [TOTAL, CHANGED] = [130, 120];
    const A: FakeVersion = { mst: law.mst(1), promulgated: ymd(-200), promulgationNo: '501', effective: ymd(-190), articles: articles(TOTAL, () => 15) };
    const B: FakeVersion = { mst: law.mst(2), promulgated: ymd(-10), promulgationNo: '502', effective: ymd(30), articles: articles(TOTAL, (no) => (no <= CHANGED ? 20 : 15)) };
    let lawId = '';
    let big: Company;
    let other: Company;

    beforeAll(async () => {
      big = await company('nl-big');
      other = await company('nl-other');
      const reg = await register(law, [A, B]);
      lawId = reg.lawId;
      // 제95조는 100번째 뒤에 읽힌다
      const policyId = await linkedPolicy(big.t.token, reg.la, [1, 95]);

      // 규정의 '개정 알림 팀'에 다른 회사의 팀 id 가 들어 있다(저장할 때 검사하지 않는다). 그 팀에는 그 회사 편집자가 있고,
      // 우리 회사 편집자도 잘못 들어 있다(DB 에 직접 넣은 행)
      const team = await api('/notification-groups', { method: 'POST', token: other.t.token, json: { name: '노무팀', userIds: [other.editor] } });
      expect(team.status, JSON.stringify(team.body)).toBeLessThan(300);
      sql(`INSERT INTO notification_group_members (group_id, user_id) VALUES ('${team.body.id}', '${big.editor}');`);
      const set = await api(`/policies/${policyId}`, { method: 'PUT', token: big.t.token, json: { revisionNotify: { enabled: true, userIds: [], groupIds: [team.body.id as string] } } });
      expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
    }, 240_000);

    it('한 실행에 끝까지 처리해 사람마다 1건이다 — 상한(100)이 판을 가르지 않는다', async () => {
      // 제95조의 변경이 정말 100번째 뒤인지 — 아니면 이 시험이 상한을 재지 못한다
      expect(place(CHANGED, 1)).toBe(0);
      expect(place(CHANGED, 95)).toBeGreaterThanOrEqual(100);

      const res = await sync(lawId);
      expect(res.results[0]).toMatchObject({ outcome: 'updated', toMst: B.mst, events: CHANGED });
      expect(res.amendments).toMatchObject({ created: 2, tenants: 1, failed: 0, noticeFailed: 0 });
      expect(res.amendments.events).toBeGreaterThanOrEqual(CHANGED);
      expect(unprocessed(lawId)).toBe('0');
      for (const userId of [big.admin, big.editor]) {
        const mine = notes(userId);
        expect(mine.map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제1조 외 1개 조항`]);
        expect(mine[0].body.split('\n').slice(0, 2)).toEqual(['우리 조문 2곳에 개정 후보를 만들었습니다.', '규정: 취업규칙']);
        expect(mine[0].link).toBe(`/laws/${lawId}?change=${eventOf(lawId, '1//', B)}`);
      }
    }, 120_000);

    it('다른 회사의 팀을 지정해도 그 회사 사람에게 가지 않는다 — 우리 회사 사람이 그 팀에 들어 있어도 지정으로 보지 않는다', () => {
      // 그 팀은 우리 팀이 아니다 — 지정한 사람이 없는 것으로 보고 우리 회사 관리자·편집자 전원이 받는다.
      // 지정으로 봤다면 편집자만 받고 관리자는 빠진다(위에서 둘 다 받았다). 다른 회사 사람은 아무것도 받지 않는다
      expect(notes(big.admin)).toHaveLength(1);
      expect(notes(other.editor)).toEqual([]);
      expect(notes(other.admin)).toEqual([]);
      expect(sql(`SELECT count(*) FROM user_notifications n JOIN users r ON r.id = n.user_id WHERE n.link LIKE '/laws/${lawId}?change=%' AND r.tenant_id <> n.tenant_id;`)).toBe('0');
    });

    it('다시 돌려도 더 가지 않는다 — 남은 변경이 없다', async () => {
      const res = await sync(lawId);
      expect(res.amendments).toMatchObject({ created: 0, failed: 0, noticeFailed: 0 });
      expect(sent(lawId)).toBe('2');
    }, 120_000);
  });

  describe('③ 조항 1,001개가 바뀐 판 — 채우지 않는 크기라 실행마다 나뉜다', () => {
    const law = new FakeLaw('알림아주큰판시험법');
    const [TOTAL, CHANGED] = [1_010, 1_001];
    const A: FakeVersion = { mst: law.mst(1), promulgated: ymd(-200), promulgationNo: '601', effective: ymd(-190), articles: articles(TOTAL, () => 15) };
    const B: FakeVersion = { mst: law.mst(2), promulgated: ymd(-10), promulgationNo: '602', effective: ymd(30), articles: articles(TOTAL, (no) => (no <= CHANGED ? 20 : 15)) };
    let lawId = '';
    let huge: Company;

    beforeAll(async () => {
      huge = await company('nl-huge');
      const reg = await register(law, [A, B]);
      lawId = reg.lawId;
      // 제9조는 1,001개 가운데 890번째쯤에 읽힌다 — 첫 실행의 100개에 들지 않는다
      await linkedPolicy(huge.t.token, reg.la, [1, 9]);
    }, 300_000);

    it('첫 실행은 상한만큼만 처리한다 — 처리 전 변경이 1,000개를 넘는 판은 채우지 않는다', async () => {
      expect(place(CHANGED, 1)).toBe(0);
      expect(place(CHANGED, 9)).toBeGreaterThanOrEqual(100);
      // 다른 법령의 처리 전 변경이 남아 있으면 이 법령의 변경이 100개보다 적게 집혀 아래 수가 달라진다
      expect(sql(`SELECT count(*) FROM law_change_events WHERE amendments_processed_at IS NULL;`)).toBe('0');

      const res = await sync(lawId);
      expect(res.results[0]).toMatchObject({ outcome: 'updated', toMst: B.mst, events: CHANGED });
      expect(res.amendments).toMatchObject({ events: 100, created: 1, tenants: 1, failed: 0, noticeFailed: 0 });
      expect(unprocessed(lawId)).toBe(String(CHANGED - 100));
      for (const userId of [huge.admin, huge.editor]) expect(notes(userId).map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제1조`]);
    }, 240_000);

    it('다음 실행은 남은 901개를 끝까지 처리한다 — 이 판의 알림은 실행 둘에 한 건씩, 사람마다 두 건이다', async () => {
      const res = await sync(lawId);
      expect(res.amendments).toMatchObject({ events: CHANGED - 100, created: 1, tenants: 1, failed: 0, noticeFailed: 0 });
      expect(unprocessed(lawId)).toBe('0');
      for (const userId of [huge.admin, huge.editor]) {
        expect(notes(userId).map((n) => n.title)).toEqual([`[법령 개정] ${law.name} 제1조`, `[법령 개정] ${law.name} 제9조`]);
      }
      expect(sent(lawId)).toBe('4');
    }, 240_000);
  });
});
