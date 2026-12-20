import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { all, choose, draw, http, keywordDraft, local, mutationStates, ok, one, press, refused, resetPress, submit, toasts, waiting, type Drawn } from './trendsPress';
import TrendsKeywords from '../apps/web/src/components/trends/TrendsKeywords';
import { REGULATORY_KEYWORDS_KEY, REGULATORY_MUTATION, type KeywordList, type RegulatoryKeyword } from '../apps/web/src/api/regulatory';
import { textOf } from './trendsKit';

/*
 * 관심 키워드 구역의 누르기(T-243, SRS LAW-33) — 추가·삭제가 무엇을 보내고, 보낸 뒤 무엇을 다시 읽고, 거절됐을 때 어떻게 알리는가.
 * 서버의 거절 문구와 code 는 실제 API 것 그대로 쓴다(apps/api/src/regulatory 의 regulatory-keywords.service.ts·regulatory-match-rules.ts·
 * regulatory.dto.ts·regulatory-lock.ts).
 */
beforeEach(resetPress);

const BUSY = '입법 동향 검토 항목을 다른 작업이 고치는 중입니다 — 잠시 뒤 다시 시도하세요.';
const LIMIT = '관심 키워드는 30개까지 등록할 수 있습니다. 쓰지 않는 키워드를 지운 뒤 다시 등록해 주세요.';
const DUPLICATE = '이미 등록한 관심 키워드입니다(개인정보). 공백과 기호는 무시하고 견줍니다.';

const kw = (n: number, keyword = `키워드${n}`): RegulatoryKeyword => ({ id: `kw-${n}`, keyword, createdAt: '2026-12-01T00:00:00.000Z' });
const TWO: KeywordList = { keywords: [kw(1, '개인정보'), kw(2, '산업안전')], max: 30 };
const FULL: KeywordList = { keywords: Array.from({ length: 30 }, (_v, i) => kw(i + 1)), max: 30 };

function panel(data: KeywordList | null = TWO) {
  const onToggle = vi.fn();
  const seed = (qc: QueryClient) => void (data && qc.setQueryData(REGULATORY_KEYWORDS_KEY, data));
  const screen = draw(createElement(TrendsKeywords, { open: true, onToggle }), { seed });
  return { screen, onToggle };
}
const settled = (screen: ReturnType<typeof draw>, status: 'success' | 'error' = 'success') => vi.waitFor(() => expect(mutationStates(screen)).toEqual([status]));
const input = (e: Drawn) => e.type === 'input';

describe('관심 키워드 — 추가 (T-243)', () => {
  it('입력한 낱말을 앞뒤 공백만 떼고 보낸다. 더한 뒤 입력 칸을 비우고, 올라온 검토 항목 수를 알리고, 요약·목록을 다시 읽는다', async () => {
    http.post.mockReturnValue(ok({ keyword: kw(3, '중대재해'), matched: 4 }, 201));
    keywordDraft('  중대재해 ');
    const { screen } = panel();
    submit(screen, 'trends-keyword-form');
    await settled(screen);
    expect(http.post.mock.calls).toEqual([['/regulatory/keywords', { keyword: '중대재해' }]]);
    expect(local.setDraft.mock.calls).toEqual([['']]);
    expect(toasts).toEqual([["'중대재해' 키워드를 더했습니다. 최근 90일 문서 4건을 검토 항목에 올렸습니다.", 'success', 7000]]);
    expect(screen.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
  });

  it('맞는 문서가 없었으면 그렇게 알린다', async () => {
    http.post.mockReturnValue(ok({ keyword: kw(3, '중대재해'), matched: 0 }, 201));
    keywordDraft('중대재해');
    const { screen } = panel();
    submit(screen, 'trends-keyword-form');
    await settled(screen);
    expect(toasts).toEqual([["'중대재해' 키워드를 더했습니다. 최근 90일 문서 가운데 맞는 것은 없고, 새로 수집되는 문서부터 올라옵니다.", 'success', 7000]]);
  });

  it('입력 칸에 쓰면 그 글을 쥔다', () => {
    const { screen } = panel();
    choose(screen, input, '중대');
    expect(local.setDraft.mock.calls).toEqual([['중대']]);
  });

  it('빈 입력, 꽉 찬 목록, 보내는 중에는 폼을 내도(Enter) 보내지 않는다 — 버튼도 잠겨 있다', async () => {
    http.post.mockReturnValue(ok({ keyword: kw(3, '중대재해'), matched: 0 }, 201));
    keywordDraft('   ');
    const blank = panel().screen;
    submit(blank, 'trends-keyword-form');
    expect(mutationStates(blank)).toEqual([]);
    expect(one(blank, 'trends-keyword-add').props.disabled).toBe(true);

    keywordDraft('중대재해');
    const full = panel(FULL).screen;
    submit(full, 'trends-keyword-form');
    expect(mutationStates(full)).toEqual([]);
    expect(one(full, 'trends-keyword-add').props.disabled).toBe(true);
    expect(one(full, input).props.disabled).toBe(true);
    expect(textOf(full.html)).toContain('키워드는 30개까지 둘 수 있습니다. 더하려면 쓰지 않는 키워드를 먼저 지워 주세요.');

    waiting(REGULATORY_MUTATION.addKeyword, '중대재해');
    const sending = panel().screen;
    submit(sending, 'trends-keyword-form');
    expect(mutationStates(sending)).toEqual([]);
    expect(one(sending, 'trends-keyword-add').props.disabled).toBe(true);
    expect(textOf(sending.html)).toContain('추가하는 중…');

    // 쓸 수 있는 때에는 잠겨 있지 않고, 내면 나간다 — 위의 셋은 나가지 않았다
    resetPress();
    http.post.mockReturnValue(ok({ keyword: kw(3, '중대재해'), matched: 0 }, 201));
    keywordDraft('중대재해');
    const ready = panel().screen;
    expect(one(ready, 'trends-keyword-add').props.disabled).toBe(false);
    submit(ready, 'trends-keyword-form');
    await settled(ready);
    expect(http.post).toHaveBeenCalledTimes(1);
  });
});

describe('관심 키워드 — 추가가 거절됐을 때 (T-243)', () => {
  const tryAdd = async (status: number, data?: unknown) => {
    http.post.mockReturnValue(refused(status, data));
    keywordDraft('개인 정보');
    const { screen } = panel();
    submit(screen, 'trends-keyword-form');
    await settled(screen, 'error');
    return screen;
  };

  it('상한(KEYWORD_LIMIT)으로 거절되면 서버가 적어 준 까닭을 보이고 목록을 다시 읽는다 — 알림은 30개라는데 화면에 옛 개수가 남지 않게', async () => {
    const screen = await tryAdd(400, { statusCode: 400, code: 'KEYWORD_LIMIT', message: LIMIT });
    expect(toasts).toEqual([[LIMIT, 'error', 7000]]);
    expect(screen.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
  });

  it('중복(KEYWORD_DUPLICATE)으로 거절돼도 목록을 다시 읽는다 — 다른 담당자가 그사이 더한 키워드가 보이게', async () => {
    const screen = await tryAdd(409, { statusCode: 409, code: 'KEYWORD_DUPLICATE', message: DUPLICATE });
    // 다른 작업과 겹친 409 와 달리 오류다 — 다시 눌러도 되지 않는다
    expect(toasts).toEqual([[DUPLICATE, 'error', 7000]]);
    expect(screen.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
  });

  it('다른 작업이 검토 항목을 고치는 중이면(code 없는 409) 안내로 알리고 목록은 다시 읽지 않는다', async () => {
    const screen = await tryAdd(409, { statusCode: 409, message: BUSY });
    expect(toasts).toEqual([[BUSY, 'info', 7000]]);
    expect(screen.invalidate).not.toHaveBeenCalled();
  });

  it('길이 같은 입력 거절은 서버 문구를 오류로, 서버 기본 문구뿐이면 정해 둔 안내를 보인다 — 목록은 다시 읽지 않는다', async () => {
    await tryAdd(400, { statusCode: 400, error: 'Bad Request', message: '관심 키워드는 2자 이상 30자 이하로 입력해 주세요.' });
    // 입력 검증(DTO)이 거절하면 문구가 배열로 온다 — 첫 문구를 보인다
    await tryAdd(400, { statusCode: 400, error: 'Bad Request', message: ['관심 키워드를 입력해 주세요.'] });
    const screen = await tryAdd(500, { statusCode: 500, message: 'Internal server error' });
    expect(toasts).toEqual([
      ['관심 키워드는 2자 이상 30자 이하로 입력해 주세요.', 'error', 7000],
      ['관심 키워드를 입력해 주세요.', 'error', 7000],
      ['키워드를 더하지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'error', 7000],
    ]);
    expect(screen.invalidate).not.toHaveBeenCalled();
  });

  it('거절되면 쓰던 낱말을 지우지 않는다', async () => {
    await tryAdd(409, { statusCode: 409, code: 'KEYWORD_DUPLICATE', message: DUPLICATE });
    expect(local.setDraft).not.toHaveBeenCalled();
  });
});

describe('관심 키워드 — 삭제와 구역 (T-243)', () => {
  it('누른 그 키워드의 id 로 지우고, 알린 뒤 요약·목록을 다시 읽는다', async () => {
    http.delete.mockReturnValue(ok({ ok: true }));
    const { screen } = panel();
    expect(all(screen, 'trends-keyword-remove')).toHaveLength(2);
    press(screen, 'trends-keyword-remove', 1);
    await settled(screen);
    expect(http.delete.mock.calls).toEqual([['/regulatory/keywords/kw-2']]);
    expect(toasts).toEqual([["'산업안전' 키워드를 지웠습니다. 이미 올라온 검토 항목은 그대로 남습니다.", 'success']]);
    expect(screen.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
  });

  it('다른 담당자가 먼저 지웠으면(404) 안내하고 다시 읽는다. 다른 작업과 겹쳤으면(409) 안내로, 그 밖은 오류로 알린다', async () => {
    const tryRemove = async (status: number, data?: unknown) => {
      http.delete.mockReturnValue(refused(status, data));
      const { screen } = panel();
      press(screen, 'trends-keyword-remove', 0);
      await settled(screen, 'error');
      return screen;
    };
    const gone = await tryRemove(404, { statusCode: 404, error: 'Not Found', message: '관심 키워드를 찾을 수 없습니다.' });
    expect(gone.invalidate.mock.calls).toEqual([[{ queryKey: ['regulatory'] }]]);
    const busy = await tryRemove(409, { statusCode: 409, message: BUSY });
    expect(busy.invalidate).not.toHaveBeenCalled();
    const broken = await tryRemove(500, { statusCode: 500, message: 'Internal server error' });
    expect(broken.invalidate).not.toHaveBeenCalled();
    expect(toasts).toEqual([
      ['이미 지워진 키워드입니다. 목록을 다시 불러옵니다.', 'error'],
      [BUSY, 'info'],
      ['키워드를 지우지 못했습니다. 새로 고침한 뒤 다시 시도해 주세요.', 'error'],
    ]);
  });

  it('지우는 동안에는 지우기 버튼을 모두 잠근다', () => {
    waiting(REGULATORY_MUTATION.removeKeyword, TWO.keywords[0]);
    const { screen } = panel();
    expect(all(screen, 'trends-keyword-remove').map((b) => b.props.disabled)).toEqual([true, true]);
    expect(press(screen, 'trends-keyword-remove', 1)).toBe(false);
    expect(mutationStates(screen)).toEqual([]);
  });

  it('구역 머리를 누르면 접고 펴기를 부모에게 알리고, 목록 조회는 키워드 경로를 부른다', async () => {
    http.get.mockReturnValue(ok(TWO));
    const { screen, onToggle } = panel();
    press(screen, (e) => e.props['aria-controls'] === 'trends-keywords-body');
    expect(onToggle).toHaveBeenCalledTimes(1);
    await screen.qc.refetchQueries({ queryKey: REGULATORY_KEYWORDS_KEY });
    expect(http.get.mock.calls).toEqual([['/regulatory/keywords']]);
  });
});
