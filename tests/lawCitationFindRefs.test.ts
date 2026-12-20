import { describe, expect, it } from 'vitest';
import { expandRange, parseRefs, RANGE_LIMIT, refNodeKey } from '../apps/api/src/law-links/law-citation-refs';
import { resolved, scan } from './lawCitationFindKit';

/** 인용 찾기 — 조 번호 읽기(조·항·호, 열거·범위), 같은 법·줄임말, 관계 유형·부정문, 법령조항에 잇기(T-165, SRS LAW-25) */
describe('이름 뒤의 조·항·호 (T-165)', () => {
  it('조·가지번호·항·호를 nodeKey 로', () => {
    expect(scan('근로기준법 제60조의2 제3항 제1호의2').cites).toEqual(['labor 60의2/3/1의2']);
    expect(scan('근로기준법 제60조제1항').cites).toEqual(['labor 60/1/']);
  });

  it('열거 — 쉼표·및·가운뎃점으로 이은 번호마다 한 건', () => {
    const r = scan('상법 제3조, 제5조 및 제7조와 민법 제1조·제2조');
    expect(r.cites).toEqual(['commerce 3//', 'commerce 5//', 'commerce 7//', 'civil 1//', 'civil 2//']);
    expect(r.found.groups[0].refs.map((x) => x.rule)).toEqual(['article', 'list', 'list']);
    // 번호마다 근거 문구가 다르다 — 이름부터 그 번호까지
    expect(r.evidences.slice(0, 3)).toEqual(['상법 제3조', '상법 제3조, 제5조', '상법 제3조, 제5조 및 제7조']);
  });

  it('조 번호 없이 이어 쓴 항·호는 앞 번호의 조를 물려받는다', () => {
    expect(scan('근로기준법 제60조제1항 및 제2항').cites).toEqual(['labor 60/1/', 'labor 60/2/']);
    expect(scan('근로기준법 제60조제1항제1호 및 제3호').cites).toEqual(['labor 60/1/1', 'labor 60/1/3']);
    expect(scan('근로기준법 제60조제1항, 같은 조 제4항 및 같은 항 제2호').cites).toEqual(['labor 60/1/', 'labor 60/4/', 'labor 60/4/2']);
  });

  it('조 제목 괄호를 건너 이음을 찾는다 — 근거 문구에는 번호까지만', () => {
    const r = scan('근로기준법 제60조(연차 유급휴가) 및 제61조에 따른다.');
    expect(r.cites).toEqual(['labor 60//', 'labor 61//']);
    expect(r.evidences[0]).toBe('근로기준법 제60조');
  });

  it('이음 뒤에 번호가 오지 않으면 거기서 끝난다', () => {
    const r = parseRefs('제60조와 같이 정한다', 0);
    expect(r?.refs.map((x) => refNodeKey(x.ref))).toEqual(['60//']);
    expect(r?.end).toBe(4);
    expect(parseRefs('에 따라', 0)).toBeNull();
  });

  it('범위 — 부터 …까지·내지. 끝 번호가 범위의 시작을 들고 있다', () => {
    const until = scan('근로기준법 제10조부터 제12조까지를 준용한다.').found.groups[0].refs;
    expect(until.map((x) => [x.rule, refNodeKey(x.ref), x.from ? refNodeKey(x.from) : null])).toEqual([
      ['article', '10//', null],
      ['range', '12//', '10//'],
    ]);
    expect(until[1].evidenceText).toBe('근로기준법 제10조부터 제12조까지');
    expect(scan('민법 제1조 내지 제3조').found.groups[0].refs.map((x) => x.rule)).toEqual(['article', 'range']);
  });
});

describe('범위를 실제 있는 조항으로 편다 (T-165)', () => {
  const ref = (articleNo: number, clauseNo: number | null = null, itemNo: number | null = null) => ({ articleNo, articleBranch: null, clauseNo, itemNo, itemBranch: null });

  it('시작 다음부터 끝까지 — 사이의 가지 조도 들고, 없는 조항은 건너뛴다', () => {
    const keys = ['9//', '10//', '10의2//', '11//', '11/1/', '13//'];
    expect(expandRange(ref(10), ref(12), keys)).toEqual(['10의2//', '11//']);
  });

  it('같은 조의 항끼리, 같은 항의 호끼리만 편다 — 단계가 다르면 펴지 않는다', () => {
    const keys = ['60//', '60/1/', '60/2/', '60/3/', '60/1/1', '60/1/2', '60/1/3', '61/1/'];
    expect(expandRange(ref(60, 1), ref(60, 3), keys)).toEqual(['60/2/', '60/3/']);
    expect(expandRange(ref(60, 1, 1), ref(60, 1, 3), keys)).toEqual(['60/1/2', '60/1/3']);
    expect(expandRange(ref(60), ref(61, 1), keys)).toEqual([]);
    expect(expandRange(ref(12), ref(10), ['10//', '11//', '12//'])).toEqual([]);
  });

  it(`상한(${RANGE_LIMIT})을 넘으면 끝 번호만 — 추천 수십 건이 한꺼번에 쌓이지 않는다`, () => {
    const keys = Array.from({ length: 80 }, (_, i) => `${i + 1}//`);
    expect(expandRange(ref(10), ref(80), keys)).toEqual(['80//']);
    expect(expandRange(ref(10), ref(10 + RANGE_LIMIT), keys)).toHaveLength(RANGE_LIMIT);
  });
});

describe('같은 법·동법·줄임말 (T-165)', () => {
  it('같은 법·동법은 같은 글에서 앞에 나온 법령이다', () => {
    const r = scan('근로기준법 제60조 및 같은 법 제61조, 상법 제5조와 동법 제6조');
    expect(r.cites).toEqual(['labor 60//', 'labor 61//', 'commerce 5//', 'commerce 6//']);
    expect(r.found.groups.map((g) => (g.target.kind === 'registered' ? g.target.hits[0].via : null))).toEqual(['name', 'same', 'name', 'same']);
    expect(r.evidences[1]).toBe('같은 법 제61조');
  });

  it('같은 법 시행령은 앞 법령의 시행령이다 — 앞 법령이 시행령이면 같은 법은 그 부모 법이다', () => {
    expect(scan('근로기준법 제60조 및 같은 법 시행령 제33조').cites).toEqual(['labor 60//', 'labor-decree 33//']);
    expect(scan('근로기준법 시행령 제33조 및 같은 법 제60조').cites).toEqual(['labor-decree 33//', 'labor 60//']);
  });

  it('같은 법 시행령이 등록돼 있지 않으면 부모 법에 잇지 않는다', () => {
    const r = scan('상법 제5조 및 같은 법 시행령 제6조');
    expect(r.cites).toEqual(['commerce 5//', '?상법 시행령 6//']);
  });

  it('앞에 법령이 없는 같은 법은 버린다', () => {
    expect(scan('같은 법 제5조에 따른다.').cites).toEqual([]);
  });

  it('(이하 "법"이라 한다)로 정한 줄임말은 그 뒤의 조 번호 앞에서만 읽는다', () => {
    const r = scan('근로기준법(이하 "법"이라 한다) 제60조와 법 제61조, 법 시행령 제30조에 따른다. 법에서 정한 바와 방법 제1조');
    expect(r.cites).toEqual(['labor 60//', 'labor 61//', 'labor-decree 30//']);
    expect(r.found.groups.map((g) => (g.target.kind === 'registered' ? g.target.hits[0].via : null))).toEqual(['name', 'alias', 'alias']);
    expect(r.evidences).toEqual(['근로기준법(이하 "법"이라 한다) 제60조', '법 제61조', '법 시행령 제30조']);
  });

  it('따옴표만 쓴 줄임 — (이하 "근기법")', () => {
    expect(scan('근로기준법(이하 "근기법") 제60조와 근기법 제61조').cites).toEqual(['labor 60//', 'labor 61//']);
  });

  it('줄임말은 정의한 뒤에만, 법령에 붙여 정의한 것만 읽는다', () => {
    expect(scan('법 제5조에 따른다. 근로기준법(이하 "법"이라 한다)에 따른다.').cites).toEqual([]);
    expect(scan('주식회사 가나다(이하 "회사"라 한다)는 회사 제5조에 따른다.').cites).toEqual([]);
  });

  it('본문에서 정한 줄임말·앞 법령은 관련 법령 메모로 이어진다', () => {
    const r = scan(['「개인정보 보호법」(이하 "보호법"이라 한다) 제15조', '보호법 제17조, 같은 법 제18조']);
    expect(r.cites).toEqual(['privacy 15//', 'privacy 17//', 'privacy 18//']);
  });
});

describe('관계 유형과 부정문 (T-165)', () => {
  const contexts = (text: string) => scan(text).found.groups.map((g) => `${g.context.relationType}${g.context.negated ? ' 부정' : ''}`);

  it('준용·준하여는 application, 위임은 delegation, 나머지는 citation', () => {
    expect(contexts('상법 제363조를 준용한다.')).toEqual(['application']);
    expect(contexts('근로기준법 제60조에 준하여 부여한다.')).toEqual(['application']);
    expect(contexts('근로기준법 제93조의 위임에 따라 정한다.')).toEqual(['delegation']);
    expect(contexts('상법 제363조에 따라 통지한다.')).toEqual(['citation']);
  });

  it('"기준하여"의 준은 준용이 아니다', () => {
    expect(contexts('근로기준법 제2조를 기준하여 산정한다.')).toEqual(['citation']);
  });

  it('부정·배제 문맥을 알아본다', () => {
    expect(contexts('근로기준법 제60조는 적용하지 아니한다.')).toEqual(['citation 부정']);
    expect(contexts('근로기준법 제56조에도 불구하고 수당을 지급하지 않는다.')).toEqual(['citation 부정']);
    expect(contexts('상법 제363조는 준용하지 않는다.')).toEqual(['application 부정']);
    expect(contexts('근로기준법 제63조의 적용을 배제한다.')).toEqual(['citation 부정']);
  });

  it('서술어는 그 인용의 것만 본다 — 다음 법령 이름 앞까지, 문장 끝까지', () => {
    expect(contexts('근로기준법 제56조에도 불구하고 상법 제5조에 따른다. 민법 제3조를 준용한다.')).toEqual(['citation 부정', 'citation', 'application']);
  });

  it('이음말로만 이어진 인용은 뒤 인용의 서술어를 함께 쓴다', () => {
    expect(contexts('상법 제5조와 민법 제3조는 적용하지 아니한다.')).toEqual(['citation 부정', 'citation 부정']);
    expect(contexts('상법 제5조 및 「민법」 제3조를 준용한다.')).toEqual(['application', 'application']);
  });
});

describe('법령조항에 잇기 — 신뢰도와 suggestDetail (T-165)', () => {
  const KEYS = { labor: ['10//', '10의2//', '11//', '12//', '60//', '60/1/', '61//'], 'labor-decree': ['33//'], commerce: ['3//', '5//', '363//'] };

  it('제명 바로 뒤의 조 하나는 명시 인용이다 — 0.9, explicit', () => {
    const c = resolved('상법 제363조에 따라 통지한다.', KEYS).of('commerce:363//');
    expect(c).toMatchObject({ lawId: 'commerce', relationType: 'citation', confidence: 0.9, evidenceText: '상법 제363조' });
    expect(c?.detail).toEqual({ rule: 'article', via: 'name', explicit: true });
  });

  it('같은 법·줄임말은 0.8, 열거·범위는 0.7 — 어느 것도 explicit 이 아니다', () => {
    const r = resolved('근로기준법 제60조, 제61조 및 같은 법 시행령 제33조, 근로기준법 제10조부터 제12조까지', KEYS);
    expect(r.of('labor:60//')?.detail).toEqual({ rule: 'article', via: 'name', explicit: true });
    expect(r.of('labor:61//')).toMatchObject({ confidence: 0.7, detail: { rule: 'list', via: 'name', explicit: false } });
    expect(r.of('labor-decree:33//')).toMatchObject({ confidence: 0.8, detail: { rule: 'article', via: 'same', explicit: false } });
    expect(r.of('labor:10//')).toMatchObject({ confidence: 0.9, detail: { rule: 'article', explicit: true } });
    expect(r.of('labor:11//')).toMatchObject({ confidence: 0.7, detail: { rule: 'range', via: 'name', explicit: false } });
    // 범위는 사이의 가지 조와 끝 번호까지 — 근거 문구는 범위 표현 전체
    expect(r.ids).toEqual(expect.arrayContaining(['labor:10의2//', 'labor:11//', 'labor:12//']));
    expect(r.of('labor:12//')?.evidenceText).toBe('근로기준법 제10조부터 제12조까지');
  });

  it('부정문은 0.3 을 깎고 explicit 이 아니다', () => {
    const c = resolved('근로기준법 제60조는 적용하지 아니한다.', KEYS).of('labor:60//');
    expect(c).toMatchObject({ confidence: 0.6, detail: { rule: 'article', via: 'name', explicit: false, negated: true } });
  });

  it('준용은 관계 유형 application 으로 잇는다', () => {
    expect(resolved('상법 제363조를 준용한다.', KEYS).of('commerce:363//')?.relationType).toBe('application');
  });

  it('법령에 없는 조항은 잇지 않는다 — 찾은 인용 수에는 센다', () => {
    const r = resolved('근로기준법 제60조와 제999조, 상법 제1조', KEYS);
    expect(r.ids).toEqual(['labor:60//']);
    expect(r.scanned).toBe(3);
  });

  it('등록되지 않은 법령은 잇지 않는다 — 찾은 인용 수에는 센다', () => {
    const r = resolved('산업안전보건법 제5조 및 상법 시행령 제5조', KEYS);
    expect(r.ids).toEqual([]);
    expect(r.scanned).toBe(2);
  });

  it('같은 법령조항을 두 번 인용했으면 한 건 — 한꺼번에 확정할 수 있는 쪽을 남긴다', () => {
    const r = resolved('근로기준법 제10조, 제60조에 따른다. 근로기준법 제60조를 준용한다.', KEYS);
    expect(r.ids.filter((id) => id === 'labor:60//')).toHaveLength(1);
    expect(r.of('labor:60//')).toMatchObject({ relationType: 'application', detail: { rule: 'article', explicit: true } });
  });

  it('범위는 펼친 조항 수만큼 센다', () => {
    expect(resolved('근로기준법 제10조부터 제12조까지', KEYS).scanned).toBe(4);
  });
});

/**
 * 예전 찾기(T-101 의 정규식 — law-citation.ts)가 잡던 꼴. 그 파일과 단위 시험은 지웠다(운영 코드가 쓰지 않는다) — 거기서 재던
 * 문장을 지금 찾기로 옮겨, 예전에 잡던 인용을 놓치지 않는지 본다. 산업안전보건법·최저임금법은 이 사전에 없는 법령이다(이름 앞 '?')
 */
describe('예전 찾기(T-101)가 잡던 꼴을 그대로 잡는다 (T-165)', () => {
  it('낫표로 감싼 이름 + 조, 낫표 없는 이름 + 조·항', () => {
    expect(scan('「근로기준법」 제60조에 따라 연차휴가를 부여한다.').cites).toEqual(['labor 60//']);
    expect(scan('근로기준법 제60조제1항에서 정한 기준에 따른다.').cites).toEqual(['labor 60/1/']);
  });

  it('가지번호가 조·호에 붙는다 — 낫표 뒤에 붙여 써도, 항·호를 띄어 써도', () => {
    expect(scan('「산업안전보건법」제38조의2 제3항 제1호').cites).toEqual(['?산업안전보건법 38의2/3/1']);
    expect(scan('「근로기준법」 제60조제1항제2호의2').cites).toEqual(['labor 60/1/2의2']);
  });

  it('한 글에 인용이 여럿이면 모두 잡는다', () => {
    const r = scan('「근로기준법」 제60조 및 「근로기준법」 제61조를 준용한다. 「최저임금법」 제6조도 참고.');
    expect(r.cites).toEqual(['labor 60//', 'labor 61//', '?최저임금법 6//']);
  });

  it('법령 이름이 없으면 잡지 않는다. 글이 없으면 빈 결과', () => {
    expect(scan('제60조를 준용한다.').cites).toEqual([]);
    expect(scan('이 규정 제60조에 따른다.').cites).toEqual([]);
    const empty = scan([null, '']);
    expect([empty.cites, empty.mentions, empty.unregistered]).toEqual([[], [], []]);
  });

  it('근거 문구는 이름부터 조 번호까지의 원문 조각이다', () => {
    expect(scan('회사는 「근로기준법」 제60조제1항을 따른다.').evidences).toEqual(['「근로기준법」 제60조제1항']);
  });

  it('nodeKey 는 법령 조항 행(law-rows)의 형식과 같다 — 조만 인용하면 항·호 자리가 빈다', () => {
    expect(refNodeKey({ articleNo: 3, articleBranch: 2, clauseNo: 1, itemNo: 1, itemBranch: 2 })).toBe('3의2/1/1의2');
    expect(refNodeKey({ articleNo: 60, articleBranch: null, clauseNo: null, itemNo: null, itemBranch: null })).toBe('60//');
  });
});
