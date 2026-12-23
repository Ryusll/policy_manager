import { describe, it, expect } from 'vitest';
import { VERSION_FILL_MAX, versionGroups, withWholeVersions } from '../apps/api/src/amendments/amendment-notice-rules';
import { ev, seed, service, V1, V2 } from './amendmentVersionNoticeKit';

/**
 * 동기화 끝의 후보 알림을 법령 판마다 한 번 (T-159, SRS LAW-6a ②) — 판으로 묶어 돌고, 알림을 쓴 뒤 처리 표시를 찍는 모양.
 * 실제 동기화·DB 를 거치는 확인은 통합 시험(tests/integration/amendment-notify-recipients.int.test.ts)이 한다.
 * 판을 도는 중 읽기·쓰기가 실패했을 때는 tests/amendmentNoticeGaps.test.ts 가 본다.
 *
 * 가짜 DB 와 가짜 후보 생성, 시험 자료(회사 C·D, 판 V1·V2)는 tests/amendmentVersionNoticeKit.ts 에 있다.
 */

describe('판으로 묶기 — 순수 규칙 (T-159)', () => {
  const e = (id: string, lawVersionId: string | null) => ({ id, lawVersionId });

  it('같은 판의 변경은 한 묶음, 판이 처음 나온 순서. 판이 없는 변경은 하나씩 따로', () => {
    const groups = versionGroups([e('a1', 'A'), e('x', null), e('b1', 'B'), e('a2', 'A'), e('y', null)]);
    expect(groups.map((g) => g.map((x) => x.id))).toEqual([['a1', 'a2'], ['x'], ['b1'], ['y']]);
  });

  it('상한에 잘린 판은 남은 변경을 끝까지 채운다 — 남은 변경이 상한보다 많아도. 판이 없는 변경은 건드리지 않는다', () => {
    // 상한 3 으로 읽은 묶음이 판 B 의 첫 변경에서 끊겼다 — B 의 남은 변경은 상한보다 많아도(여기서는 넷) 모두 채운다
    const batch = [e('a1', 'A'), e('x', null), e('b1', 'B')];
    const pending = [e('a1', 'A'), e('b1', 'B'), e('b2', 'B'), e('b3', 'B'), e('b4', 'B'), e('b5', 'B')];
    expect(withWholeVersions(batch, pending).map((x) => x.id)).toEqual(['a1', 'x', 'b1', 'b2', 'b3', 'b4', 'b5']);
    // 이미 다 든 판은 그대로다
    expect(withWholeVersions(batch, [e('a1', 'A'), e('b1', 'B')]).map((x) => x.id)).toEqual(['a1', 'x', 'b1']);
  });

  it('채우는 것은 처리 전 변경이 1,000개 이하인 판까지다 — 그보다 큰 판은 채우지 않아 실행마다 상한만큼 나뉜다', () => {
    const many = (v: string, n: number) => Array.from({ length: n }, (_, i) => e(`${v}${i + 1}`, v));
    const ids = (rows: Array<{ id: string }>) => rows.map((x) => x.id);
    expect(VERSION_FILL_MAX).toBe(1_000);
    // 꼭 1,000개인 판 — 묶음에 100개가 들었으면 나머지 900개를 읽은 순서대로 채운다
    const exact = many('A', 1_000);
    expect(ids(withWholeVersions(exact.slice(0, 100), exact))).toEqual(ids(exact));
    // 1,001개인 판 — 채우지 않는다. 읽은 100개만 처리한다
    const over = many('B', 1_001);
    expect(ids(withWholeVersions(over.slice(0, 100), over))).toEqual(ids(over.slice(0, 100)));
    // 큰 판과 작은 판이 함께 잘렸으면 작은 판만 채운다 — 크기는 판마다 따로 센다
    const small = many('C', 3);
    expect(ids(withWholeVersions([over[0], small[0]], [...over, ...small]))).toEqual(['B1', 'C1', 'C2', 'C3']);
  });
});

describe('동기화 끝 처리 — 후보 알림은 판마다 한 번, 받는 사람은 규정의 알림 팀·개인 (T-159)', () => {
  it('한 판의 변경 셋 → 사람마다 1건. 자기 몫만 세고, 알림을 쓴 뒤에 처리 표시를 찍는다', async () => {
    const { svc, notes, notifications, markedAtWrite, processed } = service(seed(V2()));
    // 회사 수는 새 후보가 생긴 회사를 한 번씩 센다(C·D) — 변경마다 세면 C 가 세 번 들어 4 가 된다
    expect(await svc.processPendingEvents()).toEqual({ events: 3, tenants: 2, created: 4, failed: 0, noticeFailed: 0, headsUps: 0 });
    // 관리자 — 지정 없는 취업규칙(제1·2조)만. 복무규정은 지정된 편집자에게만 간다(함께 지정한 직원은 받지 않는다)
    expect(notes('C-admin')).toHaveLength(1);
    expect(notes('C-admin')[0]).toMatchObject({ tenantId: 'C', kind: 'law_amendment', title: '[법령 개정] 근로기준법 제1조 외 1개 조항', link: '/laws/L?change=e21' });
    expect(notes('C-admin')[0].body.split('\n')).toEqual([
      '우리 조문 2곳에 개정 후보를 만들었습니다.',
      '규정: 취업규칙',
      '법률 제21700호, 2026. 5. 26. 공포, 2026. 11. 27. 시행',
      '검토하고 승인해야 우리 규정에 반영됩니다.',
    ]);
    // 편집자 — 취업규칙과 복무규정 둘 다
    expect(notes('C-editor')).toHaveLength(1);
    expect(notes('C-editor')[0].title).toBe('[법령 개정] 근로기준법 제1조 외 2개 조항');
    expect(notes('C-editor')[0].body.split('\n').slice(0, 2)).toEqual(['우리 조문 3곳에 개정 후보를 만들었습니다.', '규정 2개: 복무규정, 취업규칙']);
    expect(notes('C-viewer')).toEqual([]);
    // 다른 회사 — 자기 조문만, 자기 회사 사람에게만
    expect(notes('D-admin').map((n) => n.title)).toEqual(['[법령 개정] 근로기준법 제1조']);
    expect(notifications.every((n) => n.userId.startsWith(`${n.tenantId}-`))).toBe(true);
    expect(markedAtWrite).toEqual([]);
    expect(processed()).toEqual(['e21', 'e22', 'e23']);
    // 다시 돌려도 처리할 변경이 없어 더 가지 않는다
    expect(await svc.processPendingEvents()).toMatchObject({ events: 0, created: 0 });
    expect(notifications).toHaveLength(3);
  });

  it('확인 알림(T-240)은 따로 그대로 간다 — 같은 판에 확정 연결과 추천 연결이 함께 있으면 각각 1건', async () => {
    const data = seed(V2());
    data.articles.push({ id: 'aC9', owner: 'C', policy: '취업규칙', number: 9, title: '준용' });
    data.links.push({ id: 'C-aC9', tenantId: 'C', lawArticleId: 'la2', articleId: 'aC9', confirmState: 'suggested' });
    const { svc, notes } = service(data);
    expect(await svc.processPendingEvents()).toMatchObject({ failed: 0, headsUps: 1 });
    expect(notes('C-admin').map((n) => n.title).sort()).toEqual(['[법령 개정 · 확인 필요] 근로기준법', '[법령 개정] 근로기준법 제1조 외 1개 조항']);
    expect(notes('C-editor')).toHaveLength(2);
  });

  it('상한이 판을 중간에서 자르지 않는다 — 잘린 판의 남은 변경까지 처리해 판마다 1건', async () => {
    const { svc, notes, processed } = service(seed([...V1(), ...V2()]));
    // 상한 3 이면 V1 의 둘과 V2 의 첫 변경에서 끊긴다 — V2 의 나머지 둘을 마저 처리한다
    expect(await svc.processPendingEvents(3)).toMatchObject({ events: 5, failed: 0 });
    expect(processed()).toHaveLength(5);
    expect(notes('C-admin').map((n) => n.link)).toEqual(['/laws/L?change=e11', '/laws/L?change=e21']);
    expect(notes('C-admin').map((n) => n.body.split('\n')[2])).toEqual(['법률 제21600호, 2026. 3. 10. 공포, 2026. 9. 11. 시행', '법률 제21700호, 2026. 5. 26. 공포, 2026. 11. 27. 시행']);
  });

  it('상한보다 큰 판도 한 실행에 끝까지 처리해 사람마다 1건이다 — 실행마다 나눠 알리지 않는다', async () => {
    const { svc, notes, processed } = service(seed(V2()));
    // 상한 2 로 읽으면 변경 셋짜리 판의 둘에서 끊긴다 — 남은 하나까지 마저 처리한다(요약의 events 가 상한보다 크다)
    expect(await svc.processPendingEvents(2)).toMatchObject({ events: 3, created: 4, failed: 0 });
    expect(processed()).toEqual(['e21', 'e22', 'e23']);
    expect(notes('C-editor').map((n) => n.title)).toEqual(['[법령 개정] 근로기준법 제1조 외 2개 조항']);
    expect(notes('C-admin').map((n) => n.title)).toEqual(['[법령 개정] 근로기준법 제1조 외 1개 조항']);
    expect(await svc.processPendingEvents(2)).toMatchObject({ events: 0 });
    expect(notes('C-editor')).toHaveLength(1);
  });

  it('처리 전 변경이 1,000개를 넘는 판만 실행마다 나뉜다 — 남은 변경이 1,000개 이하가 되면 그 실행에서 끝낸다', async () => {
    // 조항 1,001개가 바뀐 판. 읽는 순서(조항 키의 글자 순)로 제1조는 앞 100개 안에, 제2·3조는 그 뒤에 있다
    const huge = (n: number) => Array.from({ length: n }, (_, i) => ev(`h${i + 1}`, `${i + 1}//`, 'V2'));
    const { svc, notes, processed } = service(seed(huge(1_001)));
    expect(await svc.processPendingEvents(100)).toMatchObject({ events: 100, created: 2, failed: 0 });
    expect(processed()).toHaveLength(100);
    expect(notes('C-admin').map((n) => n.title)).toEqual(['[법령 개정] 근로기준법 제1조']);
    // 남은 901개는 1,000개 이하라 상한(100)을 넘겨 끝까지 처리한다 — 이 판의 알림은 실행 둘에 한 건씩, 모두 두 건이다
    expect(await svc.processPendingEvents(100)).toMatchObject({ events: 901, created: 2, failed: 0 });
    expect(processed()).toHaveLength(1_001);
    expect(notes('C-admin').map((n) => n.title)).toEqual(['[법령 개정] 근로기준법 제1조', '[법령 개정] 근로기준법 제2조']);
    expect(notes('C-editor').map((n) => n.title)).toEqual(['[법령 개정] 근로기준법 제1조', '[법령 개정] 근로기준법 제2조 외 1개 조항']);

    // 꼭 1,000개인 판은 한 실행에 끝까지 — 사람마다 1건
    const exact = service(seed(huge(1_000)));
    expect(await exact.svc.processPendingEvents(100)).toMatchObject({ events: 1_000, created: 4, failed: 0 });
    expect(exact.notes('C-editor').map((n) => n.title)).toEqual(['[법령 개정] 근로기준법 제1조 외 2개 조항']);
    expect(exact.notes('C-admin').map((n) => n.title)).toEqual(['[법령 개정] 근로기준법 제1조 외 1개 조항']);
  });

  it('상한은 판과 판 사이에서만 끊는다 — 묶음에 들지 못한 판은 다음 실행에서 통째로 처리한다', async () => {
    const { svc, notes, processed } = service(seed([...V1(), ...V2()]));
    // 상한 2 는 먼저 감지된 판 V1(변경 둘)에서 꽉 찬다 — V2 는 건드리지 않는다
    expect(await svc.processPendingEvents(2)).toMatchObject({ events: 2, failed: 0 });
    expect(processed()).toEqual(['e11', 'e12']);
    expect(notes('C-admin').map((n) => n.link)).toEqual(['/laws/L?change=e11']);
    expect(await svc.processPendingEvents(2)).toMatchObject({ events: 3, failed: 0 });
    expect(notes('C-admin').map((n) => n.link)).toEqual(['/laws/L?change=e11', '/laws/L?change=e21']);
    expect(notes('C-editor').map((n) => n.title)).toEqual(['[법령 개정] 근로기준법 제1조 외 1개 조항', '[법령 개정] 근로기준법 제1조 외 2개 조항']);
  });

  it('판이 없는 변경은 전처럼 변경마다 1건 — 판 표기 대신 법령 시행일', async () => {
    const { svc, notes } = service(seed([ev('e01', '1//', null), ev('e02', '2//', null)]));
    expect(await svc.processPendingEvents()).toMatchObject({ events: 2, failed: 0 });
    expect(notes('C-admin').map((n) => n.title)).toEqual(['[법령 개정] 근로기준법 제1조', '[법령 개정] 근로기준법 제2조']);
    expect(notes('C-admin')[0].body.split('\n')).toEqual(['우리 조문 1곳에 개정 후보를 만들었습니다.', '규정: 취업규칙', '법령 시행일 2026-11-27', '검토하고 승인해야 우리 규정에 반영됩니다.']);
  });

  it('판의 일부가 실패해 다음 실행에서 마저 만들면, 새로 만든 후보만 담은 알림이 한 번 더 간다', async () => {
    const { svc, notes, failing, processed } = service(seed(V2()));
    failing.add('C|e22');
    expect(await svc.processPendingEvents()).toMatchObject({ events: 3, created: 3, failed: 1 });
    expect(processed()).toEqual(['e21', 'e23']);
    expect(notes('C-admin').map((n) => n.title)).toEqual(['[법령 개정] 근로기준법 제1조']);
    expect(await svc.processPendingEvents()).toMatchObject({ events: 1, created: 1, failed: 0 });
    expect(notes('C-admin').map((n) => n.title)).toEqual(['[법령 개정] 근로기준법 제1조', '[법령 개정] 근로기준법 제2조']);
    // 다른 회사(D)는 첫 실행에서 끝났다 — 다시 처리된 변경으로 또 받지 않는다
    expect(notes('D-admin')).toHaveLength(1);
    expect(await svc.processPendingEvents()).toMatchObject({ events: 0 });
    expect(notes('C-admin')).toHaveLength(2);
  });

  it('알림 쓰기가 실패하면 그 자리에서 한 번 더 해 본다. 두 번 다 실패하면 알림 실패로 따로 세고 로그에 남기되 처리 표시는 찍는다', async () => {
    const once = service(seed(V2()));
    once.hooks.createManyFails = 1;
    expect(await once.svc.processPendingEvents()).toMatchObject({ created: 4, failed: 0, noticeFailed: 0 });
    expect(once.notifications).toHaveLength(3);
    // 다시 써서 갔더라도 첫 실패는 흔적을 남긴다 — 되풀이되면 로그에서 보여야 한다
    expect(once.warn).toHaveBeenCalledTimes(1);
    expect(once.warn.mock.calls[0][0]).toContain('tenant C, events e21,e22,e23');
    expect(once.error).not.toHaveBeenCalled();

    const twice = service(seed(V2()));
    twice.hooks.createManyFails = 2;
    // 회사 C 의 알림만 못 썼다 — D 는 받고, 변경은 모두 처리됨으로 남는다(후보는 목록에 있다).
    // failed 는 다음 실행이 다시 처리하는 실패만 센다. 이 알림은 다시 가지 않으므로 noticeFailed(회사·판마다 1)에 따로 센다
    expect(await twice.svc.processPendingEvents()).toMatchObject({ created: 4, failed: 0, noticeFailed: 1 });
    expect(twice.notifications.map((n) => n.userId)).toEqual(['D-admin']);
    expect(twice.processed()).toEqual(['e21', 'e22', 'e23']);
    expect(twice.warn).toHaveBeenCalledTimes(1);
    expect(twice.error).toHaveBeenCalledTimes(1);
    expect(twice.error.mock.calls[0][0]).toContain('tenant C, events e21,e22,e23');

    // 한 회사가 두 판의 알림을 못 받았으면 2 다 — 회사 수가 아니라 쓰지 못한 알림(회사·판)의 수
    const data = seed([...V1(), ...V2()]);
    data.links = data.links.filter((l) => l.tenantId === 'C');
    const both = service(data);
    both.hooks.createManyFails = 4;
    expect(await both.svc.processPendingEvents()).toMatchObject({ events: 5, tenants: 1, failed: 0, noticeFailed: 2 });
    expect(both.notifications).toEqual([]);
    expect(both.processed()).toHaveLength(5);
  });
});
