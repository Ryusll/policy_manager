import { describe, it, expect, vi } from 'vitest';
import { HEADSUP_TITLE_TAG, headsUpNotice, headsUpTarget } from '../apps/api/src/amendments/law-change-headsup-rules';
import { markProcessed, planHeadsUp } from '../apps/api/src/amendments/law-change-headsup';
import { AmendmentsService } from '../apps/api/src/amendments/amendments.service';
import { fakeDb, type FakeData, type FakeEvent, type FakeLink } from './lawChangeHeadsupFake';

/**
 * 확정 전 연결이 걸린 법령 개정 알림 (T-240, SRS LAW-30) — 세는 규칙·문구와, 처리 표시와 알림이 함께 가는 모양.
 * 실제 동기화·DB 를 거치는 확인은 통합 시험(tests/integration/law-change-headsup.int.test.ts)이 한다.
 */
const VERSION_LINE = '법률 제21700호, 2026. 5. 26. 공포, 2026. 11. 27. 시행';
const side = (count: number, names: string[] = []) => ({ count, names });

describe('문구 — 제목·본문·이동 주소 (T-240)', () => {
  const base = { lawId: 'L', lawName: '근로기준법', eventId: 'e2', version: VERSION_LINE };

  it('둘 다 있으면 한 건에 두 수를 다 적는다. 제목에 법령명, 이동은 법령 화면의 그 변경', () => {
    const n = headsUpNotice({ ...base, suggested: side(3, ['취업규칙 제12조(휴가)', '취업규칙 제20조']), mentions: side(2, ['복무규정 제3조(적용)', '복무규정 제9조']) });
    expect(n.title).toBe('[법령 개정 · 확인 필요] 근로기준법');
    expect(n.title.startsWith(HEADSUP_TITLE_TAG)).toBe(true);
    expect(n.body.split('\n')).toEqual([
      VERSION_LINE,
      '바뀐 조항에 추천 연결이 걸린 우리 조문 3곳: 취업규칙 제12조(휴가), 취업규칙 제20조 외 1곳',
      '이 법령을 조 번호 없이 언급한 우리 조문 2곳: 복무규정 제3조(적용), 복무규정 제9조',
      '연결을 확정해야 개정 후보가 만들어집니다.',
    ]);
    expect(n.link).toBe('/laws/L?change=e2');
  });

  it('수가 0인 쪽은 줄째 뺀다 — 추천만', () => {
    const n = headsUpNotice({ ...base, suggested: side(1, ['취업규칙 제12조(휴가)']), mentions: side(0) });
    expect(n.body.split('\n')).toEqual([VERSION_LINE, '바뀐 조항에 추천 연결이 걸린 우리 조문 1곳: 취업규칙 제12조(휴가)', '연결을 확정해야 개정 후보가 만들어집니다.']);
    expect(n.body).not.toContain('언급');
  });

  it('수가 0인 쪽은 줄째 뺀다 — 언급만이면 마지막 줄이 조항에 연결부터 하라고 한다', () => {
    const n = headsUpNotice({ ...base, suggested: side(0), mentions: side(4, ['가', '나', '다']) });
    expect(n.body.split('\n')).toEqual([VERSION_LINE, '이 법령을 조 번호 없이 언급한 우리 조문 4곳: 가, 나, 다 외 1곳', '법령 조항에 연결하고 확정해야 개정 후보가 만들어집니다.']);
    expect(n.body).not.toContain('추천');
  });

  it('판 표기가 없으면 그 줄이 없고, 이름을 못 읽었으면 수만 적는다. 이름이 수보다 많아도 수만큼만', () => {
    const n = headsUpNotice({ ...base, version: '', suggested: side(2), mentions: side(1, ['가', '나']) });
    expect(n.body.split('\n')).toEqual(['바뀐 조항에 추천 연결이 걸린 우리 조문 2곳', '이 법령을 조 번호 없이 언급한 우리 조문 1곳: 가', '연결을 확정해야 개정 후보가 만들어집니다.']);
  });
});

describe('한 회사의 대상 — 조문으로 세고, 언급에서는 이 판의 변경에 닿는 연결이 걸린 조문만 뺀다 (T-240)', () => {
  // 변경 셋(e1·e2·e3) 가운데 e2 에 조문 a·b 의 추천이, e3 에 조문 a 의 추천과 조문 c 의 확정이 닿는다
  const at = (ids: string[], by: Record<string, string[]>) => new Set(ids.flatMap((id) => by[id] ?? []));
  const reachedOf = (ids: string[]) => ({ suggested: at(ids, { e2: ['a', 'b'], e3: ['a'] }), confirmed: at(ids, { e3: ['c'] }) });
  const confirmedOnly = (ids: string[]) => ({ suggested: new Set<string>(), confirmed: reachedOf(ids).confirmed });
  const none = () => ({ suggested: new Set<string>(), confirmed: new Set<string>() });
  const eventIds = ['e1', 'e2', 'e3'];

  it('같은 조문이 변경 둘에 닿아도 한 번 센다. 펼칠 변경은 추천 연결이 닿는 첫 변경', () => {
    expect(headsUpTarget({ eventIds, reachedOf, mentionArticleIds: [] })).toEqual({ suggested: ['a', 'b'], mentions: [], eventId: 'e2' });
  });

  it('이 판의 변경에 닿는 연결이 걸린 조문은 언급에서 뺀다 — 추천(a)은 추천 쪽에서 이미 셌고, 확정(c)은 개정 후보로 간다', () => {
    const t = headsUpTarget({ eventIds, reachedOf, mentionArticleIds: ['a', 'm1', 'c', 'm1'] });
    expect(t).toEqual({ suggested: ['a', 'b'], mentions: ['m1'], eventId: 'e2' });
  });

  it('언급뿐이면 판의 첫 변경을 펼친다 — 확정 연결만 닿는 회사도 다른 조문의 언급으로 받는다', () => {
    expect(headsUpTarget({ eventIds, reachedOf: none, mentionArticleIds: ['m1'] })).toEqual({ suggested: [], mentions: ['m1'], eventId: 'e1' });
    expect(headsUpTarget({ eventIds, reachedOf: confirmedOnly, mentionArticleIds: ['m1', 'c'] })).toEqual({ suggested: [], mentions: ['m1'], eventId: 'e1' });
  });

  it('둘 다 0이면 보내지 않는다 — 언급한 조문이 모두 이 판의 변경에 닿는 연결로 잡혀 있을 때도', () => {
    expect(headsUpTarget({ eventIds, reachedOf: none, mentionArticleIds: [] })).toBeNull();
    expect(headsUpTarget({ eventIds, reachedOf: confirmedOnly, mentionArticleIds: ['c'] })).toBeNull();
  });

  describe('같은 조문에 확정 연결과 추천 연결이 함께 있을 때 (최종 검토 12/21)', () => {
    // e2 가 조문 x 에 확정(제60조)과 추천(제60조제1항)으로 함께 닿는다 — 자동 생성은 (회사, 변경, 조문)마다 한 번이라 x 의 e2 후보는 확정 연결 쪽 몫이다
    const both = (ids: string[]) => ({ suggested: at(ids, { e2: ['a', 'x'], e3: ['b'] }), confirmed: at(ids, { e2: ['x'] }) });

    it('같은 변경에 확정 연결도 닿는 조문은 추천 쪽에 세지 않는다 — 확정해도 새 후보가 없다', () => {
      expect(headsUpTarget({ eventIds, reachedOf: both, mentionArticleIds: [] })).toEqual({ suggested: ['a', 'b'], mentions: [], eventId: 'e2' });
    });

    it('추천이 다른 변경에도 닿으면 센다 — 그 변경으로는 아직 후보가 없어 확정하면 생긴다', () => {
      const other = (ids: string[]) => ({ suggested: at(ids, { e2: ['x'], e3: ['x'] }), confirmed: at(ids, { e2: ['x'] }) });
      expect(headsUpTarget({ eventIds, reachedOf: other, mentionArticleIds: [] })).toEqual({ suggested: ['x'], mentions: [], eventId: 'e3' });
    });

    it('겹친 조문뿐이면 보내지 않는다. 펼칠 변경은 셀 추천이 닿는 첫 변경이고, 겹친 조문의 언급은 여전히 빼고 센다', () => {
      const only = (ids: string[]) => ({ suggested: at(ids, { e2: ['x'] }), confirmed: at(ids, { e2: ['x'] }) });
      expect(headsUpTarget({ eventIds, reachedOf: only, mentionArticleIds: ['x'] })).toBeNull();
      expect(headsUpTarget({ eventIds, reachedOf: only, mentionArticleIds: ['x', 'm1'] })).toEqual({ suggested: [], mentions: ['m1'], eventId: 'e1' });
    });
  });
});

/**
 * 근로기준법(L)의 판 V 가 제1조·제2조·제60조제1항을 바꿨다. 회사마다 사정이 다르다:
 * S 추천(조 머리 제60조 — 위 조항 연결) · M 언급 2곳 · B 추천 2곳 + 언급 · N 바뀌지 않은 제70조의 추천 · R 반려한 연결과 남의 조문을 가리키는 잘못된 행 ·
 * C 확정 + 다른 조문의 추천 · D 확정만 · X 다른 법령 언급 · U 추천은 있지만 받을 사람(관리자·편집자)이 없다
 */
const link = (tenantId: string, articleId: string, lawArticleId: string, confirmState: FakeLink['confirmState']): FakeLink => ({ id: `${tenantId}-${articleId}-${lawArticleId}`, tenantId, lawArticleId, articleId, confirmState });
const art = (id: string, owner: string, policy: string, number: number, title: string) => ({ id, owner, policy, number, title });
function seed(): FakeData {
  const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
  const at = new Date('2026-12-19T01:00:00.000Z');
  const ev = (id: string, nodeKey: string, lawArticleId: string | null, o: Partial<FakeEvent> = {}): FakeEvent => ({ id, lawId: 'L', lawArticleId, nodeKey, lawVersionId: 'V', detectedAt: at, amendmentsProcessedAt: null, ...o });
  return {
    versions: [{ id: 'V', lawId: 'L', lawName: '근로기준법', lawType: '법률', promulgationNo: '21700', promulgatedDate: day('2026-05-26'), effectiveDate: day('2026-11-27') }],
    lawArticles: [
      { id: 'la1', lawId: 'L', nodeKey: '1//' },
      { id: 'la2', lawId: 'L', nodeKey: '2//' },
      { id: 'la60', lawId: 'L', nodeKey: '60//' },
      { id: 'la601', lawId: 'L', nodeKey: '60/1/' },
      { id: 'la70', lawId: 'L', nodeKey: '70//' },
    ],
    // 순서를 섞어 둔다 — 판의 첫 변경은 넣은 순서가 아니라 nodeKey 로 정한다
    events: [ev('e601', '60/1/', 'la601'), ev('e1', '1//', 'la1'), ev('e2', '2//', 'la2')],
    links: [
      link('S', 'aS1', 'la60', 'suggested'),
      link('B', 'aB1', 'la2', 'suggested'),
      link('B', 'aB3', 'la60', 'suggested'),
      link('B', 'aB3', 'la601', 'suggested'),
      link('N', 'aN1', 'la70', 'suggested'),
      link('R', 'aR1', 'la2', 'rejected'),
      // 회사 R 이름으로 회사 S 의 조문을 가리키는 잘못된 행 — 연결의 회사만 보면 R 것으로 잡힌다(T-41 의 모양)
      link('R', 'aS1', 'la2', 'suggested'),
      // 회사 R 이름으로 회사 M 의 언급 조문을 가리키는 잘못된 행(바뀐 제1조) — M 의 그 조문이 '닿는 연결이 걸린 조문'으로 빠지면 안 된다
      link('R', 'aM2', 'la1', 'suggested'),
      // M 이 반려한 연결 — 반려는 연결로 치지 않는다: 추천으로도 세지 않고, 그 조문의 언급도 그대로 센다
      link('M', 'aM1', 'la2', 'rejected'),
      link('C', 'aC1', 'la2', 'confirmed'),
      link('C', 'aC2', 'la1', 'suggested'),
      link('D', 'aD1', 'la2', 'confirmed'),
      link('U', 'aU1', 'la1', 'suggested'),
    ],
    mentions: [
      { tenantId: 'M', articleId: 'aM1', lawId: 'L' },
      { tenantId: 'M', articleId: 'aM2', lawId: 'L' },
      { tenantId: 'B', articleId: 'aB1', lawId: 'L' },
      { tenantId: 'B', articleId: 'aB2', lawId: 'L' },
      { tenantId: 'R', articleId: 'aM1', lawId: 'L' },
      { tenantId: 'X', articleId: 'aX1', lawId: 'L2' },
    ],
    articles: [
      art('aS1', 'S', '취업규칙', 12, '휴가'),
      art('aM1', 'M', '복무규정', 9, '휴일'),
      art('aM2', 'M', '복무규정', 3, '적용'),
      art('aB1', 'B', '취업규칙', 20, '연차'),
      art('aB2', 'B', '인사규정', 5, ''),
      art('aB3', 'B', '복리후생규정', 7, '휴가'),
      art('aN1', 'N', '취업규칙', 1, '목적'),
      art('aR1', 'R', '취업규칙', 1, '목적'),
      art('aC1', 'C', '취업규칙', 1, '목적'),
      art('aC2', 'C', '취업규칙', 2, '정의'),
      art('aD1', 'D', '취업규칙', 1, '목적'),
      art('aX1', 'X', '취업규칙', 1, '목적'),
      art('aU1', 'U', '취업규칙', 1, '목적'),
    ],
    users: [
      { id: 'S-admin', tenantId: 'S', role: 'admin' },
      { id: 'S-editor', tenantId: 'S', role: 'editor' },
      { id: 'S-viewer', tenantId: 'S', role: 'viewer' },
      ...['M', 'B', 'N', 'R', 'C', 'D', 'X'].map((t) => ({ id: `${t}-admin`, tenantId: t, role: 'admin' as const })),
      { id: 'U-viewer', tenantId: 'U', role: 'viewer' },
    ],
  };
}
const ANCHOR = { id: 'e1', lawVersionId: 'V' };
const bodyOf = (rows: Array<{ userId: string; body: string }>, userId: string) => rows.find((r) => r.userId === userId)?.body.split('\n');
const linkOf = (rows: Array<{ userId: string; link?: string | null }>, userId: string) => rows.find((r) => r.userId === userId)?.link;

describe('회사별 묶기 — 판의 모든 변경으로 세어 회사마다 1건 (T-240)', () => {
  it('추천·언급이 있는 회사만, 관리자·편집자에게 — 닿지 않는 추천·반려·남의 조문·확정만·다른 법령은 받지 않는다', async () => {
    const { prisma } = fakeDb(seed());
    const plan = await planHeadsUp(prisma, ANCHOR);
    expect(plan.tenants).toBe(4);
    expect(plan.rows.map((r) => r.userId)).toEqual(['B-admin', 'C-admin', 'M-admin', 'S-admin', 'S-editor']);
    expect(new Set(plan.rows.map((r) => `${r.kind}|${r.title}`))).toEqual(new Set(['law_amendment|[법령 개정 · 확인 필요] 근로기준법']));
    // 회사마다 자기 회사 id 로 — 다른 회사 사람에게 가는 행이 없다
    expect(plan.rows.every((r) => r.userId.startsWith(`${r.tenantId}-`))).toBe(true);
  });

  it('수와 이름은 그 회사 것만 — 위 조항 연결(제60조)이 항 개정을 받고, 한 조문의 연결 둘은 한 번, 추천이 걸린 조문의 언급은 빼고 센다', async () => {
    const { prisma } = fakeDb(seed());
    const { rows } = await planHeadsUp(prisma, ANCHOR);
    expect(bodyOf(rows, 'S-admin')).toEqual([VERSION_LINE, '바뀐 조항에 추천 연결이 걸린 우리 조문 1곳: 취업규칙 제12조(휴가)', '연결을 확정해야 개정 후보가 만들어집니다.']);
    expect(bodyOf(rows, 'M-admin')).toEqual([VERSION_LINE, '이 법령을 조 번호 없이 언급한 우리 조문 2곳: 복무규정 제3조(적용), 복무규정 제9조(휴일)', '법령 조항에 연결하고 확정해야 개정 후보가 만들어집니다.']);
    expect(bodyOf(rows, 'B-admin')).toEqual([
      VERSION_LINE,
      '바뀐 조항에 추천 연결이 걸린 우리 조문 2곳: 복리후생규정 제7조(휴가), 취업규칙 제20조(연차)',
      '이 법령을 조 번호 없이 언급한 우리 조문 1곳: 인사규정 제5조',
      '연결을 확정해야 개정 후보가 만들어집니다.',
    ]);
    expect(bodyOf(rows, 'C-admin')).toEqual([VERSION_LINE, '바뀐 조항에 추천 연결이 걸린 우리 조문 1곳: 취업규칙 제2조(정의)', '연결을 확정해야 개정 후보가 만들어집니다.']);
    // 이동: 그 회사의 추천 연결이 닿는 첫 변경, 언급뿐이면 판의 첫 변경
    expect(['S-admin', 'M-admin', 'B-admin', 'C-admin'].map((u) => linkOf(rows, u))).toEqual(['/laws/L?change=e601', '/laws/L?change=e1', '/laws/L?change=e2', '/laws/L?change=e1']);
  });

  it('판의 첫 변경이 아니면 빈 계획 — 변경 셋에 알림은 한 번. 판이 없는 이벤트(같은 판 재등록)도 빈 계획', async () => {
    const data = seed();
    data.events.push({ ...data.events[0], id: 'eNoVersion', nodeKey: '0//', lawVersionId: null });
    const { prisma } = fakeDb(data);
    for (const id of ['e2', 'e601']) expect(await planHeadsUp(prisma, { id, lawVersionId: 'V' })).toEqual({ tenants: 0, rows: [] });
    expect(await planHeadsUp(prisma, { id: 'eNoVersion', lawVersionId: null })).toEqual({ tenants: 0, rows: [] });
  });

  it('조항 행이 없는 변경뿐인 판 — 추천 연결은 따라갈 수 없지만 법령을 언급한 회사는 받는다', async () => {
    const data = seed();
    data.versions.push({ ...data.versions[0], id: 'V2', promulgationNo: '21800' });
    data.events.push({ ...data.events[0], id: 'eGone', nodeKey: '5//', lawArticleId: null, lawVersionId: 'V2' });
    const { prisma } = fakeDb(data);
    const { tenants, rows } = await planHeadsUp(prisma, { id: 'eGone', lawVersionId: 'V2' });
    expect([tenants, rows.map((r) => r.userId)]).toEqual([2, ['B-admin', 'M-admin']]);
    // B 의 제20조는 제2조에 추천 연결이 걸려 있지만 이 판의 변경에는 닿지 않는다 — 언급으로 센다(닿는 판에서는 추천 쪽에서 센다)
    expect(bodyOf(rows, 'B-admin')?.slice(1)).toEqual(['이 법령을 조 번호 없이 언급한 우리 조문 2곳: 인사규정 제5조, 취업규칙 제20조(연차)', '법령 조항에 연결하고 확정해야 개정 후보가 만들어집니다.']);
    expect(linkOf(rows, 'M-admin')).toBe('/laws/L?change=eGone');
  });
});

/**
 * 검토 반영(Medium 1) — 언급에서 빼는 것은 '이 판의 변경에 닿는 연결이 걸린 조문'뿐이다. 그 법령의 다른 조항(바뀌지 않은 조항)에
 * 연결이 걸려 있다는 것만으로 빼면, 언급과 그 연결이 한 조문에 있는 회사는 추천 쪽도 언급 쪽도 0이 돼 아무 알림도 받지 못한다.
 */
describe('언급한 조문에 같은 법령의 연결이 함께 걸려 있을 때 (T-240 검토 반영)', () => {
  /** 회사 하나 — 조문 하나가 법령을 언급하고, 그 조문에 주어진 연결이 걸려 있다 */
  const withTenant = (data: FakeData, t: string, lawArticleId: string, state: FakeLink['confirmState']) => {
    data.articles.push(art(`a${t}1`, t, '취업규칙', 4, '준용'));
    data.links.push(link(t, `a${t}1`, lawArticleId, state));
    data.mentions.push({ tenantId: t, articleId: `a${t}1`, lawId: 'L' });
    data.users.push({ id: `${t}-admin`, tenantId: t, role: 'admin' });
  };
  const MENTION_ONLY = [VERSION_LINE, '이 법령을 조 번호 없이 언급한 우리 조문 1곳: 취업규칙 제4조(준용)', '법령 조항에 연결하고 확정해야 개정 후보가 만들어집니다.'];

  it('바뀌지 않은 조항(제70조)의 연결만 걸려 있으면 언급으로 센다 — 추천이든 확정이든 그 연결은 이 판의 알림 길이 아니다', async () => {
    const data = seed();
    withTenant(data, 'J', 'la70', 'suggested');
    withTenant(data, 'K', 'la70', 'confirmed');
    const { prisma } = fakeDb(data);
    const { tenants, rows } = await planHeadsUp(prisma, ANCHOR);
    expect(bodyOf(rows, 'J-admin')).toEqual(MENTION_ONLY);
    expect(bodyOf(rows, 'K-admin')).toEqual(MENTION_ONLY);
    // 언급뿐인 회사와 같다 — 판의 첫 변경을 펼친다
    expect(['J-admin', 'K-admin'].map((u) => linkOf(rows, u))).toEqual(['/laws/L?change=e1', '/laws/L?change=e1']);
    expect(tenants).toBe(6);
  });

  it('이 판의 변경에 닿는 확정 연결이 걸린 조문은 언급에서 뺀다 — 그 조문은 개정 후보로 간다(위 조항에 건 연결도 같다)', async () => {
    const data = seed();
    withTenant(data, 'P', 'la2', 'confirmed'); // 바뀐 제2조에 확정
    withTenant(data, 'Q', 'la60', 'confirmed'); // 조 머리(제60조)에 확정 — 제60조제1항 개정이 닿는다
    const { prisma } = fakeDb(data);
    const { tenants, rows } = await planHeadsUp(prisma, ANCHOR);
    expect(rows.filter((r) => r.tenantId === 'P' || r.tenantId === 'Q')).toEqual([]);
    expect(tenants).toBe(4);
  });

  it('닿는 추천 연결이 걸린 조문은 추천 쪽에서 한 번만 세고, 반려한 연결만 걸린 조문의 언급은 그대로 센다', async () => {
    const data = seed();
    withTenant(data, 'T', 'la1', 'suggested'); // 바뀐 제1조에 추천 — 같은 조문의 언급과 겹친다
    withTenant(data, 'V', 'la2', 'rejected'); // 바뀐 제2조의 연결을 반려했다
    const { prisma } = fakeDb(data);
    const { rows } = await planHeadsUp(prisma, ANCHOR);
    expect(bodyOf(rows, 'T-admin')).toEqual([VERSION_LINE, '바뀐 조항에 추천 연결이 걸린 우리 조문 1곳: 취업규칙 제4조(준용)', '연결을 확정해야 개정 후보가 만들어집니다.']);
    expect(bodyOf(rows, 'V-admin')).toEqual(MENTION_ONLY);
  });
});

/**
 * 최종 검토(12/21) — 한 조문에 조 머리 확정(제60조)과 항 추천(제60조제1항)이 함께 걸린 실제 모양을 연결 행으로 돌린다. 제60조제1항
 * 개정(e601)은 위 조항 확정으로 그 조문에 닿는다 — 그 변경의 후보는 확정 연결 쪽 몫이라 그 추천은 그 변경으로는 세지 않는다
 * (law-change-headsup-rules, 대장 D-33).
 */
describe('한 조문에 조 머리 확정과 항 추천이 함께 걸린 회사 — 실제 연결로 (최종 검토 12/21)', () => {
  const withOverlap = (extra: FakeLink[] = []) => {
    const data = seed();
    data.articles.push(art('aO1', 'O', '취업규칙', 30, '휴가'), art('aO2', 'O', '취업규칙', 31, '휴일'));
    data.links.push(link('O', 'aO1', 'la60', 'confirmed'), link('O', 'aO1', 'la601', 'suggested'), ...extra);
    data.users.push({ id: 'O-admin', tenantId: 'O', role: 'admin' });
    return data;
  };

  it('겹친 추천뿐이면 받지 않는다 — 받는 회사·사람이 그 회사가 없을 때와 같다', async () => {
    const plan = await planHeadsUp(fakeDb(withOverlap()).prisma, ANCHOR);
    expect(plan.tenants).toBe(4);
    expect(plan.rows.map((r) => r.userId)).toEqual(['B-admin', 'C-admin', 'M-admin', 'S-admin', 'S-editor']);
  });

  it('다른 조문의 추천이 따로 닿으면 그 조문만 세고, 펼칠 변경은 그 조문이 닿는 변경이다', async () => {
    const { rows } = await planHeadsUp(fakeDb(withOverlap([link('O', 'aO2', 'la1', 'suggested')])).prisma, ANCHOR);
    expect(bodyOf(rows, 'O-admin')).toEqual([VERSION_LINE, '바뀐 조항에 추천 연결이 걸린 우리 조문 1곳: 취업규칙 제31조(휴일)', '연결을 확정해야 개정 후보가 만들어집니다.']);
    expect(linkOf(rows, 'O-admin')).toBe('/laws/L?change=e1');
  });

  it('겹친 조문이 법령을 언급해도 언급으로 세지 않는다 — 그 조문은 확정 연결로 후보에 간다', async () => {
    const data = withOverlap();
    data.mentions.push({ tenantId: 'O', articleId: 'aO1', lawId: 'L' });
    const plan = await planHeadsUp(fakeDb(data).prisma, ANCHOR);
    expect(plan.rows.filter((r) => r.tenantId === 'O')).toEqual([]);
    expect(plan.tenants).toBe(4);
  });

  it('변경마다 가른다 — 항 확정(제60조제1항)과 조 머리 추천(제60조)이 한 조문에 걸리면, 확정이 닿지 않는 제60조제2항 변경으로 센다', async () => {
    const data = seed();
    data.lawArticles.push({ id: 'la602', lawId: 'L', nodeKey: '60/2/' });
    data.events.push({ ...data.events[0], id: 'e602', nodeKey: '60/2/', lawArticleId: 'la602' });
    data.articles.push(art('aP1', 'P', '취업규칙', 40, '연장근로'));
    data.links.push(link('P', 'aP1', 'la601', 'confirmed'), link('P', 'aP1', 'la60', 'suggested'));
    data.users.push({ id: 'P-admin', tenantId: 'P', role: 'admin' });
    const { rows } = await planHeadsUp(fakeDb(data).prisma, ANCHOR);
    expect(bodyOf(rows, 'P-admin')).toEqual([VERSION_LINE, '바뀐 조항에 추천 연결이 걸린 우리 조문 1곳: 취업규칙 제40조(연장근로)', '연결을 확정해야 개정 후보가 만들어집니다.']);
    // 제60조제1항 변경(e601)에는 같은 조문의 확정이 닿아 세지 않는다 — 펼칠 변경은 그 뒤의 e602
    expect(linkOf(rows, 'P-admin')).toBe('/laws/L?change=e602');
  });
});

describe('처리 표시와 알림은 함께 — 한 번만 (T-240)', () => {
  const processed = (data: FakeData) => data.events.filter((e) => e.amendmentsProcessedAt).map((e) => e.id).sort();

  it('첫 변경을 표시하며 알림을 쓰고, 다시 불러도(이미 표시됨) 더 쓰지 않는다', async () => {
    const data = seed();
    const { prisma, notifications } = fakeDb(data);
    expect(await markProcessed(prisma, ANCHOR)).toBe(4);
    expect(notifications).toHaveLength(5);
    expect(processed(data)).toEqual(['e1']);
    expect(await markProcessed(prisma, ANCHOR)).toBe(0);
    expect(notifications).toHaveLength(5);
  });

  it('계획을 세운 뒤 다른 실행이 먼저 표시했으면(갱신 0행) 보내지 않는다', async () => {
    const data = seed();
    const { prisma, notifications, hooks } = fakeDb(data);
    hooks.beforeTransaction = () => (data.events.find((e) => e.id === 'e1')!.amendmentsProcessedAt = new Date('2026-12-19T01:00:01.000Z'));
    expect(await markProcessed(prisma, ANCHOR)).toBe(0);
    expect(notifications).toHaveLength(0);
  });

  it('알림 쓰기가 실패하면 표시도 되돌려진다 — 표시만 남아 알림이 영영 안 가는 일이 없다', async () => {
    const data = seed();
    const { prisma, notifications, hooks } = fakeDb(data);
    hooks.createManyFails = 1;
    await expect(markProcessed(prisma, ANCHOR)).rejects.toThrow('알림 쓰기 실패');
    expect(processed(data)).toEqual([]);
    expect(await markProcessed(prisma, ANCHOR)).toBe(4);
    expect(notifications).toHaveLength(5);
  });

  it('첫 변경이 아닌 이벤트와 판이 없는 이벤트는 표시만 한다', async () => {
    const data = seed();
    const { prisma, notifications } = fakeDb(data);
    expect(await markProcessed(prisma, { id: 'e601', lawVersionId: 'V' })).toBe(0);
    expect(processed(data)).toEqual(['e601']);
    expect(notifications).toHaveLength(0);
  });
});

describe('동기화 끝의 이벤트 처리가 부르는 모양 (T-240)', () => {
  function service(data: FakeData) {
    const fake = fakeDb(data);
    const svc = new AmendmentsService(fake.prisma, null as never, null as never);
    const generate = vi.spyOn(svc, 'generateForEvent');
    vi.spyOn((svc as unknown as { log: { warn: () => void } }).log, 'warn').mockImplementation(() => undefined);
    return { ...fake, svc, generate };
  }
  const made = { created: [{ id: 'cand' }] } as never;

  it('후보는 확정 연결이 닿는 회사에만 만들고(C·D), 확인 알림은 판마다 한 번 — 후보 알림을 받은 C 도 남은 추천으로 받는다', async () => {
    const data = seed();
    const { svc, generate, notifications } = service(data);
    generate.mockResolvedValue(made);
    const summary = await svc.processPendingEvents();
    expect(summary).toEqual({ events: 3, tenants: 2, created: 2, failed: 0, noticeFailed: 0, headsUps: 4 });
    // 확정 연결은 제2조(e2)에만 있다 — 추천·언급뿐인 회사(S·M·B)로는 후보 생성을 부르지 않는다
    expect(generate.mock.calls.map(([tenantId, eventId]) => `${tenantId}|${eventId}`).sort()).toEqual(['C|e2', 'D|e2']);
    expect(notifications.map((n) => n.userId).sort()).toEqual(['B-admin', 'C-admin', 'M-admin', 'S-admin', 'S-editor']);
    expect(data.events.every((e) => e.amendmentsProcessedAt)).toBe(true);
    // 다시 돌려도(동기화 재실행) 처리할 이벤트가 없어 더 가지 않는다
    expect(await svc.processPendingEvents()).toEqual({ events: 0, tenants: 0, created: 0, failed: 0, noticeFailed: 0, headsUps: 0 });
    expect(notifications).toHaveLength(5);
  });

  it('첫 변경의 후보 생성이 실패하면 표시도 알림도 없다 — 다음 실행이 성공할 때 한 번만 간다', async () => {
    const data = seed();
    // 첫 변경(제1조)에 확정 연결을 둔 회사 D 의 생성이 한 번 실패한다
    data.links.push({ id: 'D-aD1-la1', tenantId: 'D', lawArticleId: 'la1', articleId: 'aD1', confirmState: 'confirmed' });
    const { svc, generate, notifications } = service(data);
    generate.mockImplementation((tenantId, eventId) => {
      const firstTry = tenantId === 'D' && eventId === 'e1' && generate.mock.calls.filter(([t, e]) => t === 'D' && e === 'e1').length === 1;
      return firstTry ? Promise.reject(new Error('생성 실패(시험)')) : Promise.resolve(made);
    });
    const first = await svc.processPendingEvents();
    expect(first).toMatchObject({ events: 3, failed: 1, headsUps: 0 });
    expect(notifications).toHaveLength(0);
    expect(data.events.filter((e) => !e.amendmentsProcessedAt).map((e) => e.id)).toEqual(['e1']);

    const second = await svc.processPendingEvents();
    expect(second).toMatchObject({ events: 1, failed: 0, headsUps: 4 });
    expect(notifications).toHaveLength(5);
    expect(await svc.processPendingEvents()).toMatchObject({ events: 0, headsUps: 0 });
    expect(notifications).toHaveLength(5);
  });

  it('표시·알림 쓰기가 실패한 이벤트는 실패로 세고 나머지를 이어 처리한다', async () => {
    const data = seed();
    const { svc, generate, notifications, hooks } = service(data);
    generate.mockResolvedValue(made);
    hooks.createManyFails = 1;
    expect(await svc.processPendingEvents()).toMatchObject({ events: 3, failed: 1, headsUps: 0 });
    expect(data.events.filter((e) => !e.amendmentsProcessedAt).map((e) => e.id)).toEqual(['e1']);
    expect(await svc.processPendingEvents()).toMatchObject({ events: 1, failed: 0, headsUps: 4 });
    expect(notifications).toHaveLength(5);
  });

  it('상한에 걸려도 판의 첫 변경이 그 판에서 먼저 처리된다 — 감지 시각이 같은 변경은 화면 순서(nodeKey)로 (검토 반영)', async () => {
    // seed 의 변경 셋은 감지 시각이 같고, 넣은 순서는 제60조제1항 · 제1조 · 제2조다
    const data = seed();
    const { svc, generate, notifications, prisma } = service(data);
    generate.mockResolvedValue(made);
    // 처리 표시를 찍은 순서로 본다. 상한은 판을 중간에서 가르지 않는다(T-159 — 후보 알림이 판마다 한 번이 되도록 상한에 잘린 판의
    // 남은 변경까지 처리한다). 전에는 상한 1 로 실행마다 변경 하나씩 처리되는 것으로 이 순서를 확인했다
    const events = (prisma as unknown as { lawChangeEvent: { updateMany: (a: { where: { id: string } }) => Promise<unknown> } }).lawChangeEvent;
    const mark = events.updateMany;
    const marked: string[] = [];
    events.updateMany = (a) => (marked.push(a.where.id), mark(a));
    expect(await svc.processPendingEvents(1)).toMatchObject({ events: 3, headsUps: 4 });
    expect(marked).toEqual(['e1', 'e2', 'e601']);
    expect(await svc.processPendingEvents(1)).toMatchObject({ events: 0, headsUps: 0 });
    expect(notifications).toHaveLength(5);
  });
});
