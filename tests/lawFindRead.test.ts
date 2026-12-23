import { describe, expect, it } from 'vitest';
import type { PrismaService } from '../apps/api/src/common/prisma/prisma.service';
import { compileLawDictionary } from '../apps/api/src/law-links/law-citation-dict';
import { aliasesBefore, lawDictionaryOf, stillExplicit, type SuggestedCitation } from '../apps/api/src/law-links/law-find-read';
import { fakeReadDb, READ_LAWS, type ReadWorld } from './lawReadKit';

/**
 * 인용 찾기가 글을 읽는 길(T-166 재검토 반영) — 한꺼번에 확정이 '찾을 때 명시 인용이던 추천이 지금 글에서도 명시 인용인가'를 다시 잰다.
 *
 * 막고 싶은 사고: 근거 문구의 글자가 글에 들어 있다는 것만 보고 확정한다. '근로기준법 제60조'는 '근로기준법 제60조의2에 따른다'에도
 * 들어 있다 — 본문이 제60조의2 를 인용하게 바뀐 뒤에도 제60조 연결이 확정되면, 제60조가 개정될 때 그 조를 인용하지 않는 조문에 개정
 * 후보가 생긴다. 실제 DB 를 거치는 확인은 통합 시험(law-link-bulk)이 한다.
 */

type Db = Parameters<typeof stillExplicit>[0];
const E60 = '근로기준법 제60조';
const link = (id: string, articleId: string, lawArticleId: string, evidenceText: string | null = E60): SuggestedCitation => ({ id, articleId, lawArticleId, evidenceText });
const L60 = link('l1', 'a1', 'labor:60//');

async function keptOf(world: ReadWorld, links: SuggestedCitation[] = [L60]) {
  const db = fakeReadDb(world);
  const kept = await stillExplicit(db as unknown as Db, 't1', links);
  return { db, kept: [...kept].sort() };
}
const body = (current: string): ReadWorld => ({ texts: { a1: { current } } });

describe('지금 글에서도 명시 인용인 추천 (T-166 재검토 반영)', () => {
  it('본문이 그대로면 남는다. 공백과 줄바꿈만 달라져도 남는다', async () => {
    expect((await keptOf(body('연차휴가는 근로기준법 제60조에 따라 준다.'))).kept).toEqual(['l1']);
    expect((await keptOf(body('연차휴가는  근로기준법   제60조에\n따라 준다.'))).kept).toEqual(['l1']);
  });

  it('조 번호 뒤에 가지 번호가 붙으면 다른 조다 — 제60조 → 제60조의2, 제60조의2 → 제60조의21', async () => {
    // 옛 근거 문구의 글자는 두 글 모두에 그대로 들어 있다
    expect((await keptOf(body('연차휴가는 근로기준법 제60조의2에 따라 준다.'))).kept).toEqual([]);
    const branch = link('l2', 'a1', 'labor:60의2//', '근로기준법 제60조의2');
    expect((await keptOf(body('연차휴가는 근로기준법 제60조의2에 따라 준다.'), [branch])).kept).toEqual(['l2']);
    expect((await keptOf(body('연차휴가는 근로기준법 제60조의21에 따라 준다.'), [branch])).kept).toEqual([]);
  });

  it('항까지 인용한 추천은 그 뒤에 호가 붙으면 다른 조항이다. 번호의 앞머리만 같은 조도 다른 조다', async () => {
    const clause = link('l3', 'a1', 'labor:60/1/', '근로기준법 제60조제1항');
    expect((await keptOf(body('근로기준법 제60조제1항에 따른다.'), [clause])).kept).toEqual(['l3']);
    expect((await keptOf(body('근로기준법 제60조제1항제2호에 따른다.'), [clause])).kept).toEqual([]);
    expect((await keptOf(body('근로기준법 제601조에 따른다.'))).kept).toEqual([]);
  });

  it('이름과 조 번호 사이에서 줄이 바뀐 글은 인용이 아니다 — 찾기는 줄을 넘겨 잇지 않는다', async () => {
    expect((await keptOf(body('연차휴가는 근로기준법\n제60조에 따라 준다.'))).kept).toEqual([]);
  });

  it('부정문이 된 글, 이름이 다른 낱말의 일부가 된 글은 명시 인용이 아니다', async () => {
    expect((await keptOf(body('근로기준법 제60조는 적용하지 아니한다.'))).kept).toEqual([]);
    const commerce = link('l4', 'a1', 'commerce:5//', '상법 제5조');
    expect((await keptOf(body('상법 제5조에 따른다.'), [commerce])).kept).toEqual(['l4']);
    expect((await keptOf(body('통상법 제5조에 따른다.'), [commerce])).kept).toEqual([]);
  });

  it('같은 조 번호라도 법령이 다르면 아니다', async () => {
    expect((await keptOf(body('근로기준법 제60조에 따른다.'), [link('l5', 'a1', 'civil:60//')])).kept).toEqual([]);
  });

  it('법령조항은 추천이 가리키는 것만 읽는다 — 법령에서 사라진 조항이라고 빼지 않는다(재는 것은 회사의 글이다)', async () => {
    const links = [L60, link('l2', 'a1', 'commerce:5//', '상법 제5조'), link('gone', 'a1', 'civil:3//', '민법 제3조에 준하여')];
    const { db, kept } = await keptOf(body('근로기준법 제60조에 따르고 상법 제5조를 준용한다.'), links);
    expect(kept).toEqual(['l1', 'l2']);
    // 근거 문구가 사라진 추천의 법령조항은 묻지 않는다. deletedAt 조건도 걸지 않는다
    expect(db.lawArticle.findMany.mock.calls.map((c) => c[0].where)).toEqual([{ id: { in: ['labor:60//', 'commerce:5//'] } }]);
  });

  it('근거 문구가 글에서 사라졌으면 남기지 않는다 — 찾기가 같은 조항을 명시 인용으로 읽어도. 그때는 사전도 법령조항도 읽지 않는다', async () => {
    // 확정된 연결이 들고 가는 문구('…에 따라')가 지금 글에 없다
    const { db, kept } = await keptOf(body('근로기준법 제60조를 따른다.'), [link('l1', 'a1', 'labor:60//', '근로기준법 제60조에 따라')]);
    expect(kept).toEqual([]);
    expect(db.law.findMany).not.toHaveBeenCalled();
    expect(db.lawArticle.findMany).not.toHaveBeenCalled();
    expect((await keptOf(body('법령을 인용하지 않는 문장이다.'))).kept).toEqual([]);
    expect((await keptOf(body('근로기준법 제60조에 따른다.'), [link('l1', 'a1', 'labor:60//', null)])).kept).toEqual([]);
  });

  it('읽는 글은 찾기와 같다 — 시행 중인 판(없으면 가장 최근 판)의 본문과 관련 법령 메모. 판도 메모도 없으면 남기지 않는다', async () => {
    const links = [link('draft', 'a1', 'labor:60//'), link('note', 'a2', 'labor:60//'), link('none', 'a3', 'labor:60//'), link('old-draft', 'a4', 'labor:60//')];
    const { kept } = await keptOf(
      {
        texts: {
          a1: { latest: '초안 — 근로기준법 제60조에 따라 준다.' },
          a2: { current: '본문에는 없다.', note: E60 },
          a3: {},
          // 시행 중인 판에서는 빠졌고 더 최근의 초안에만 있다 — 찾기는 시행 중인 판을 읽는다
          a4: { current: '시행 중인 본문에는 없다.', latest: '초안 — 근로기준법 제60조에 따라 준다.' },
        },
      },
      links,
    );
    expect(kept).toEqual(['draft', 'note']);
  });

  it('한 조문에 추천이 여럿이면 하나씩 가른다', async () => {
    const links = [L60, link('l2', 'a1', 'commerce:5//', '상법 제5조'), link('l3', 'a1', 'civil:3//', '민법 제3조')];
    const { kept } = await keptOf(body('근로기준법 제60조에 따르고 상법 제5조의2를 준용한다. 민법 제3조도 따른다.'), links);
    expect(kept).toEqual(['l1', 'l3']);
  });

  it('잴 추천이 없으면 아무것도 읽지 않는다', async () => {
    const { db, kept } = await keptOf(body('근로기준법 제60조에 따른다.'), []);
    expect(kept).toEqual([]);
    for (const read of [db.$queryRaw, db.article.findMany, db.articleVersion.findMany, db.law.findMany, db.lawArticle.findMany]) expect(read).not.toHaveBeenCalled();
  });

  it('조문과 규정은 이 회사의 것만 읽는다', async () => {
    const { db } = await keptOf(body('근로기준법 제60조에 따른다.'));
    expect(db.article.findMany.mock.calls.map((c) => c[0].where)).toEqual([
      { id: { in: ['a1'] }, chapter: { policy: { tenantId: 't1' } } },
      { chapter: { policyId: 'p1', policy: { tenantId: 't1' } } },
    ]);
  });
});

describe('다시 잴 때도 같은 규정의 앞 조문이 정한 줄임말을 잇는다 — 찾기와 같은 글 읽기 (T-166 재검토 반영)', () => {
  const DEFINE = '이 규정에서 상법(이하 "법"이라 한다)이 정한 기준을 따른다.';
  // 줄임말을 알면 '법 제5조'가 따로 선 인용이라 앞 인용의 서술어가 '에 따르되'에서 끝난다. 모르면 문장 끝의 부정까지 읽는다
  const SPLIT = '근로기준법 제60조에 따르되, 법 제5조는 적용하지 아니한다.';
  // 줄임말을 알면 세 인용이 이음말로만 이어져 문장 끝의 부정을 함께 받는다. 모르면 '와 법 제5조 및'이 서술어 자리에 남는다
  const CHAIN = '근로기준법 제60조와 법 제5조 및 민법 제3조는 적용하지 아니한다.';

  it('앞 조문의 줄임말로 뒤 인용이 따로 서면, 이름으로 적은 앞 인용은 부정문이 아니다 — 남는다', async () => {
    expect((await keptOf({ texts: { a0: { current: DEFINE }, a1: { current: SPLIT } } })).kept).toEqual(['l1']);
    // 앞 조문에 정의가 없으면 문장 끝의 부정이 이 인용에 걸린다
    expect((await keptOf({ texts: { a0: { current: '정의가 없는 조문' }, a1: { current: SPLIT } } })).kept).toEqual([]);
  });

  it('앞 조문의 줄임말로 인용이 이음말로만 이어지면 문장 끝의 부정을 함께 받는다 — 남기지 않는다', async () => {
    expect((await keptOf({ texts: { a0: { current: DEFINE }, a1: { current: CHAIN } } })).kept).toEqual([]);
    expect((await keptOf({ texts: { a0: { current: '정의가 없는 조문' }, a1: { current: CHAIN } } })).kept).toEqual(['l1']);
  });

  it('다른 규정의 줄임말은 잇지 않는다. 뒤 조문의 정의도 잇지 않는다(그 조문은 읽지도 않는다)', async () => {
    const other = await keptOf({ texts: { a0: { current: DEFINE }, a1: { current: CHAIN } }, policies: { p0: ['a0'], p1: ['a1'] } });
    expect(other.kept).toEqual(['l1']);
    const later = await keptOf({ texts: { a1: { current: CHAIN }, a2: { current: DEFINE } } });
    expect(later.kept).toEqual(['l1']);
    expect(later.db.$queryRaw.mock.calls.flatMap((c) => c[0].values)).not.toContain('a2');
  });

  it('규정이 여럿이면 규정마다 그 규정의 줄임말로 읽는다', async () => {
    const { kept } = await keptOf(
      { texts: { a0: { current: DEFINE }, a1: { current: CHAIN }, b0: { current: '정의가 없는 조문' }, b1: { current: CHAIN } }, policies: { p1: ['a0', 'a1'], p2: ['b0', 'b1'] } },
      [L60, link('l2', 'b1', 'labor:60//')],
    );
    expect(kept).toEqual(['l2']);
  });
});

describe('같은 규정의 앞 조문이 정한 줄임말 — 멈출 조문마다 (T-166)', () => {
  const dict = compileLawDictionary(READ_LAWS);
  const lawsOf = (known: ReadonlyMap<string, unknown> | undefined) =>
    Object.fromEntries([...(known ?? [])].map(([alias, target]) => [alias, (target as { hits: { law: { id: string }; carried?: boolean }[] }).hits.map((h) => `${h.law.id}${h.carried ? '(이어받음)' : ''}`).join('+')]));
  const world: ReadWorld = {
    texts: {
      a1: { current: '목적을 적은 조문' },
      a2: { current: '이 규정에서 근로기준법(이하 "법"이라 한다)을 따른다.' },
      a3: { current: '법 제60조에 따른다. 민법(이하 "민"이라 한다)도 따른다.' },
      a4: { current: '이 장에서는 상법(이하 "법"이라 한다)을 따른다.' },
      a5: { current: '법 제5조에 따른다.' },
    },
  };
  const order = Object.keys(world.texts);

  it('멈출 조문마다 그 조문을 읽기 바로 전까지 정해진 것을 준다 — 그 조문이 정한 것은 그다음 조문부터다', async () => {
    const db = fakeReadDb(world);
    const known = await aliasesBefore(db as unknown as Db, order, new Set(['a1', 'a3', 'a5']), dict);
    expect([...known.keys()]).toEqual(['a1', 'a3', 'a5']);
    expect(lawsOf(known.get('a1'))).toEqual({});
    expect(lawsOf(known.get('a3'))).toEqual({ 법: 'labor(이어받음)' });
    // 제4조가 '법'을 다시 정했다 — 그 뒤로는 새 뜻이다
    expect(lawsOf(known.get('a5'))).toEqual({ 법: 'commerce(이어받음)', 민: 'civil(이어받음)' });
  });

  it('마지막으로 멈출 조문의 앞까지만 읽는다. 순서에 없는 조문은 결과에 없다', async () => {
    const db = fakeReadDb(world);
    const known = await aliasesBefore(db as unknown as Db, order, new Set(['a3', 'zz']), dict);
    expect([...known.keys()]).toEqual(['a3']);
    expect(db.$queryRaw.mock.calls.flatMap((c) => c[0].values).filter((v) => typeof v === 'string')).toEqual(['a1', 'a2']);
    const none = fakeReadDb(world);
    expect((await aliasesBefore(none as unknown as Db, order, new Set(['zz']), dict)).size).toBe(0);
    expect((await aliasesBefore(none as unknown as Db, order, new Set(['a1']), dict)).get('a1')?.size).toBe(0);
    expect(none.$queryRaw).not.toHaveBeenCalled();
  });

  it('조문을 100개씩 나눠 읽는다 — 큰 규정의 본문을 한꺼번에 들고 있지 않는다', async () => {
    const ids = Array.from({ length: 251 }, (_, i) => `b${i}`);
    const db = fakeReadDb({ texts: Object.fromEntries(ids.map((id, i) => [id, { current: i === 120 ? '근로기준법(이하 "법"이라 한다)' : '조문' }])) });
    const known = await aliasesBefore(db as unknown as Db, ids, new Set(['b250']), dict);
    expect(lawsOf(known.get('b250'))).toEqual({ 법: 'labor(이어받음)' });
    expect(db.articleVersion.findMany.mock.calls.map((c) => c[0].where.id.in.length)).toEqual([100, 100, 50]);
  });
});

describe('등록 법령 사전', () => {
  it('법령을 id 순으로 읽어 제명과 약칭으로 만든다', async () => {
    const db = fakeReadDb({ texts: {}, laws: [{ id: 'equal', lawName: '남녀고용평등과 일ㆍ가정 양립 지원에 관한 법률', shortTitle: '남녀고용평등법' }] });
    const dict = await lawDictionaryOf(db as unknown as Pick<PrismaService, 'law'>);
    expect(db.law.findMany).toHaveBeenCalledWith({ select: { id: true, lawName: true, shortTitle: true }, orderBy: { id: 'asc' } });
    expect(dict.names.map((n) => n.key)).toEqual(['남녀고용평등과일가정양립지원에관한법률', '남녀고용평등법']);
  });
});
