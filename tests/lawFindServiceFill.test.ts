import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCK_WAIT_MS } from '../apps/api/src/common/row-locks';
import type { ArticleScanOf } from '../apps/api/src/law-links/law-find.types';
import { type FakeLink, setup } from './lawFindFake';

/**
 * 인용 찾기 서비스의 옛 추천 근거 채우기와, 배포 뒤 일괄 찾기(T-249)가 세는 값 — DB 는 가짜(lawFindFake), 찾기 규칙은 진짜다.
 * 채울 행을 고르는 규칙 자체는 suggestDetailFill 이, 실제 DB 를 거치는 확인은 통합 시험(law-find-backfill)이 본다.
 */

afterEach(() => vi.restoreAllMocks());

const TEXT = '연차휴가는 근로기준법 제60조에 따른다.';
/** 마이그레이션 20261219231000 이 남긴 반영 전 추천 — 출처 pattern, 근거 빔 */
const old = (o: Partial<FakeLink> = {}): FakeLink => ({
  id: 'old-60',
  articleId: 'a1',
  lawArticleId: 'labor:60//',
  lawArticle: { lawId: 'labor' },
  confirmState: 'suggested',
  suggestSource: 'pattern',
  suggestDetail: null,
  evidenceText: '근로기준법 제60조',
  ...o,
});
const EXPLICIT = { rule: 'article', via: 'name', explicit: true };

describe('근거가 빈 옛 추천 — 같은 인용을 다시 찾으면 근거만 채운다 (T-249)', () => {
  it('여럿을 훑는 길 — 새로 만들지 않고, 조문·판을 잡은 뒤 연결을 잡고 그 행의 근거를 채운다. 채운 수를 돌려준다', async () => {
    const { svc, tx, order } = setup({ a1: TEXT }, { links: [old()] });
    const [scan] = await svc.scanArticles('t1', ['a1']);
    expect(scan.created).toEqual([]);
    expect(scan.filled).toBe(1);
    expect(scan.mentionsWritten).toBe(0);
    expect(tx.lawLink.createManyAndReturn).not.toHaveBeenCalled();
    expect(order).toEqual(['연결 잡기 old-60', '채움 old-60']);
    // 조문 → 판 → 연결 순서(row-locks) — 조문·판을 잡는 문장이 연결 잡기보다 먼저다
    const texts = tx.$queryRaw.mock.calls.map((c) => c[0].join('?'));
    const at = (s: string) => texts.findIndex((t) => t.includes(s));
    expect(at('FROM articles')).toBeLessThan(at('FROM article_versions'));
    expect(at('FROM article_versions')).toBeLessThan(at('FROM law_links'));
    expect(tx.lawLink.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'old-60', articleId: 'a1', tenantId: 't1', confirmState: 'suggested', suggestSource: 'pattern', evidenceText: '근로기준법 제60조' },
      data: { suggestDetail: EXPLICIT },
    });
  });

  it('조문 하나 찾기(화면) — 같은 함수로 채우고, 응답에는 채운 수·쓴 언급 수를 싣지 않는다(계약 2절)', async () => {
    const { svc, tx } = setup({ a1: TEXT }, { links: [old()] });
    const res = await svc.scanArticle('t1', 'a1');
    expect(tx.lawLink.updateMany).toHaveBeenCalledTimes(1);
    expect(Object.keys(res).sort()).toEqual(['created', 'mentions', 'scanned', 'scannedVersion', 'unregistered']);
  });

  it('확정·반려·사람이 만든 연결이나 근거가 이미 있는 연결만 있으면 쓰기 트랜잭션을 열지 않는다', async () => {
    for (const link of [old({ confirmState: 'confirmed' }), old({ confirmState: 'rejected' }), old({ suggestSource: 'person' }), old({ suggestDetail: { explicit: false } })]) {
      const { svc, prisma } = setup({ a1: TEXT }, { links: [link] });
      const [scan] = await svc.scanArticles('t1', ['a1']);
      expect(scan).toMatchObject({ created: [], filled: 0, mentionsWritten: 0 });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    }
  });

  it('쓴 언급 수는 이번에 실제로 쓴 행만 — 언급이 전과 같으면 0', async () => {
    const MENTION = '그 밖의 사항은 근로기준법에 따른다.';
    const first = setup({ a1: MENTION });
    expect((await first.svc.scanArticles('t1', ['a1']))[0].mentionsWritten).toBe(1);
    const again = setup({ a1: MENTION });
    again.prisma.lawMention.findMany.mockResolvedValue([{ articleId: 'a1', lawId: 'labor', evidenceText: '근로기준법에 따른다' }]);
    const [scan] = await again.svc.scanArticles('t1', ['a1']);
    expect(scan.mentions).toHaveLength(1);
    expect(scan.mentionsWritten).toBe(0);
    expect(again.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('쓴 언급 수는 DB 가 실제로 넣은 행 수 — 겹쳐 돈 찾기가 먼저 넣어 건너뛴 행은 세지 않는다', async () => {
    const { svc } = setup({ a1: '그 밖의 사항은 근로기준법에 따른다.' }, { mentionCount: () => 0 });
    const [scan] = await svc.scanArticles('t1', ['a1']);
    expect(scan.mentions).toHaveLength(1);
    expect(scan.mentionsWritten).toBe(0);
  });
});

describe('본문과 관련 법령 메모가 같은 조항을 다른 꼴로 인용한 옛 추천 (T-249 검토 반영)', () => {
  // 옛 찾기(T-101)는 메모를 먼저 읽어 메모의 조각을 근거 문구로 저장했고, 지금 찾기는 본문의 인용을 먼저 고른다
  it('메모는 맨 꼴, 본문은 낫표 — 저장된 메모의 문구와 맞는 인용으로 채운다', async () => {
    const { svc, tx } = setup({ a1: '연차휴가는 「근로기준법」 제60조에 따른다.' }, { notes: { a1: '근로기준법 제60조' }, links: [old()] });
    const [scan] = await svc.scanArticles('t1', ['a1']);
    expect(scan.filled).toBe(1);
    expect(tx.lawLink.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 'old-60', evidenceText: '근로기준법 제60조' }, data: { suggestDetail: EXPLICIT } });
  });

  it('메모는 낫표, 본문은 맨 꼴이어도 채운다', async () => {
    const { svc } = setup({ a1: TEXT }, { notes: { a1: '「근로기준법」 제60조' }, links: [old({ evidenceText: '「근로기준법」 제60조' })] });
    expect((await svc.scanArticles('t1', ['a1']))[0].filled).toBe(1);
  });

  it('줄바꿈으로 나뉜 인용은 지금 찾기가 조 단위 인용으로 읽지 않는다 — 채우지 않고 근거가 빈 옛 추천으로 남는다', async () => {
    const { svc, tx } = setup({ a1: '연차휴가는 「근로기준법」\n제60조에 따른다.' }, { links: [old({ evidenceText: '「근로기준법」\n제60조' })] });
    const [scan] = await svc.scanArticles('t1', ['a1']);
    expect(scan).toMatchObject({ scanned: 0, filled: 0 });
    expect(tx.lawLink.updateMany).not.toHaveBeenCalled();
  });
});

describe('근거 쓰기는 잡은 조문의 연결만 (T-249 검토 반영)', () => {
  it('한 덩어리에 조문 둘 — 그 조항을 A 만 인용하고 옛 추천은 B 에만 있으면 B 의 행은 잡지도 고치지도 않는다', async () => {
    const { svc, prisma, tx, order } = setup({ a1: TEXT, a2: '휴게시간은 회사가 따로 정한다.' }, { links: [old({ id: 'old-b', articleId: 'a2' })] });
    const scans = await svc.scanArticles('t1', ['a1', 'a2']);
    expect(scans.map((s) => [s.articleId, s.created.length, s.filled])).toEqual([
      ['a1', 1, 0],
      ['a2', 0, 0],
    ]);
    expect(order).toEqual(['저장 a1']);
    expect(tx.lawLink.updateMany).not.toHaveBeenCalled();
    // A 의 쓰기에는 채울 것이 아예 넘어가지 않는다(부르는 쪽이 이 조문의 연결만 고른다) — 채울 것이 있으면 제한이 한도 네 번이 된다
    expect(prisma.$transaction.mock.calls.map((c) => c[1])).toEqual([{ timeout: LOCK_WAIT_MS * 3 }]);
  });
});

describe('일괄 찾기가 세는 값 — 조문을 저장할 때마다 알린다 (T-249 검토 반영)', () => {
  it('뒤 조문에서 멈춰도 앞 조문에서 저장한 것은 이미 알렸다 — 다시 훑거나 실패한 규정도 쓴 수가 빠지지 않는다', async () => {
    const { svc } = setup(
      { a1: TEXT, a2: '근로기준법 제60조를 따른다.' },
      {
        onWrite: (articleId) => {
          if (articleId === 'a2') throw new Error('잠금에 막힘');
        },
      },
    );
    const seen: [string, number][] = [];
    const onScanned = (s: ArticleScanOf) => seen.push([s.articleId, s.created.length]);
    await expect(svc.scanArticles('t1', ['a1', 'a2'], { carry: true, onScanned })).rejects.toThrow('잠금에 막힘');
    expect(seen).toEqual([['a1', 1]]);
  });
});

describe('근거를 채우는 쓰기는 잠그는 단계(연결)가 하나 더라 트랜잭션 제한을 그만큼 늘린다 (T-249 검토 반영)', () => {
  it('채울 것이 있으면 한도 네 번, 없으면 세 번', async () => {
    const filling = setup({ a1: TEXT }, { links: [old()] });
    await filling.svc.scanArticles('t1', ['a1']);
    expect(filling.prisma.$transaction.mock.calls[0][1]).toEqual({ timeout: LOCK_WAIT_MS * 4 });
    const plain = setup({ a1: TEXT });
    await plain.svc.scanArticles('t1', ['a1']);
    expect(plain.prisma.$transaction.mock.calls[0][1]).toEqual({ timeout: LOCK_WAIT_MS * 3 });
  });
});
