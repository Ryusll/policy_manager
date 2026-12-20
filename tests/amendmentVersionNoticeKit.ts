import { vi } from 'vitest';
import { AmendmentsService } from '../apps/api/src/amendments/amendments.service';
import { fakeDb, type FakeData, type FakeEvent } from './lawChangeHeadsupFake';

/**
 * 동기화 끝의 후보 알림(T-159) 단위 시험이 함께 쓰는 자리 — tests/amendmentVersionNotice.test.ts(판 묶음·받는 사람)와
 * tests/amendmentNoticeGaps.test.ts(판을 도는 중 실패했을 때)가 쓴다.
 *
 * 확인 알림(T-240)의 가짜 DB 를 그대로 쓰고 이 알림이 읽는 것만 덧붙인다 — 조문의 규정(id·알림 설정), 변경의 법령·판 표기.
 * 후보 생성(generateForEvent)은 가짜다: 그 회사의 확정 연결이 걸린 조문마다 후보 하나를 만든 것으로 돌려주고, 실제처럼
 * 이미 만든 조문은 다시 만들지 않는다(onlyNew) — 그래야 '다음 실행은 새로 만든 것이 없어 알림을 되살리지 못한다'가 시험에 드러난다.
 */
export const ev = (id: string, nodeKey: string, lawVersionId: string | null, at = '2026-12-19T01:00:00.000Z'): FakeEvent => ({
  id,
  lawId: 'L',
  lawArticleId: `la${nodeKey.split('/')[0]}`,
  nodeKey,
  lawVersionId,
  detectedAt: new Date(at),
  amendmentsProcessedAt: null,
});
export const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

/**
 * 회사 C — 취업규칙(제1·2조, 알림 설정 없음)과 복무규정(제3조, 편집자를 개인으로 지정)이 법령 제1·2·3조에 확정 연결돼 있다.
 * 회사 D — 취업규칙 제1조가 법령 제1조에 확정 연결. 판 V1(제1·2조)이 먼저, V2(제1·2·3조)가 나중에 감지됐다
 */
export function seed(events: FakeEvent[]): FakeData {
  const link = (tenantId: string, articleId: string, lawArticleId: string) => ({ id: `${tenantId}-${articleId}`, tenantId, lawArticleId, articleId, confirmState: 'confirmed' as const });
  return {
    versions: [
      { id: 'V1', lawId: 'L', lawName: '근로기준법', lawType: '법률', promulgationNo: '21600', promulgatedDate: day('2026-03-10'), effectiveDate: day('2026-09-11') },
      { id: 'V2', lawId: 'L', lawName: '근로기준법', lawType: '법률', promulgationNo: '21700', promulgatedDate: day('2026-05-26'), effectiveDate: day('2026-11-27') },
    ],
    lawArticles: ['1', '2', '3'].map((no) => ({ id: `la${no}`, lawId: 'L', nodeKey: `${no}//` })),
    events,
    links: [link('C', 'aC1', 'la1'), link('C', 'aC2', 'la2'), link('C', 'aC3', 'la3'), link('D', 'aD1', 'la1')],
    mentions: [],
    articles: [
      { id: 'aC1', owner: 'C', policy: '취업규칙', number: 1, title: '목적' },
      { id: 'aC2', owner: 'C', policy: '취업규칙', number: 2, title: '휴가' },
      { id: 'aC3', owner: 'C', policy: '복무규정', number: 3, title: '휴일' },
      { id: 'aD1', owner: 'D', policy: '취업규칙', number: 1, title: '목적' },
    ],
    users: [
      { id: 'C-admin', tenantId: 'C', role: 'admin' },
      { id: 'C-editor', tenantId: 'C', role: 'editor' },
      { id: 'C-viewer', tenantId: 'C', role: 'viewer' },
      { id: 'D-admin', tenantId: 'D', role: 'admin' },
    ],
  };
}
export const V1 = () => [ev('e11', '1//', 'V1', '2026-12-18T01:00:00.000Z'), ev('e12', '2//', 'V1', '2026-12-18T01:00:00.000Z')];
export const V2 = () => [ev('e23', '3//', 'V2'), ev('e21', '1//', 'V2'), ev('e22', '2//', 'V2')];
const SETTINGS: Record<string, unknown> = { 'C/복무규정': { revisionNotify: { enabled: true, userIds: ['C-editor', 'C-viewer'], groupIds: [] } } };

/** lawChanges — 실제 generateForEvent 를 돌리는 시험만 준다(가짜 생성은 쓰지 않는다) */
export function service(data: FakeData, lawChanges: unknown = null) {
  const fake = fakeDb(data);
  const db = fake.prisma as any;
  const articles = db.article.findMany;
  db.article.findMany = async (a: any) =>
    (await articles(a)).map((row: any) => {
      const key = `${row.chapter.policy.tenantId}/${row.chapter.policy.title}`;
      return { ...row, chapter: { policy: { ...row.chapter.policy, id: key, metadata: SETTINGS[key] ?? null } } };
    });
  const events = db.lawChangeEvent.findMany;
  db.lawChangeEvent.findMany = async (a: any) =>
    (await events(a)).map((e: FakeEvent) => {
      const v = data.versions.find((x) => x.id === e.lawVersionId);
      return { ...e, lawEffectiveDate: day('2026-11-27'), law: { lawName: '근로기준법' }, lawArticle: null, lawVersion: v ?? null };
    });
  // 후보 알림을 쓰는 순간 이미 처리 표시가 찍혀 있던 변경 — 알림이 표시보다 먼저여야 하므로 늘 비어야 한다
  const markedAtWrite: string[] = [];
  const write = db.userNotification.createMany;
  db.userNotification.createMany = (a: any) => {
    if (a.data.some((n: any) => !n.title.includes('확인 필요'))) markedAtWrite.push(...data.events.filter((e) => e.amendmentsProcessedAt).map((e) => e.id));
    return write(a);
  };
  const svc = new AmendmentsService(fake.prisma, lawChanges as never, null as never);
  const generate = vi.spyOn(svc, 'generateForEvent');
  const failing = new Set<string>();
  // 이미 만든 (회사, 변경, 조문) — 실제 생성은 이 변경으로 후보가 있는 조문을 건너뛴다(onlyNew)
  const have = new Set<string>();
  generate.mockImplementation((tenantId, eventId) => {
    if (failing.delete(`${tenantId}|${eventId}`)) return Promise.reject(new Error('생성 실패(시험)'));
    const e = data.events.find((x) => x.id === eventId)!;
    const created = data.links
      .filter((l) => l.tenantId === tenantId && l.lawArticleId === e.lawArticleId && l.confirmState === 'confirmed')
      .filter((l) => !have.has(`${tenantId}|${eventId}|${l.articleId}`))
      .map((l) => (have.add(`${tenantId}|${eventId}|${l.articleId}`), { id: `c-${eventId}-${l.articleId}`, articleId: l.articleId, reviewFlags: [] }));
    return Promise.resolve({ created } as never);
  });
  const log = (svc as any).log;
  const warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  const error = vi.spyOn(log, 'error').mockImplementation(() => undefined);
  const notes = (userId: string) => fake.notifications.filter((n) => n.userId === userId);
  const titles = (userId: string) => notes(userId).map((n) => n.title);
  const processed = () => data.events.filter((e) => e.amendmentsProcessedAt).map((e) => e.id).sort();
  return { ...fake, svc, generate, failing, markedAtWrite, warn, error, notes, titles, processed };
}
