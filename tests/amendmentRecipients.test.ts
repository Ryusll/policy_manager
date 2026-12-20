import { describe, it, expect } from 'vitest';
import { revisionNotifyRecipients } from '../apps/api/src/notifications/revision-recipients';
import { amendmentRecipients, candidateShares } from '../apps/api/src/amendments/amendment-recipients';
import * as notifyModule from '../apps/api/src/amendments/amendment-notify';
import { MANUAL_FLAG, candidateNotice, sharesByRecipient } from '../apps/api/src/amendments/amendment-notice-rules';
import { AmendmentsService } from '../apps/api/src/amendments/amendments.service';

const { notifyBundle } = notifyModule;

/**
 * 개정 후보 알림을 받는 사람과 문구 (T-159, SRS LAW-6a ②) — 규정의 '개정 알림 팀·개인'을 따르고, 사람마다 자기 몫만 센다.
 * 실제 동기화·DB 를 거치는 확인은 통합 시험(tests/integration/amendment-notify-recipients.int.test.ts)이 한다.
 *
 * 가짜 DB 는 where 를 행에 그대로 대 본다 — 회사 조건을 빼면 다른 회사 행이 그대로 나와 시험이 실패한다. 모르는 칸은 던진다.
 */
type Role = 'admin' | 'editor' | 'viewer';
type Seed = {
  users: Array<{ id: string; tenantId: string; role: Role }>;
  groups: Array<{ id: string; tenantId: string; members: string[] }>;
  policies: Array<{ id: string; tenantId: string; title: string; metadata?: unknown }>;
  articles: Array<{ id: string; policyId: string }>;
};
type Row = Record<string, unknown>;
type Note = { tenantId: string; userId: string; kind: string; title: string; body: string; link: string };

function matches(row: Row, where: Row = {}, path = ''): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (!(k in row)) throw new Error(`가짜가 모르는 칸: ${path}${k}`);
    const cur = row[k];
    if (v === null || typeof v !== 'object') return cur === v;
    const cond = v as Row;
    if (Object.keys(cond).length === 1 && Array.isArray(cond.in)) return cond.in.includes(cur);
    if (cur === null || typeof cur !== 'object') throw new Error(`가짜가 모르는 조건: ${path}${k} ${JSON.stringify(v)}`);
    return matches(cur as Row, cond, `${path}${k}.`);
  });
}

function fakeDb(seed: Seed) {
  const written: Note[] = [];
  const policyOf = (id: string) => ({ metadata: null, ...seed.policies.find((p) => p.id === id)! });
  const find = (rows: Row[]) => (a: { where?: Row }) => Promise.resolve(rows.filter((r) => matches(r, a.where)));
  const db = {
    article: { findMany: (a: { where?: Row }) => find(seed.articles.map((x) => ({ id: x.id, chapter: { policy: policyOf(x.policyId) } })))(a) },
    notificationGroupMember: { findMany: (a: { where?: Row }) => find(seed.groups.flatMap((g) => g.members.map((userId) => ({ groupId: g.id, userId, group: { tenantId: g.tenantId } }))))(a) },
    user: { findMany: (a: { where?: Row }) => find(seed.users)(a) },
    userNotification: { createMany: (a: { data: Note[] }) => (written.push(...a.data), Promise.resolve({ count: a.data.length })) },
    $transaction: (work: (tx: unknown) => Promise<unknown>) => work(db),
  };
  return { db: db as never, written };
}

const notify = (userIds: string[], groupIds: string[] = []) => ({ revisionNotify: { enabled: true, userIds, groupIds } });
/**
 * 회사 t1 — 관리자 A, 편집자 E·E2, 직원 V. 회사 t2 — 관리자 O. 팀 g1(t1: E2·V), 팀 gx(t2 의 팀인데 구성원에 t1 의 E 가 든 잘못된 행).
 * 규정: off 설정 없음 · user 개인(E·V) · team 팀(g1) · viewer 직원만 · empty 켜기만 · other 다른 회사 사람과 팀 · mixed 다른 회사 사람과 E
 */
const seed = (): Seed => ({
  users: [
    { id: 'A', tenantId: 't1', role: 'admin' },
    { id: 'E', tenantId: 't1', role: 'editor' },
    { id: 'E2', tenantId: 't1', role: 'editor' },
    { id: 'V', tenantId: 't1', role: 'viewer' },
    { id: 'O', tenantId: 't2', role: 'admin' },
  ],
  groups: [
    { id: 'g1', tenantId: 't1', members: ['E2', 'V'] },
    { id: 'gx', tenantId: 't2', members: ['O', 'E'] },
  ],
  policies: [
    { id: 'off', tenantId: 't1', title: '취업규칙' },
    { id: 'user', tenantId: 't1', title: '복무규정', metadata: notify(['E', 'V']) },
    { id: 'team', tenantId: 't1', title: '인사규정', metadata: notify([], ['g1']) },
    { id: 'viewer', tenantId: 't1', title: '보안규정', metadata: notify(['V']) },
    { id: 'empty', tenantId: 't1', title: '여비규정', metadata: notify([]) },
    { id: 'other', tenantId: 't1', title: '감사규정', metadata: notify(['O'], ['gx']) },
    { id: 'mixed', tenantId: 't1', title: '회계규정', metadata: notify(['O', 'E']) },
    { id: 'theirs', tenantId: 't2', title: '남의 규정', metadata: notify(['A']) },
  ],
  articles: ['off', 'user', 'team', 'viewer', 'empty', 'other', 'mixed', 'theirs'].flatMap((p) => [{ id: `a-${p}`, policyId: p }, { id: `b-${p}`, policyId: p }]),
});
const made = (eventId: string, ...articleIds: string[]) => articleIds.map((articleId) => ({ eventId, articleId }));
/** 받는 사람 → 그 사람 몫의 조문 */
const sharesOf = async (items: Array<{ eventId: string; articleId: string }>, tenantId = 't1') =>
  Object.fromEntries((await candidateShares(fakeDb(seed()).db, tenantId, items)).map((s) => [s.userId, s.items.map((i) => i.articleId)]));

describe('규정의 개정 알림 팀·개인을 읽는 함수 하나 — 승인 알림과 후보 알림이 함께 쓴다 (T-159)', () => {
  const cfg = { enabled: true, userIds: ['E', 'V', 'O'], groupIds: ['g1', 'gx'] };

  it('역할을 주지 않으면(승인 알림) 직원도 받는다 — 우리 회사 사람만, 팀도 우리 회사 팀만', async () => {
    const { db } = fakeDb(seed());
    expect((await revisionNotifyRecipients(db, 't1', cfg)).sort()).toEqual(['E', 'E2', 'V']);
  });

  it('역할을 주면(후보 알림) 그 역할만 남는다', async () => {
    const { db } = fakeDb(seed());
    expect((await revisionNotifyRecipients(db, 't1', cfg, { roles: ['admin', 'editor'] })).sort()).toEqual(['E', 'E2']);
  });

  it('꺼져 있거나 아무도 지정하지 않았으면 빈 목록 — 대신 받을 사람은 부르는 쪽이 정한다', async () => {
    const { db } = fakeDb(seed());
    expect(await revisionNotifyRecipients(db, 't1', { ...cfg, enabled: false })).toEqual([]);
    expect(await revisionNotifyRecipients(db, 't1', { enabled: true, userIds: [], groupIds: [] })).toEqual([]);
  });

  it('전원(amendmentRecipients)은 그대로 관리자·편집자다 — 확인 알림(T-240)과 실패 알림이 쓴다', async () => {
    const { db } = fakeDb(seed());
    expect((await amendmentRecipients(db, 't1')).sort()).toEqual(['A', 'E', 'E2']);
  });

  it('전원을 읽는 함수는 옮기기 전 경로(amendment-notify)에서도 같은 함수로 나온다 — 그 경로로 가져다 쓰는 다른 모듈이 깨지지 않게', () => {
    // 이름으로 꺼낸다 — 내보내기를 빼면 타입 검사가 아니라 이 시험이 먼저 알려 준다(시험은 타입 검사 없이 돈다)
    expect((notifyModule as Record<string, unknown>).amendmentRecipients).toBe(amendmentRecipients);
  });
});

describe('후보를 받는 사람별로 나눈다 — 규정마다 정한다 (T-159)', () => {
  const EVERYONE = { A: ['a-off'], E: ['a-off'], E2: ['a-off'] };

  it('설정이 꺼진 규정은 관리자·편집자 전원 — 직원은 받지 않는다', async () => {
    expect(await sharesOf(made('e1', 'a-off'))).toEqual(EVERYONE);
  });

  it('개인을 지정하면 그 가운데 관리자·편집자만 — 함께 지정한 직원과 지정하지 않은 관리자는 빠진다', async () => {
    expect(await sharesOf(made('e1', 'a-user'))).toEqual({ E: ['a-user'] });
  });

  it('팀을 지정하면 구성원 가운데 관리자·편집자만', async () => {
    expect(await sharesOf(made('e1', 'a-team'))).toEqual({ E2: ['a-team'] });
  });

  it('거른 결과가 0명이면 전원 — 지정한 사람이 직원뿐일 때, 켜기만 하고 아무도 지정하지 않았을 때', async () => {
    expect(await sharesOf(made('e1', 'a-viewer'))).toEqual({ A: ['a-viewer'], E: ['a-viewer'], E2: ['a-viewer'] });
    expect(await sharesOf(made('e1', 'a-empty'))).toEqual({ A: ['a-empty'], E: ['a-empty'], E2: ['a-empty'] });
  });

  it('다른 회사 사용자·팀 id 는 무시한다 — 남은 사람이 없으면 우리 회사 전원, 있으면 그 사람만. 다른 회사 사람은 어느 쪽에도 없다', async () => {
    expect(await sharesOf(made('e1', 'a-other'))).toEqual({ A: ['a-other'], E: ['a-other'], E2: ['a-other'] });
    expect(await sharesOf(made('e1', 'a-mixed'))).toEqual({ E: ['a-mixed'] });
  });

  it('조문이 그 회사 것이 아니면 누구의 몫에도 들지 않는다 — 다른 회사 규정의 설정으로 우리 사람이 받지 않는다', async () => {
    expect(await sharesOf(made('e1', 'a-theirs'))).toEqual({});
    expect(await sharesOf(made('e1', 'a-theirs', 'a-off'))).toEqual(EVERYONE);
    // 그 조문의 회사에서 부르면 그 회사 사람이 받는다(지정한 A 는 다른 회사 사람이라 전원으로)
    expect(await sharesOf(made('e1', 'a-theirs'), 't2')).toEqual({ O: ['a-theirs'] });
  });

  it('규정 둘을 합친다 — 지정된 사람은 자기 규정과 지정 없는 규정을, 나머지는 지정 없는 규정만', async () => {
    const shares = await sharesOf([...made('e1', 'a-user', 'a-off'), ...made('e2', 'b-off', 'b-user')]);
    expect(shares).toEqual({ E: ['a-user', 'a-off', 'b-off', 'b-user'], A: ['a-off', 'b-off'], E2: ['a-off', 'b-off'] });
  });

  it('한 사람이 한 규정에 개인과 팀으로 겹쳐 지정돼도 후보를 한 번만 받는다', () => {
    const item = { eventId: 'e1', articleId: 'a1', policyId: 'p', policyTitle: '취업규칙' };
    expect(sharesByRecipient([item], new Map([['p', ['E', 'E']]]))).toEqual([{ userId: 'E', items: [item] }]);
  });
});

describe('문구 — 제목·본문·이동 주소 (T-159)', () => {
  const VERSION = '법률 제21700호, 2026. 5. 26. 공포, 2026. 11. 27. 시행';
  const changes = [
    { eventId: 'e1', label: '제1조' },
    { eventId: 'e2', label: '제2조' },
    { eventId: 'e3', label: '제60조제1항' },
  ];
  const item = (eventId: string, articleId: string, policyTitle = '취업규칙', reviewFlags: string[] = []) => ({ eventId, articleId, policyId: policyTitle, policyTitle, reviewFlags });
  const base = { lawId: 'L', lawName: '근로기준법', version: VERSION, lawEffectiveDate: '2026-11-27', changes };

  it('조항 하나, 조문 하나 — 제목에 그 조항, 이동은 그 변경', () => {
    const n = candidateNotice({ ...base, items: [item('e2', 'a1')] })!;
    expect(n.title).toBe('[법령 개정] 근로기준법 제2조');
    expect(n.link).toBe('/laws/L?change=e2');
    expect(n.body.split('\n')).toEqual(['우리 조문 1곳에 개정 후보를 만들었습니다.', '규정: 취업규칙', VERSION, '검토하고 승인해야 우리 규정에 반영됩니다.']);
  });

  it('조항 여럿 — 그 사람 몫 후보가 있는 첫 조항 뒤에 외 N개 조항, 이동도 그 첫 변경. 규정은 이름순으로 수와 함께', () => {
    const n = candidateNotice({ ...base, items: [item('e3', 'a1', '취업규칙'), item('e2', 'a2', '복무규정'), item('e3', 'a3', '복무규정')] })!;
    expect(n.title).toBe('[법령 개정] 근로기준법 제2조 외 1개 조항');
    expect(n.link).toBe('/laws/L?change=e2');
    expect(n.body.split('\n').slice(0, 2)).toEqual(['우리 조문 3곳에 개정 후보를 만들었습니다.', '규정 2개: 복무규정, 취업규칙']);
  });

  it('한 조문이 변경 둘로 후보 둘을 받으면 조문 수와 후보 수를 함께 적는다. 직접 써야 하는 후보도 건으로', () => {
    const n = candidateNotice({ ...base, items: [item('e1', 'a1'), item('e2', 'a1', '취업규칙', [MANUAL_FLAG]), item('e2', 'a2')] })!;
    expect(n.body.split('\n').slice(0, 3)).toEqual(['우리 조문 2곳에 개정 후보 3건을 만들었습니다.', '규정: 취업규칙', '그중 1건은 규칙으로 고칠 수 없어 직접 작성해야 합니다.']);
    const same = candidateNotice({ ...base, items: [item('e1', 'a1', '취업규칙', [MANUAL_FLAG, 'other']), item('e1', 'a2')] })!;
    expect(same.body).toContain('그중 1곳은 규칙으로 고칠 수 없어 직접 작성해야 합니다.');
  });

  it('규정이 많으면 이름은 셋까지만 적고 나머지는 수로', () => {
    const n = candidateNotice({ ...base, items: ['가', '나', '다', '라', '마'].map((p, i) => item('e1', `a${i}`, `${p}규정`)) })!;
    expect(n.body.split('\n')[1]).toBe('규정 5개: 가규정, 나규정, 다규정 외 2개');
  });

  it('판이 없는 변경은 전처럼 그 변경의 법령 시행일을 적고, 시행일도 모르면 그 줄이 없다', () => {
    const one = { ...base, version: '', changes: [changes[0]], items: [item('e1', 'a1')] };
    expect(candidateNotice(one)!.body.split('\n')).toEqual(['우리 조문 1곳에 개정 후보를 만들었습니다.', '규정: 취업규칙', '법령 시행일 2026-11-27', '검토하고 승인해야 우리 규정에 반영됩니다.']);
    expect(candidateNotice({ ...one, lawEffectiveDate: null })!.body.split('\n')).toHaveLength(3);
  });

  it('그 사람 몫 후보의 변경을 읽지 못했으면(그 사이 지워졌다) 알림을 만들지 않고, 일부만 읽었으면 읽은 것만 센다', () => {
    expect(candidateNotice({ ...base, items: [item('gone', 'a1')] })).toBeNull();
    const n = candidateNotice({ ...base, items: [item('gone', 'a1'), item('e3', 'a2')] })!;
    expect(n.title).toBe('[법령 개정] 근로기준법 제60조제1항');
    expect(n.body.split('\n')[0]).toBe('우리 조문 1곳에 개정 후보를 만들었습니다.');
  });
});

describe('연결 확정 뒤·일괄 처리의 묶음 알림도 같은 받는 사람 규칙 (T-159)', () => {
  it('사람마다 한 행, 자기 몫의 수만 — 지정된 편집자는 두 규정을, 나머지는 지정 없는 규정만 센다', async () => {
    const { db, written } = fakeDb(seed());
    const count = await notifyBundle(db, 't1', { made: [...made('e1', 'a-user', 'a-off'), ...made('e2', 'a-off')], origin: 'link_confirm' });
    expect(count).toBe(3);
    const of = (userId: string) => written.find((n) => n.userId === userId)!;
    expect(written.map((n) => n.userId).sort()).toEqual(['A', 'E', 'E2']);
    expect(of('E')).toMatchObject({ tenantId: 't1', kind: 'law_amendment', title: '[법령 개정] 개정 후보 3건', link: '/amendments' });
    expect(of('E').body).toContain('법령 관계를 확정한 조문 2곳에 개정 후보 3건을 만들었습니다(최근 30일 안에 시행됐거나 앞으로 시행될 법령 개정 2건).');
    expect(of('A').title).toBe('[법령 개정] 개정 후보 2건');
    expect(of('A').body).toContain('법령 관계를 확정한 조문 1곳에 개정 후보 2건을 만들었습니다(최근 30일 안에 시행됐거나 앞으로 시행될 법령 개정 2건).');
  });

  it('받을 사람이 없으면(만든 것이 없거나 조문이 그 회사 것이 아니다) 쓰지 않는다', async () => {
    const { db, written } = fakeDb(seed());
    expect(await notifyBundle(db, 't1', { made: [], origin: 'catchup' })).toBe(0);
    expect(await notifyBundle(db, 't1', { made: made('e1', 'a-theirs'), origin: 'catchup' })).toBe(0);
    expect(written).toEqual([]);
  });
});

describe('개정 후보 승인 알림은 그대로다 — 규정에 지정한 사람은 직원도 받는다 (T-159 가 바꾸지 않은 동작)', () => {
  // 결정 알림을 쓰는 곳은 서비스 안쪽 메서드라 이름으로 꺼내 부른다. 승인 전체를 거치는 확인은 통합 시험(amendments-approval)이 한다
  type Decide = { notifyDecision: (tx: unknown, tenantId: string, cand: unknown, d: Record<string, unknown>) => Promise<void> };
  /** 복무규정(E·V 를 개인으로 지정) 제3조의 후보 — E2 가 만들고 관리자 A 가 결정한다 */
  const decide = async (kind: 'approved' | 'rejected') => {
    const { db, written } = fakeDb(seed());
    const svc = new AmendmentsService(db, null as never, null as never) as unknown as Decide;
    const cand = {
      id: 'c1',
      articleId: 'a-user',
      createdBy: 'E2',
      article: { number: 3, title: '휴일', chapter: { policy: { id: 'user', code: 'HR-02', title: '복무규정', metadata: notify(['E', 'V']) } } },
      changeEvent: { nodeKey: '60//', law: { lawName: '근로기준법' }, lawArticle: { label: '제60조' } },
    };
    const d = { kind, actorId: 'A', requesterId: null, note: '법령 개정 반영', versionId: 'v9', effectiveDate: new Date('2026-12-01T00:00:00.000Z'), today: new Date('2026-12-21T00:00:00.000Z') };
    await svc.notifyDecision(db, 't1', cand, d);
    return written;
  };

  it('승인하면 지정된 편집자와 직원이 [개정 시행] 알림을 받는다 — 후보 생성 알림처럼 관리자·편집자로 거르지 않는다', async () => {
    const written = await decide('approved');
    const revision = written.filter((n) => n.kind === 'policy_revision');
    expect(revision.map((n) => n.userId).sort()).toEqual(['E', 'V']);
    expect(revision.map((n) => n.title)).toEqual(['[개정 시행] 복무규정', '[개정 시행] 복무규정']);
    // 후보를 만든 사람은 결과 알림을 받고, 결정한 사람은 아무것도 받지 않는다
    expect(written.filter((n) => n.kind === 'law_amendment').map((n) => [n.userId, n.link])).toEqual([['E2', '/amendments/c1']]);
    expect(written.some((n) => n.userId === 'A')).toBe(false);
  });

  it('반려면 지정된 사람에게 가지 않는다 — 후보를 만든 사람만 결과를 받는다', async () => {
    const written = await decide('rejected');
    expect(written.map((n) => [n.userId, n.kind])).toEqual([['E2', 'law_amendment']]);
  });
});
