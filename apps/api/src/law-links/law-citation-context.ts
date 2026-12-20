/**
 * 인용 뒤 문맥 읽기(T-165, SRS LAW-25) — 관계 유형과 부정·배제. DB 를 모르는 순수 함수.
 *
 * 한국어는 서술어가 뒤에 온다('…제5조를 준용한다', '…제56조에도 불구하고'). 그래서 인용 표현이 끝난 자리부터 같은 문장의 끝이나
 * 다음 법령 이름 앞까지만 본다 — 문장 전체를 보면 한 문장에 든 다른 인용의 서술어('…에 따라 주고, 상법 제5조를 준용한다')가 섞인다.
 */

/** 자동 찾기가 정하는 관계 유형 — 의무·참고는 사람이 고른다 */
export type FoundRelation = 'citation' | 'application' | 'delegation';

export interface CitationContext {
  relationType: FoundRelation;
  /** '적용하지 아니한다'·'…에도 불구하고' 같은 부정·배제 문맥 — 신뢰도를 낮추고 한꺼번에 확정하지 못하게 한다 */
  negated: boolean;
}

/** 준용·준하여 — '기준하여'·'표준용어'의 준은 뺀다 */
const APPLICATION = /(?<![기표수])준(?:용|하여|하는|하고|하며|한다|해서|함)/;
const DELEGATION = /위임/;
const NEGATION = /(?:적용|준용|해당)(?:하지|되지|을\s*받지|받지)\s*(?:아니|않)|(?:적용|준용)을?\s*(?:배제|제외)|(?:따르지|의하지)\s*(?:아니|않)|불구하고/;

export function readContext(window: string): CitationContext {
  const relationType: FoundRelation = APPLICATION.test(window) ? 'application' : DELEGATION.test(window) ? 'delegation' : 'citation';
  return { relationType, negated: NEGATION.test(window) };
}

/**
 * 다음 법령 이름까지가 이음말뿐인가('상법 제5조와 민법 제3조는 적용하지 아니한다'의 '와') — 그러면 서술어를 다음 인용과 함께 쓴다.
 * 낫표·괄호 같은 기호는 건너뛴다: 앞쪽은 공백·쉼표·가운뎃점·닫는 기호, 그 뒤(이음말이나 여는 기호부터)는 공백·쉼표·여는 기호.
 *
 * 뒤쪽이 이음말이나 여는 기호로 시작해야 한다고 적어, 두 묶음이 같은 글자(공백·쉼표)를 나눠 가질 길이 하나뿐이게 한다. 예전
 * 꼴(`^[앞]*(이음말)?[뒤]*$`)은 받는 글은 같지만 공백 n 자를 앞뒤로 나누는 n 가지를 모두 해 본 뒤에야 아니라고 답했다 — 인용과 다음
 * 법령 이름 사이가 길면 그 길이의 제곱만큼 걸렸다
 */
const LINK_ONLY = /^[\s,，·ㆍ」』)）]*(?:(?:와|과|및|또는|이나|나)[\s,，「『(（]*|[「『(（][\s,，「『(（]*)?$/;

export const isLinkOnly = (window: string): boolean => LINK_ONLY.test(window);
