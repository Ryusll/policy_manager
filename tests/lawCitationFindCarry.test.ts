import { describe, expect, it } from 'vitest';
import { compileLawDictionary, type KnownAliases } from '../apps/api/src/law-links/law-citation-dict';
import { definesAlias, findLawCitations } from '../apps/api/src/law-links/law-citation-find';
import { refNodeKey } from '../apps/api/src/law-links/law-citation-refs';
import { resolveCitations } from '../apps/api/src/law-links/law-citation-resolve';
import { articleIndex, LAWS } from './lawCitationFindKit';

/**
 * 앞 조문에서 정한 줄임말을 뒤 조문에 잇기(T-166) — 사내 규정은 제2조에서 `근로기준법(이하 "법"이라 한다)` 로 정해 두고 뒤 조문에서
 * '법 60//'라고 쓴다. 조문 글만 읽으면 그 인용을 놓친다.
 */

const DICT = compileLawDictionary(LAWS);
const KEYS = { labor: ['5//', '23//', '60//'], 'labor-decree': ['5//'], commerce: ['5//', '363//'], civil: ['3//'] };

/** 조문들을 순서대로 읽는다 — 규정 단위 찾기가 하는 일. 조문마다 [본문, 메모] 또는 본문 */
function readInOrder(articles: (string | (string | null)[])[], known: KnownAliases = new Map()) {
  let carry = known;
  return articles.map((a) => {
    const found = findLawCitations(Array.isArray(a) ? a : [a], DICT, carry);
    carry = found.aliases;
    const { citations, scanned } = resolveCitations(found.groups, articleIndex(KEYS));
    return {
      found,
      citations,
      scanned,
      cites: found.groups.flatMap((g) =>
        g.refs.map((r) => `${g.target.kind === 'registered' ? g.target.hits.map((h) => h.law.id).join('+') : `?${g.target.name}`} ${refNodeKey(r.ref)}`),
      ),
      of: (id: string) => citations.find((c) => c.lawArticleId === id),
    };
  });
}

const DEFINE = '이 규정에서 근로기준법(이하 "법"이라 한다)이 정한 기준을 따른다.';

describe('앞 조문에서 정한 줄임말', () => {
  it('앞 조문의 정의가 뒤 조문의 인용으로 이어진다 — 한꺼번에 확정할 대상이 아니고 신뢰도가 조문 안 줄임말보다 낮다', () => {
    const [, later] = readInOrder([DEFINE, '연차휴가는 법 제60조에 따른다.']);
    expect(later.cites).toEqual(['labor 60//']);
    const c = later.of('labor:60//');
    expect(c?.detail).toEqual({ rule: 'article', via: 'alias', explicit: false, carried: true });
    expect(c?.confidence).toBe(0.7);
    expect(c?.evidenceText).toBe('법 제60조');
  });

  it('넘겨받은 줄임말이 없으면 뒤 조문만으로는 찾지 못한다(조문 글만 읽던 때와 같다)', () => {
    const [alone] = readInOrder(['연차휴가는 법 제60조에 따른다.']);
    expect(alone.cites).toEqual([]);
    expect(alone.scanned).toBe(0);
  });

  it('조문 안에서 정하고 쓴 줄임말은 넘어온 것이 아니다 — 표시가 없고 신뢰도가 그대로다', () => {
    const [own] = readInOrder(['근로기준법(이하 "법"이라 한다) 제5조를 따르고, 휴가는 법 제60조에 따른다.']);
    expect(own.of('labor:60//')?.detail).toEqual({ rule: 'article', via: 'alias', explicit: false });
    expect(own.of('labor:60//')?.confidence).toBe(0.8);
    expect(own.of('labor:5//')?.detail.explicit).toBe(true);
  });

  it('뒤 조문이 같은 줄임말을 다시 정하면 그 뒤로는 새 뜻이 이긴다 — 그 조문 안에서도, 그다음 조문에서도', () => {
    const [, redefine, after] = readInOrder([
      DEFINE,
      '해고는 법 제23조에 따른다. 다만 주주총회는 상법(이하 "법"이라 한다) 제363조와 법 제5조를 따른다.',
      '소집 절차는 법 제363조에 따른다.',
    ]);
    // 다시 정하기 전의 '법 23//'는 앞 조문의 뜻(근로기준법)이다
    expect(redefine.of('labor:23//')?.detail.carried).toBe(true);
    expect(redefine.of('commerce:5//')?.detail).toEqual({ rule: 'article', via: 'alias', explicit: false });
    expect(redefine.of('labor:5//')).toBeUndefined();
    expect(after.cites).toEqual(['commerce 363//']);
    expect(after.of('commerce:363//')?.detail.carried).toBe(true);
  });

  it('이름을 적은 인용은 넘겨받은 줄임말이 있어도 그대로 명시 인용이다', () => {
    const [, later] = readInOrder([DEFINE, '근로기준법 제60조와 법 제23조를 따른다.']);
    expect(later.of('labor:60//')?.detail).toEqual({ rule: 'article', via: 'name', explicit: true });
    expect(later.of('labor:60//')?.confidence).toBe(0.9);
    expect(later.of('labor:23//')?.detail.carried).toBe(true);
  });

  it('같은 법령조항을 이름으로도, 넘어온 줄임말로도 인용했으면 이름으로 적은 쪽이 남는다', () => {
    const [, later] = readInOrder([DEFINE, '법 제60조의 휴가는 근로기준법 제60조에 따라 준다.']);
    expect(later.citations).toHaveLength(1);
    expect(later.of('labor:60//')?.detail).toEqual({ rule: 'article', via: 'name', explicit: true });
  });

  it('넘어온 줄임말 뒤의 시행령·같은 법도 넘어온 것으로 적는다', () => {
    const [, later] = readInOrder([DEFINE, '법 시행령 제5조 및 같은 법 제23조에 따른다.']);
    expect(later.cites).toEqual(['labor-decree 5//', 'labor 23//']);
    expect(later.of('labor-decree:5//')?.detail).toEqual({ rule: 'article', via: 'alias', explicit: false, carried: true });
    expect(later.of('labor:23//')?.detail).toEqual({ rule: 'article', via: 'same', explicit: false, carried: true });
    expect(later.of('labor:23//')?.confidence).toBe(0.7);
  });

  it('열거·범위·부정문의 감점에 넘어온 감점이 더해진다', () => {
    const [, list, negated] = readInOrder([DEFINE, '법 제5조 및 제23조에 따른다.', '법 제60조는 적용하지 아니한다.']);
    expect(list.of('labor:5//')?.confidence).toBe(0.7);
    expect(list.of('labor:23//')?.confidence).toBe(0.6);
    expect(negated.of('labor:60//')?.detail).toEqual({ rule: 'article', via: 'alias', explicit: false, negated: true, carried: true });
    expect(negated.of('labor:60//')?.confidence).toBe(0.4);
  });

  it('다른 낱말의 끝 글자는 줄임말이 아니다 — "방법 제1조"', () => {
    const [, later] = readInOrder([DEFINE, '신청 방법 제5조를 따르고, 구체적인 방법은 제23조에서 정한다.']);
    expect(later.cites).toEqual([]);
  });

  it('메모에서 정한 줄임말은 그 조문에서만 쓰이고 뒤 조문으로 넘어가지 않는다', () => {
    const [memo, after] = readInOrder([['본문에는 인용이 없다.', '상법(이하 "법") 제363조, 법 제5조'], '법 제5조에 따른다.']);
    expect(memo.cites).toEqual(['commerce 363//', 'commerce 5//']);
    expect(memo.found.aliases.size).toBe(0);
    expect(after.cites).toEqual([]);
  });

  it('본문이 없는 조문은 넘겨받은 줄임말을 그대로 넘긴다', () => {
    const [, empty, after] = readInOrder([DEFINE, [null, null], '법 제60조에 따른다.']);
    expect(empty.cites).toEqual([]);
    expect(after.cites).toEqual(['labor 60//']);
  });

  it('등록되지 않은 법령의 줄임말도 넘어가 — 뒤 조문의 인용이 미등록 법령 건수로 잡힌다', () => {
    const [, later] = readInOrder(['「산업안전보건법」(이하 "산안법"이라 한다)을 지킨다.', '산안법 제5조에 따른다.']);
    expect(later.cites).toEqual(['?산업안전보건법 5//']);
    expect(later.found.unregistered).toEqual([{ name: '산업안전보건법', count: 1 }]);
    expect(later.citations).toEqual([]);
  });

  it('법령에 붙지 않은 줄임말((이하 "회사"라 한다))은 넘어가지 않는다', () => {
    const [first] = readInOrder(['주식회사 아스트룸(이하 "회사"라 한다)의 직원에게 적용한다.']);
    expect(first.found.aliases.size).toBe(0);
  });

  it('줄임말 정의가 있는 글인지 — 정의가 없는 앞 조문은 훑지 않는다', () => {
    expect(definesAlias(DEFINE)).toBe(true);
    expect(definesAlias('근로기준법(이하 법이라 한다)')).toBe(true);
    expect(definesAlias('근로기준법 제60조에 따른다. 이하 같다.')).toBe(false);
    expect(definesAlias('')).toBe(false);
    expect(definesAlias(null)).toBe(false);
    // 전역 정규식의 lastIndex 가 남아 두 번째 판정이 틀리지 않는다
    expect(definesAlias(DEFINE)).toBe(true);
  });
});
