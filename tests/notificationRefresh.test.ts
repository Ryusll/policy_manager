import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { QueryClient } from '@tanstack/react-query';
import { invalidateAmendmentCounts } from '../apps/web/src/api/amendmentSummary';
import { invalidateNotifications, NOTIFICATIONS_KEY, NOTIFICATIONS_UNREAD_KEY } from '../apps/web/src/api/notifications';
import { BELL_PANEL_CLASS } from '../apps/web/src/components/NotificationBell';

/**
 * 개정 알림을 따라가는 화면 — 실제 Chrome 확인 2차(12/21, notify)에서 나온 넷.
 *
 * 막고 싶은 사고
 * - 추천 연결을 확정해 후보와 '개정 후보 N건' 알림이 생겼는데 벨의 수와 목록이 45초 동안 그대로다(T-149·T-159).
 * - 390 폭에서 벨 창이 화면 왼쪽 밖으로 61px 나가 제목 머리와 '자세히 보기'가 가려진다.
 * - 같은 법령 화면에 머문 채 다른 알림을 누르면 주소만 바뀌고 그 변경이 펼쳐지지 않는다(판마다 후보 알림과 확인 알림이 함께 온다).
 * - 벨 본문의 조문 이름이 줄 끝에서 음절 단위로 갈린다.
 */
const SRC = (p: string) => readFileSync(new URL(`../apps/web/src/${p}`, import.meta.url), 'utf8');

function seeded() {
  const qc = new QueryClient();
  qc.setQueryData(['amendments', 'pending-count'], 3);
  qc.setQueryData([...NOTIFICATIONS_KEY], [{ id: 'n1' }]);
  qc.setQueryData([...NOTIFICATIONS_UNREAD_KEY], { count: 1 });
  qc.setQueryData(['law-links', 'by-article', 'a1'], []);
  return qc;
}
const invalidated = (qc: QueryClient, key: readonly unknown[]) => qc.getQueryState([...key])?.isInvalidated;

describe('후보가 생길 수 있는 동작 뒤에는 벨도 다시 읽는다 (화면 확인 2차)', () => {
  it('invalidateAmendmentCounts — 개정 후보 숫자와 함께 벨의 목록·안 읽은 수를 무효로 한다', async () => {
    const qc = seeded();
    await invalidateAmendmentCounts(qc);
    expect(invalidated(qc, ['amendments', 'pending-count'])).toBe(true);
    expect(invalidated(qc, NOTIFICATIONS_KEY)).toBe(true);
    expect(invalidated(qc, NOTIFICATIONS_UNREAD_KEY)).toBe(true);
    // 상관없는 조회는 건드리지 않는다
    expect(invalidated(qc, ['law-links', 'by-article', 'a1'])).toBe(false);
  });

  it('invalidateNotifications — 키 둘을 다 무효로 한다(앞머리가 달라 하나로는 다른 하나가 무효가 되지 않는다)', async () => {
    const qc = seeded();
    await invalidateNotifications(qc);
    expect(invalidated(qc, NOTIFICATIONS_KEY)).toBe(true);
    expect(invalidated(qc, NOTIFICATIONS_UNREAD_KEY)).toBe(true);
    expect(invalidated(qc, ['amendments', 'pending-count'])).toBe(false);
  });

  it('한 건 확정(조문 패널)과 한꺼번에 확정(찾기 창)이 이 함수를 거친다', () => {
    expect(SRC('components/LawLinksPanel.tsx')).toMatch(/invalidateAmendmentCounts\(queryClient\)/);
    expect(SRC('api/lawLinkFind.ts')).toMatch(/export function refreshAfterBulkConfirm[\s\S]*?invalidateAmendmentCounts\(qc\)/);
  });

  it('벨의 읽음 처리도 같은 함수로 두 키를 다시 읽는다(키 문자열을 따로 적지 않는다)', () => {
    const bell = SRC('components/NotificationBell.tsx');
    expect(bell.match(/onSuccess: \(\) => invalidateNotifications\(qc\)/g)?.length).toBe(2);
    expect(bell).not.toMatch(/queryKey: \['notifications/);
  });
});

describe('좁은 화면의 벨 창 — 화면 안에 둔다 (화면 확인 2차)', () => {
  const cls = BELL_PANEL_CLASS.split(/\s+/);

  it('좁은 화면: 화면 기준으로 양옆 0.5rem 안(fixed left-2 right-2), 너비를 따로 주지 않는다', () => {
    expect(cls).toEqual(expect.arrayContaining(['fixed', 'left-2', 'right-2']));
    expect(cls.some((c) => /^w-/.test(c))).toBe(false);
  });

  it('넓은 화면(sm 이상): 전처럼 벨 오른쪽 끝에 붙인 360px 창', () => {
    expect(cls).toEqual(expect.arrayContaining(['sm:absolute', 'sm:left-auto', 'sm:right-0', 'sm:w-[360px]']));
  });

  it('창이 이 자리를 쓴다 — 옛 자리(벨 오른쪽 끝에 92vw)로 돌아가지 않았다', () => {
    const bell = SRC('components/NotificationBell.tsx');
    expect(bell).toMatch(/className=\{BELL_PANEL_CLASS\}/);
    expect(bell).not.toMatch(/w-\[min\(92vw/);
  });

  it('본문은 어절 단위로 줄을 넘긴다(break-keep)', () => {
    expect(SRC('components/NotificationBell.tsx')).toMatch(/<pre className="[^"]*\bwhitespace-pre-wrap\b[^"]*\bbreak-keep\b/);
  });
});

describe('법령 화면 — 주소의 변경이 바뀌면 펼친 줄도 옮긴다 (화면 확인 2차)', () => {
  it('initialOpenId 가 바뀔 때마다 펼친 줄을 그 변경으로 맞추는 효과가 있다(처음 값만 읽는 useState 로 끝나지 않는다)', () => {
    const src = SRC('components/LawChangeList.tsx');
    expect(src).toMatch(/useEffect\(\(\) => \{\s*if \(initialOpenId\) setOpenId\(initialOpenId\);\s*\}, \[initialOpenId\]\);/);
  });
});
