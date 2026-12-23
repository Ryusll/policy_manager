import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import type { ResolvedCitation, SuggestDetail } from '../apps/api/src/law-links/law-citation-resolve';
import { detailFills, fillSuggestDetails, type ScanLink } from '../apps/api/src/law-links/suggest-detail-fill';

/**
 * 옛 추천의 근거 채우기 규칙(T-249) — 반영 전 추천(출처 pattern, 근거 빔)만, 이번 훑기가 같은 (조문, 법령조항) 인용을 찾았고 근거 문구가
 * 같은 인용을 가리킬 때만 채운다. 사람이 정한 것(확정·반려·직접 만든 연결)과 근거가 이미 있는 연결은 건드리지 않는다.
 */

const EXPLICIT: SuggestDetail = { rule: 'article', via: 'name', explicit: true };
const cite = (lawArticleId: string, evidenceText = '근로기준법 제60조', detail: SuggestDetail = EXPLICIT): ResolvedCitation => ({
  lawId: 'labor',
  lawArticleId,
  relationType: 'citation',
  confidence: 0.9,
  evidenceText,
  detail,
});
const link = (o: Partial<ScanLink> = {}): ScanLink => ({
  id: 'l1',
  articleId: 'a1',
  lawArticleId: 'la60',
  confirmState: 'suggested',
  suggestSource: 'pattern',
  suggestDetail: null,
  evidenceText: '근로기준법 제60조',
  ...o,
});

describe('근거를 채울 옛 추천 고르기 (T-249)', () => {
  it('반영 전 추천이 같은 인용으로 다시 찾히면 찾기가 만든 세부 그대로 채운다', () => {
    expect(detailFills([link()], [cite('la60')])).toEqual([{ id: 'l1', articleId: 'a1', evidenceText: '근로기준법 제60조', detail: EXPLICIT }]);
  });

  it('같은 조항을 여러 곳(본문·관련 법령 메모)에서 인용했으면 저장된 근거 문구와 맞는 인용을 고른다 — 차례와 상관없다', () => {
    // 옛 찾기는 메모의 맨 꼴을 저장했고, 지금 찾기는 본문의 낫표 꼴을 먼저 읽는다
    const NEGATED: SuggestDetail = { rule: 'article', via: 'name', explicit: false, negated: true };
    const body = cite('la60', '「근로기준법」 제60조', NEGATED);
    const memo = cite('la60', '근로기준법 제60조');
    for (const found of [
      [body, memo],
      [memo, body],
    ]) {
      expect(detailFills([link()], found).map((f) => f.detail)).toEqual([EXPLICIT]);
    }
    // 맞는 인용이 여럿이면 한꺼번에 확정할 수 있는 것(찾기가 새 추천을 고르는 규칙과 같다)
    expect(detailFills([link()], [cite('la60', '근로기준법 제60조', NEGATED), memo, body]).map((f) => f.detail)).toEqual([EXPLICIT]);
    // 맞는 인용이 없으면 채우지 않는다
    expect(detailFills([link()], [body])).toEqual([]);
  });

  it('세부에 부정문·이어 받은 줄임말 표시가 있으면 그대로 싣는다 — 명시 인용이 아니면 explicit 은 false 다', () => {
    const carried: SuggestDetail = { rule: 'article', via: 'alias', explicit: false, carried: true };
    const negated: SuggestDetail = { rule: 'article', via: 'name', explicit: false, negated: true };
    expect(detailFills([link({ evidenceText: '법 제60조' })], [cite('la60', '법 제60조', carried)]).map((f) => f.detail)).toEqual([carried]);
    expect(detailFills([link()], [cite('la60', '근로기준법 제60조', negated)]).map((f) => f.detail)).toEqual([negated]);
  });

  it('근거 문구는 공백을 지우고 한쪽이 다른 쪽을 담으면 같은 인용이다 — 옛 찾기의 「」 조각, 띄어 쓴 꼴, 더 긴 문장', () => {
    expect(detailFills([link({ evidenceText: '「근로기준법」 제60조' })], [cite('la60', '「근로기준법」제60조')])).toHaveLength(1);
    expect(detailFills([link({ evidenceText: '「근로기준법」 제60조에 따른 휴가' })], [cite('la60', '「근로기준법」 제60조')])).toHaveLength(1);
    // 이번에 찾은 문구가 더 길다 — 옛 조각은 조 번호에서 끊었고 지금 찾기는 항까지 읽는다
    expect(detailFills([link()], [cite('la60', '근로기준법 제60조제1항')])).toHaveLength(1);
    // 이번에 찾은 문구가 저장된 문구 안에 있다 — 명시 인용이 아니면 explicit 은 false 로 채운다(한꺼번에 확정하지 않는다)
    const alias: SuggestDetail = { rule: 'article', via: 'alias', explicit: false };
    expect(detailFills([link()], [cite('la60', '법 제60조', alias)]).map((f) => f.detail)).toEqual([alias]);
    // 괄호가 한쪽에만 있으면 서로 담지 않는다 — 글이 바뀐 것이라 채우지 않는다(다음 훑기에서 다시 본다)
    expect(detailFills([link({ evidenceText: '근로기준법 제60조' })], [cite('la60', '「근로기준법」 제60조')])).toEqual([]);
  });

  const SKIP: [string, ScanLink, ResolvedCitation[]][] = [
    ['확정한 연결', link({ confirmState: 'confirmed' }), [cite('la60')]],
    ['반려한 연결', link({ confirmState: 'rejected' }), [cite('la60')]],
    ['사람이 만든 연결(person)', link({ suggestSource: 'person' }), [cite('la60')]],
    ['출처가 빈 연결(반영 사이 옛 코드가 만든 것)', link({ suggestSource: null }), [cite('la60')]],
    ['근거가 이미 있는 연결 — explicit false', link({ suggestDetail: { rule: 'list', via: 'name', explicit: false } }), [cite('la60')]],
    ['근거가 이미 있는 연결 — explicit true', link({ suggestDetail: { rule: 'article', via: 'name', explicit: true } }), [cite('la60')]],
    ['근거가 빈 객체인 연결', link({ suggestDetail: {} }), [cite('la60')]],
    ['이번 훑기가 그 조항을 찾지 못함(다른 조항만 찾음)', link(), [cite('la61', '근로기준법 제61조')]],
    ['근거 문구를 사람이 고쳐 썼다', link({ evidenceText: '담당자가 고쳐 쓴 근거 문구' }), [cite('la60')]],
    ['근거 문구가 없다', link({ evidenceText: null }), [cite('la60')]],
    ['근거 문구가 짧아 잴 수 없다', link({ evidenceText: '제60' }), [cite('la60')]],
  ];
  it.each(SKIP)('채우지 않는다 — %s', (_name, row, citations) => {
    expect(detailFills([row], citations)).toEqual([]);
  });

  it('여럿이면 연결 id 순으로 돌려준다(잡는 순서와 같다). 세부는 인용의 것을 베낀다', () => {
    const c60 = cite('la60');
    const fills = detailFills(
      [link({ id: 'l3', lawArticleId: 'la62', evidenceText: '근로기준법 제62조' }), link({ id: 'l1' }), link({ id: 'l2', lawArticleId: 'la61', evidenceText: '근로기준법 제61조' })],
      [c60, cite('la61', '근로기준법 제61조'), cite('la62', '근로기준법 제62조')],
    );
    expect(fills.map((f) => f.id)).toEqual(['l1', 'l2', 'l3']);
    expect(fills[0].detail).toEqual(c60.detail);
    expect(fills[0].detail).not.toBe(c60.detail);
  });
});

describe('근거 채우기 쓰기 — 연결을 id 순으로 잡고, 고를 때의 조건을 다시 걸어 고친다 (T-249)', () => {
  function fakeTx(counts: Record<string, number>) {
    const steps: string[] = [];
    const tx = {
      $queryRaw: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?');
        if (text.includes('FROM law_links')) {
          const ids = (values[0] as Prisma.Sql).values as string[];
          steps.push(`잡기 ${ids.join(',')} ${text.includes('FOR NO KEY UPDATE') ? 'NO KEY' : '?'}`);
          return Promise.resolve(ids.map((id) => ({ id, confirmState: 'suggested' })));
        }
        return Promise.resolve([{ prev: '0' }]);
      }),
      $executeRaw: vi.fn(() => Promise.resolve(1)),
      lawLink: {
        updateMany: vi.fn((args: { where: { id: string }; data: unknown }) => {
          steps.push(`고침 ${args.where.id}`);
          return Promise.resolve({ count: counts[args.where.id] ?? 0 });
        }),
      },
    };
    return { tx, steps };
  }

  it('채울 것이 없으면 아무것도 하지 않는다', async () => {
    const { tx } = fakeTx({});
    expect(await fillSuggestDetails(tx as unknown as Prisma.TransactionClient, 't1', 'a1', [])).toBe(0);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.lawLink.updateMany).not.toHaveBeenCalled();
  });

  it('잡은 뒤 행마다 조건을 걸어 고치고, 실제로 고친 수만 센다 — 그 사이 사람이 확정했거나 다른 찾기가 먼저 채운 행은 0', async () => {
    const { tx, steps } = fakeTx({ a: 1, b: 0 });
    const fills = [
      { id: 'b', articleId: 'a1', evidenceText: '근로기준법 제61조', detail: EXPLICIT },
      { id: 'a', articleId: 'a1', evidenceText: '근로기준법 제60조', detail: EXPLICIT },
    ];
    expect(await fillSuggestDetails(tx as unknown as Prisma.TransactionClient, 't1', 'a1', fills)).toBe(1);
    expect(steps).toEqual(['잡기 a,b NO KEY', '고침 b', '고침 a']);
    expect(tx.lawLink.updateMany.mock.calls[1][0]).toEqual({
      where: {
        id: 'a',
        articleId: 'a1',
        tenantId: 't1',
        confirmState: 'suggested',
        suggestSource: 'pattern',
        suggestDetail: { equals: Prisma.AnyNull },
        evidenceText: '근로기준법 제60조',
      },
      data: { suggestDetail: EXPLICIT },
    });
  });

  it('잡은 조문의 연결만 — 다른 조문의 연결은 잡지도 고치지도 않는다(그 조문은 잡지 않았다)', async () => {
    const { tx, steps } = fakeTx({ a: 1, x: 1 });
    const fills = [
      { id: 'x', articleId: 'a2', evidenceText: '근로기준법 제60조', detail: EXPLICIT },
      { id: 'a', articleId: 'a1', evidenceText: '근로기준법 제60조', detail: EXPLICIT },
    ];
    expect(await fillSuggestDetails(tx as unknown as Prisma.TransactionClient, 't1', 'a1', fills)).toBe(1);
    expect(steps).toEqual(['잡기 a NO KEY', '고침 a']);
    const other = fakeTx({ x: 1 });
    expect(await fillSuggestDetails(other.tx as unknown as Prisma.TransactionClient, 't1', 'a1', [fills[0]])).toBe(0);
    expect(other.steps).toEqual([]);
  });
});
