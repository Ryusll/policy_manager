import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MEMO_CLOSED, itemSavedText, memoDirty, memoPatch, statePatch, writeFailure, type MemoEdit } from '../apps/web/src/lib/trendsWrite';
import { BRIEFING_DAYS, MEMO_MAX } from '../apps/web/src/api/regulatory';
import { TRENDS_PAGE_SIZE, TRENDS_SEARCH_MAX, parseTrendsQuery } from '../apps/web/src/lib/trendsFilter';
import type { Translate } from '../apps/web/src/lib/regulatoryView';
import { en, t } from './trendsKit';

/*
 * 입법 동향 고객 화면의 쓰기 판정(T-243, SRS LAW-33·34) — 누를 때 보낼 값, 저장 뒤의 알림, 거절됐을 때의 알림 색과 다시 읽기.
 * 화면 조각이 이 판정대로 부르는지는 tests/trendsWiring*.test.ts 가 버튼을 눌러 본다.
 */
const open = (text: string): MemoEdit => ({ open: true, text });

describe('메모를 쓰다가 상태를 고를 때 보낼 값 (T-243)', () => {
  it('편집 칸에 저장하지 않은 글이 있으면 상태와 메모를 함께 보낸다 — 앞뒤 공백은 뗀다', () => {
    expect(statePatch('done', open('  결론: 개정 필요\n'), '')).toEqual({ state: 'done', memo: '결론: 개정 필요' });
    expect(statePatch('reviewing', open('고친 글'), '저장된 글')).toEqual({ state: 'reviewing', memo: '고친 글' });
  });

  it('편집 칸이 닫혀 있거나, 열려 있어도 저장된 글과 같으면 상태만 보낸다', () => {
    expect(statePatch('done', MEMO_CLOSED, '저장된 글')).toEqual({ state: 'done' });
    expect(statePatch('done', open('저장된 글'), '저장된 글')).toEqual({ state: 'done' });
    expect(statePatch('done', open(' 저장된 글\n'), '저장된 글')).toEqual({ state: 'done' });
    expect(statePatch('done', open('   '), '')).toEqual({ state: 'done' });
    // 닫힌 편집 칸에 남은 글은 보내지 않는다
    expect(statePatch('done', { open: false, text: '남은 글' }, '')).toEqual({ state: 'done' });
  });

  it('저장된 메모를 모두 지운 채 상태를 고르면 빈 메모를 보낸다 — 서버는 빈 메모를 지우라는 뜻으로 받는다', () => {
    expect(statePatch('dismissed', open(''), '저장된 글')).toEqual({ state: 'dismissed', memo: '' });
    expect(statePatch('dismissed', open(' \n '), '저장된 글')).toEqual({ state: 'dismissed', memo: '' });
  });

  it("'저장'은 메모만 보낸다 — 상태를 싣지 않는다", () => {
    expect(memoPatch(open('  새 메모 '))).toEqual({ memo: '새 메모' });
    expect(memoPatch(open(''))).toEqual({ memo: '' });
  });

  it('고친 글이 있는지 — 닫혀 있으면 없고, 앞뒤 공백만 다른 것은 고친 것이 아니다', () => {
    expect(memoDirty(MEMO_CLOSED, '저장된 글')).toBe(false);
    expect(memoDirty(open('저장된 글 '), ' 저장된 글')).toBe(false);
    expect(memoDirty(open('저장된  글'), '저장된 글')).toBe(true);
    expect(memoDirty(open(''), '저장된 글')).toBe(true);
    expect(memoDirty(open(''), '')).toBe(false);
  });
});

describe('저장한 뒤의 알림은 보낸 것을 그대로 적는다 (T-243)', () => {
  const english: Translate = (key, vars) => (en[key] ?? key).replace(/\{(\w+)\}/g, (_m, name: string) => String(vars?.[name] ?? `{${name}}`));

  it('상태만, 메모만, 둘 다 — 메모를 비워 보냈으면 지웠다고 알린다', () => {
    expect(itemSavedText({ state: 'reviewing' }, t)).toBe("'검토 중' 상태로 바꿨습니다.");
    expect(itemSavedText({ memo: '글' }, t)).toBe('메모를 저장했습니다.');
    expect(itemSavedText({ memo: '' }, t)).toBe('메모를 지웠습니다.');
    expect(itemSavedText({ state: 'done', memo: '글' }, t)).toBe("'검토 완료' 상태로 바꾸고 쓰던 메모도 저장했습니다.");
    expect(itemSavedText({ state: 'dismissed', memo: '' }, t)).toBe("'해당 없음' 상태로 바꾸고 메모를 지웠습니다.");
  });

  it('영어 화면에서도 같은 다섯 갈래다', () => {
    expect(itemSavedText({ state: 'reviewing' }, english)).toBe("Status changed to 'In review'.");
    expect(itemSavedText({ memo: '글' }, english)).toBe('Memo saved.');
    expect(itemSavedText({ memo: '' }, english)).toBe('Memo cleared.');
    expect(itemSavedText({ state: 'done', memo: '글' }, english)).toBe("Status changed to 'Reviewed' and your memo draft was saved.");
    expect(itemSavedText({ state: 'dismissed', memo: '' }, english)).toBe("Status changed to 'Not applicable' and the memo was cleared.");
  });
});

describe('쓰기가 거절됐을 때의 알림과 다시 읽기 (T-243)', () => {
  const texts = { gone: '없어짐', fallback: '실패' };
  const refusal = (status: number, data?: unknown) => ({ response: { status, data } });
  const BUSY = '입법 동향 검토 항목을 다른 작업이 고치는 중입니다 — 잠시 뒤 다시 시도하세요.';

  it('404 는 정해 둔 안내를 보이고 다시 읽는다 — 서버 문구("찾을 수 없습니다")는 쓰지 않는다', () => {
    expect(writeFailure(refusal(404, { message: '검토 항목을 찾을 수 없습니다.' }), texts)).toEqual({ message: '없어짐', variant: 'error', reload: true });
  });

  it('없어졌을 때의 안내를 주지 않은 요청(키워드 추가)의 404 는 보통 오류다', () => {
    expect(writeFailure(refusal(404, { message: '회사를 찾을 수 없습니다.' }), { fallback: '실패' })).toEqual({ message: '회사를 찾을 수 없습니다.', variant: 'error', reload: false });
  });

  it('키워드 상한·중복은 서버가 적어 준 까닭을 오류로 보이고 다시 읽는다 — 화면의 목록이 낡았다는 뜻이다', () => {
    const limit = '관심 키워드는 30개까지 등록할 수 있습니다. 쓰지 않는 키워드를 지운 뒤 다시 등록해 주세요.';
    const duplicate = '이미 등록한 관심 키워드입니다(개인정보). 공백과 기호는 무시하고 견줍니다.';
    expect(writeFailure(refusal(400, { code: 'KEYWORD_LIMIT', message: limit }), texts)).toEqual({ message: limit, variant: 'error', reload: true });
    // 409 지만 다른 작업과 겹친 것이 아니다 — 다시 눌러도 되지 않으므로 안내 색이 아니다
    expect(writeFailure(refusal(409, { code: 'KEYWORD_DUPLICATE', message: duplicate }), texts)).toEqual({ message: duplicate, variant: 'error', reload: true });
  });

  it('그 밖의 409 는 다른 작업이 검토 항목을 고치는 중이다 — 오류가 아니라 안내로, 다시 읽지 않는다', () => {
    expect(writeFailure(refusal(409, { statusCode: 409, message: BUSY }), texts)).toEqual({ message: BUSY, variant: 'info', reload: false });
    expect(writeFailure(refusal(409), texts)).toEqual({ message: '실패', variant: 'info', reload: false });
    // 모르는 code 는 낡은 화면으로 치지 않는다
    expect(writeFailure(refusal(409, { code: 'SOMETHING_ELSE', message: BUSY }), texts)).toEqual({ message: BUSY, variant: 'info', reload: false });
  });

  it('나머지는 서버가 사람에게 준 문구를 오류로 — 서버 기본 문구뿐이거나 응답이 없으면 정해 둔 문구', () => {
    expect(writeFailure(refusal(400, { message: ['메모는 2,000자까지 쓸 수 있습니다.', '둘째'] }), texts)).toEqual({ message: '메모는 2,000자까지 쓸 수 있습니다.', variant: 'error', reload: false });
    expect(writeFailure(refusal(500, { statusCode: 500, message: 'Internal server error' }), texts)).toEqual({ message: '실패', variant: 'error', reload: false });
    expect(writeFailure(refusal(403, { message: '권한이 없습니다.' }), texts)).toEqual({ message: '권한이 없습니다.', variant: 'error', reload: false });
    for (const odd of [new Error('Network Error'), null, undefined, 'boom', { code: 'ECONNABORTED' }]) {
      expect(writeFailure(odd, texts)).toEqual({ message: '실패', variant: 'error', reload: false });
    }
  });
});

/*
 * 웹은 서버 소스를 가져다 쓸 수 없어 한도를 옮겨 적는다. 서버의 검증(regulatory.dto.ts)·요약(regulatory-summary.ts)이 이 작업 트리에
 * 들어온 뒤에야 견줄 수 있다 — 그 파일이 없는 동안에는 건너뛴다(통합한 트리에서 이 묶음이 실제로 도는지 확인할 것)
 */
const API = join(__dirname, '..', 'apps/api/src/regulatory');
const DTO = join(API, 'regulatory.dto.ts');
const SUMMARY = join(API, 'regulatory-summary.ts');

describe.skipIf(!existsSync(DTO) || !existsSync(SUMMARY))('웹이 옮겨 적은 한도가 서버 검증과 같다 (T-243)', () => {
  const number = (file: string, pattern: RegExp) => {
    const found = readFileSync(file, 'utf8').match(pattern);
    expect(found, String(pattern)).not.toBeNull();
    return Number(found?.[1].replace(/_/g, ''));
  };

  it('메모 길이 — 편집 칸의 상한이 서버가 받는 길이와 같다', () => {
    expect(MEMO_MAX).toBe(number(DTO, /@MaxLength\(([\d_]+), \{ message: '메모는/));
  });

  it('검색어 길이 — 주소의 검색어를 자르는 길이와 입력 칸의 상한이 서버가 받는 길이와 같다', () => {
    const max = number(DTO, /@MaxLength\(([\d_]+), \{ message: '검색어는/);
    expect(TRENDS_SEARCH_MAX).toBe(max);
    expect(parseTrendsQuery(new URLSearchParams({ q: '가'.repeat(max + 5) })).q).toHaveLength(max);
  });

  it('쪽 번호 — 서버가 받는 가장 큰 쪽까지는 주소에서 읽고, 넘는 값은 첫 쪽으로 읽는다(400 을 부르지 않는다)', () => {
    const max = number(DTO, /export const MAX_PAGE = ([\d_]+);/);
    expect(parseTrendsQuery(new URLSearchParams({ page: String(max) })).page).toBe(max);
    expect(parseTrendsQuery(new URLSearchParams({ page: String(max + 1) })).page).toBe(1);
  });

  it('한 쪽의 건수는 서버가 받는 범위 안이고, 요약의 "최근 N일"은 서버 값과 같다', () => {
    expect(TRENDS_PAGE_SIZE).toBeLessThanOrEqual(number(DTO, /@Max\(([\d_]+), \{ message: 'limit 는/));
    expect(BRIEFING_DAYS).toBe(number(SUMMARY, /export const BRIEFING_DAYS = ([\d_]+);/));
  });
});
