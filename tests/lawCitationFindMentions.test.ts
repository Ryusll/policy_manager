import { describe, expect, it } from 'vitest';
import { mergeUnregistered } from '../apps/api/src/law-links/law-citation-unregistered';
import { scan } from './lawCitationFindKit';

/** 인용 찾기 — 조 번호 없는 법령 단위 언급과 등록되지 않은 법령(T-165, SRS LAW-25) */
describe('법령 단위 언급 (T-165)', () => {
  it('근거 문구는 이름에 붙은 조사와 그다음 낱말까지다', () => {
    expect(scan('연차휴가는 근로기준법에 준하여 부여한다.').mentions).toEqual(['labor: 근로기준법에 준하여']);
    expect(scan('상법상 이사의 책임을 진다.').mentions).toEqual(['commerce: 상법상 이사의']);
    expect(scan('근로기준법 위반 시 징계한다.').mentions).toEqual(['labor: 근로기준법 위반']);
  });

  it('문장 끝·구두점·다음 법령 이름을 넘지 않는다', () => {
    expect(scan('이 규정에 없는 것은 근로기준법.').mentions).toEqual(['labor: 근로기준법']);
    expect(scan('근로기준법 및 상법에 따른다.').mentions).toEqual(['labor: 근로기준법', 'commerce: 상법에 따른다']);
    expect(scan('근로기준법·상법을 따른다.').mentions).toEqual(['labor: 근로기준법', 'commerce: 상법을 따른다']);
  });

  it('법령마다 한 건 — 글에서 처음 나온 곳', () => {
    const r = scan('근로기준법에 따라 정한다. 그 밖의 사항은 근로기준법이 정하는 바에 따른다.');
    expect(r.mentions).toEqual(['labor: 근로기준법에 따라']);
  });

  it('약칭·시행령으로 부른 것도 그 법령의 언급이다', () => {
    expect(scan('남녀고용평등법에 따라 정한다.').mentions).toEqual(['equal: 남녀고용평등법에 따라']);
    expect(scan('근로기준법 시행령에서 정한 바에 따른다.').mentions).toEqual(['labor-decree: 근로기준법 시행령에서 정한']);
  });

  it('"근로기준법령"은 근로기준법의 언급이다', () => {
    expect(scan('근로기준법령이 정하는 바에 따른다.').mentions).toEqual(['labor: 근로기준법령이 정하는']);
  });

  it('조 번호로 인용한 법령과 이름만 나온 법령을 가른다 — 같은 법령이 둘 다면 둘 다 돌려준다(언급도 그대로 저장한다)', () => {
    const r = scan('회사는 근로기준법을 지킨다. 휴가는 근로기준법 제60조에 따르고 그 밖은 상법에 따른다.');
    expect(r.cites).toEqual(['labor 60//']);
    expect(r.mentions).toEqual(['labor: 근로기준법을 지킨다', 'commerce: 상법에 따른다']);
  });

  it('글 여럿이면 앞 글(본문)의 문구가 먼저다', () => {
    const r = scan(['휴가는 근로기준법에 준하여 준다.', '근로기준법, 상법']);
    expect(r.mentions).toEqual(['labor: 근로기준법에 준하여', 'commerce: 상법']);
  });

  it('같은 법·줄임말만으로는 언급이 되지 않는다', () => {
    const r = scan('근로기준법(이하 "법"이라 한다) 제60조에 따른다. 법에서 정한 바와 같은 법의 취지');
    expect(r.mentions).toEqual([]);
  });
});

describe('등록되지 않은 법령 (T-165)', () => {
  it('낫표 안의 제명은 조 번호가 없어도 센다', () => {
    const r = scan('「산업안전보건법」에 따라 안전보건관리책임자를 둔다.');
    expect(r.unregistered).toEqual([{ name: '산업안전보건법', count: 1 }]);
    expect(r.cites).toEqual([]);
    expect(r.mentions).toEqual([]);
  });

  it('낫표 없이 쓴 "…법 제N조" — 같은 이름은 건수를 더한다(공백은 무시)', () => {
    const r = scan('산업안전보건법 제5조와 「산업안전 보건법」 제6조, 산업안전보건법 시행령 제10조에 따른다.');
    expect(r.unregistered).toEqual([
      { name: '산업안전보건법', count: 2 },
      { name: '산업안전보건법 시행령', count: 1 },
    ]);
    expect(r.cites).toEqual(['?산업안전보건법 5//', '?산업안전 보건법 6//', '?산업안전보건법 시행령 10//']);
  });

  it('낫표 없이 쓴 "…법"은 조 번호가 뒤따를 때만 센다', () => {
    expect(scan('산업안전보건법에 따라 안전보건관리책임자를 둔다.').unregistered).toEqual([]);
  });

  it('두 글자 제명은 민법·상법·형법·헌법만 — 사전에 없으면 미등록으로 알린다', () => {
    expect(scan('주주총회 소집은 상법 제363조에 따라 통지한다.', []).unregistered).toEqual([{ name: '상법', count: 1 }]);
    expect(scan('「형법」 제355조').unregistered).toEqual([{ name: '형법', count: 1 }]);
  });

  it('"…에 관한 법률" — 낫표가 없어도 이름을 넓혀 읽되 문장의 다른 낱말은 넣지 않는다', () => {
    const r = scan('회사는 중대재해 처벌 등에 관한 법률 제4조와 채용절차의 공정화에 관한 법률 제7조를 지킨다.');
    expect(r.unregistered.map((u) => u.name)).toEqual(['중대재해 처벌 등에 관한 법률', '채용절차의 공정화에 관한 법률']);
    expect(scan('직원은 독점규제 및 공정거래에 관한 법률 제45조를 지킨다.').unregistered).toEqual([{ name: '독점규제 및 공정거래에 관한 법률', count: 1 }]);
  });

  it('띄어 쓴 갈래 낱말은 앞 낱말 하나까지 — "전자금융 거래법"', () => {
    expect(scan('회사는 전자금융 거래법 제21조를 지킨다.').unregistered).toEqual([{ name: '전자금융 거래법', count: 1 }]);
    expect(scan('회사는 공중위생관리법 제4조를 지킨다.').unregistered).toEqual([{ name: '공중위생관리법', count: 1 }]);
  });

  it('미등록 법령 뒤의 같은 법도 그 법령으로 센다', () => {
    const r = scan('산업안전보건법 제5조 및 같은 법 제6조, 같은 법 시행령 제7조');
    expect(r.unregistered).toEqual([
      { name: '산업안전보건법', count: 2 },
      { name: '산업안전보건법 시행령', count: 1 },
    ]);
  });

  it('법령 이름이 아닌 "…법"은 잡지 않는다 — 방법 제1조', () => {
    const text = '다음 각 호의 방법 제1조, 사용방법 제2조, 처리 방법 제3조, 관계법 제4조, 같은법 제5조, 해당 법률 제6조, 위법 제7조, 상위법 제8조';
    const r = scan(text, []);
    expect(r.unregistered).toEqual([]);
    expect(r.cites).toEqual([]);
  });

  it('낫표 안이라도 법령 이름이 아니면 잡지 않는다', () => {
    const r = scan('「취업규칙」 제5조, 「인사규정」 제3조, 「사용 방법」 제1조, 「관계 법률」 제2조');
    expect(r.unregistered).toEqual([]);
  });

  it('"감염병예방법"처럼 방법으로 끝나는 법령 이름은 남긴다', () => {
    expect(scan('감염병예방법 제49조').unregistered).toEqual([{ name: '감염병예방법', count: 1 }]);
  });

  it('등록된 이름에 "현행"·"구"를 붙여 쓴 것은 다른 법령으로 세지 않는다', () => {
    const r = scan('현행근로기준법 제7조와 구근로기준법 제8조');
    expect(r.unregistered).toEqual([]);
    expect(r.cites).toEqual([]);
  });

  it('조문 여럿의 미등록 법령을 합친다 — 많이 나온 것부터', () => {
    const merged = mergeUnregistered([
      [{ name: '산업안전보건법', count: 1 }],
      [
        { name: '산업안전 보건법', count: 2 },
        { name: '형법', count: 5 },
      ],
      [],
    ]);
    expect(merged).toEqual([
      { name: '형법', count: 5 },
      { name: '산업안전보건법', count: 3 },
    ]);
  });
});
