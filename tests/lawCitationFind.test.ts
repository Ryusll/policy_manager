import { describe, expect, it } from 'vitest';
import { LAWS, scan } from './lawCitationFindKit';

/**
 * 인용 찾기 — 등록 법령 이름 맞추기(T-165, SRS LAW-25).
 * 예전 정규식('[가-힣]{2,20}법 제N조')이 놓치던 것(두 글자 제명, 조 번호 없는 언급, 띄어쓰기·약칭)과 잘못 잡으면 안 되는 것을 잰다.
 */
describe('대표 예시 두 문장 (T-165)', () => {
  it('두 글자 제명 — "상법 제363조에 따라"를 상법 제363조로 읽는다', () => {
    const r = scan('주주총회 소집은 상법 제363조에 따라 통지한다.');
    expect(r.cites).toEqual(['commerce 363//']);
    expect(r.evidences).toEqual(['상법 제363조']);
    expect(r.mentions).toEqual([]);
  });

  it('조 번호 없는 "근로기준법에 준하여"는 법령 단위 언급이다 — 조 단위 인용은 없다', () => {
    const r = scan('연차휴가는 근로기준법에 준하여 부여한다.');
    expect(r.cites).toEqual([]);
    expect(r.mentions).toEqual(['labor: 근로기준법에 준하여']);
  });
});

describe('등록 법령의 제명·약칭을 본문에서 찾는다 (T-165)', () => {
  it('이름 바로 앞 글자가 한글이면 다른 낱말의 일부다 — 통상법은 상법이 아니고 국민법은 민법이 아니다', () => {
    const r = scan('통상법 제5조와 국민법 제3조는 이 규정과 관계가 없다.');
    expect(r.cites.filter((c) => c.startsWith('commerce') || c.startsWith('civil'))).toEqual([]);
    expect(r.mentions).toEqual([]);
  });

  it('앞 글자는 공백을 건너뛰지 않고 본다 — "구 근로기준법"은 잡는다', () => {
    const r = scan('구 근로기준법 제60조에 따른 휴가');
    expect(r.cites).toEqual(['labor 60//']);
    expect(r.evidences).toEqual(['근로기준법 제60조']);
  });

  it('공백·가운뎃점을 빼고 견준다 — 근거 문구는 원문 그대로다', () => {
    const r = scan('개인정보보호법 제15조, 개인정보 보호법 제17조, 개인정보·보호법 제18조');
    expect(r.cites).toEqual(['privacy 15//', 'privacy 17//', 'privacy 18//']);
    expect(r.evidences).toEqual(['개인정보보호법 제15조', '개인정보 보호법 제17조', '개인정보·보호법 제18조']);
  });

  it('긴 제명("…에 관한 법률")과 약칭 — 어느 쪽으로 찾았는지 남긴다', () => {
    const r = scan('「남녀고용평등과 일ㆍ가정 양립 지원에 관한 법률」 제19조와 남녀고용평등법 제19조의2');
    expect(r.cites).toEqual(['equal 19//', 'equal 19의2//']);
    expect(r.found.groups.map((g) => (g.target.kind === 'registered' ? g.target.hits[0].via : null))).toEqual(['name', 'abbr']);
    expect(r.evidences[0]).toBe('「남녀고용평등과 일ㆍ가정 양립 지원에 관한 법률」 제19조');
  });

  it('긴 이름이 먼저다 — 시행령이 등록돼 있으면 부모 법이 아니라 시행령에 잇는다', () => {
    const r = scan('근로기준법 시행령 제33조와 근로기준법 제60조');
    expect(r.cites).toEqual(['labor-decree 33//', 'labor 60//']);
  });

  it('낫표 밖에 쓴 시행령, 붙여 쓴 시행령도 시행령이다', () => {
    expect(scan('「근로기준법」 시행령 제33조').cites).toEqual(['labor-decree 33//']);
    expect(scan('「근로기준법 시행령」 제33조').cites).toEqual(['labor-decree 33//']);
    expect(scan('근로기준법시행령 제33조').cites).toEqual(['labor-decree 33//']);
    expect(scan('「근로기준법」 시행령 제33조').evidences).toEqual(['「근로기준법」 시행령 제33조']);
  });

  it('부모 법만 등록돼 있으면 시행령·시행규칙 인용을 부모 법에 잇지 않는다 — 등록되지 않은 법령으로 돌려준다', () => {
    const r = scan('상법 시행령 제5조 및 근로기준법 시행규칙 제7조에 따른다.');
    expect(r.cites).toEqual(['?상법 시행령 5//', '?근로기준법 시행규칙 7//']);
    expect(r.unregistered).toEqual([
      { name: '근로기준법 시행규칙', count: 1 },
      { name: '상법 시행령', count: 1 },
    ]);
    expect(r.mentions).toEqual([]);
  });

  it('조 번호 없이 쓴 미등록 시행령도 부모 법의 언급으로 치지 않는다', () => {
    const r = scan('상법 시행령에서 정한 바에 따른다.');
    expect(r.mentions).toEqual([]);
    expect(r.unregistered).toEqual([{ name: '상법 시행령', count: 1 }]);
  });

  it('약칭으로 부른 법의 시행령이 미등록이면 제명으로 알린다', () => {
    expect(scan('남녀고용평등법 시행령 제3조').unregistered).toEqual([{ name: '남녀고용평등과 일ㆍ가정 양립 지원에 관한 법률 시행령', count: 1 }]);
  });

  it('붙여 쓴 조 번호도 읽는다 — 근로기준법제60조', () => {
    expect(scan('근로기준법제60조에 따라').cites).toEqual(['labor 60//']);
  });

  it('이름 뒤에 조사가 아닌 말이 붙으면 그 법령이 아니다 — 의료법인·민법학', () => {
    const r = scan('의료법인은 민법학 교재를 따르지 않는다.');
    expect(r.cites).toEqual([]);
    expect(r.mentions).toEqual([]);
  });

  it('두 글자 제명은 붙여 쓴 것만 — "상 법 제5조"는 상법이 아니다', () => {
    const r = scan('대상 법 제5조, 상 법 제7조');
    expect(r.cites).toEqual([]);
    expect(r.unregistered).toEqual([]);
  });

  it('같은 이름의 법령 행이 여럿이면 모두 가리킨다', () => {
    const r = scan('근로기준법 제60조', [...LAWS, { id: 'labor-2', lawName: '근로기준법' }]);
    expect(r.cites).toEqual(['labor+labor-2 60//']);
  });

  it('조 번호가 다음 줄에 있으면 붙이지 않는다 — 앞줄 끝의 법령 이름과 다음 줄의 회사 조 번호', () => {
    const r = scan('휴가는 근로기준법\n제3조(휴가) 회사는 휴가를 준다.');
    expect(r.cites).toEqual([]);
    expect(r.mentions).toEqual(['labor: 근로기준법']);
  });

  it('낫표로 감싼 이름은 낫표째 근거 문구가 된다', () => {
    expect(scan('「근로기준법」 제60조제1항에 따라').evidences).toEqual(['「근로기준법」 제60조제1항']);
    expect(scan('「근로기준법」에 따라 정한다.').mentions).toEqual(['labor: 「근로기준법」에 따라']);
  });

  it('등록된 이름이 더 긴 미등록 이름의 끝부분이면 등록 법령으로 읽지 않는다', () => {
    const r = scan('「공공기관의 개인정보 보호법」 제3조');
    expect(r.cites).toEqual(['?공공기관의 개인정보 보호법 3//']);
  });

  it('빈 글·없는 글·빈 사전', () => {
    expect(scan([null, '', '   ']).cites).toEqual([]);
    expect(scan('근로기준법 제60조', []).cites).toEqual(['?근로기준법 60//']);
  });
});
