/**
 * 입법 동향 고객 화면의 쓰기(T-243, SRS LAW-33·34) — 누를 때 보낼 값과, 거절됐을 때의 알림·다시 읽기를 정한다.
 * 화면 조각(components/trends)은 이 판정대로 부르기만 한다. DOM 없이 시험하려고 순수 함수로 둔다.
 */
import type { ReviewState } from '../api/regulatory';
import { errorCode, serverMessage } from './apiError';
import { stateLabelKey, type Translate } from './regulatoryView';

/** 검토 항목 카드의 메모 편집 칸 — 열려 있는가와, 아직 저장하지 않은 글 */
export type MemoEdit = { open: boolean; text: string };
export const MEMO_CLOSED: MemoEdit = { open: false, text: '' };

/** `PATCH /regulatory/items/:id` 의 본문 — 고친 칸만 싣는다. 빈 메모는 지운다는 뜻이다 */
export type ItemPatch = { state?: ReviewState; memo?: string };

/** 편집 칸에 저장하지 않은 글이 있는가 — 앞뒤 공백만 다른 것은 고친 것으로 치지 않는다(서버도 떼고 저장한다) */
export const memoDirty = (edit: MemoEdit, saved: string) => edit.open && edit.text.trim() !== saved.trim();

/**
 * 상태를 고를 때 보낼 본문. 편집 칸에 저장하지 않은 글이 있으면 메모를 함께 보낸다 — 결론을 메모에 적고 상태를 닫는 것이
 * 흔한 순서인데, 상태만 보내면 카드가 목록에서 빠지면서 쓰던 글이 알림 없이 사라진다. 서버는 두 칸을 한 번에 받는다
 */
export function statePatch(state: ReviewState, edit: MemoEdit, saved: string): ItemPatch {
  return memoDirty(edit, saved) ? { state, memo: edit.text.trim() } : { state };
}

/** '저장'을 누를 때 보낼 본문 */
export const memoPatch = (edit: MemoEdit): ItemPatch => ({ memo: edit.text.trim() });

/** 저장한 뒤의 알림 — 보낸 것을 그대로 적는다: 상태만, 메모만, 또는 둘 다(메모를 비웠으면 지웠다고) */
export function itemSavedText(body: ItemPatch, t: Translate): string {
  if (!body.state) return t(body.memo ? 'regulatory.items.memoSaved' : 'regulatory.items.memoCleared');
  const state = t(stateLabelKey(body.state));
  if (body.memo === undefined) return t('regulatory.items.stateSaved', { state });
  return t(body.memo ? 'regulatory.items.stateMemoSaved' : 'regulatory.items.stateMemoCleared', { state });
}

/** 화면이 낡았다는 뜻의 거절 — 꽉 차면 입력 칸이 잠기므로, 이 코드가 왔다면 다른 담당자가 그사이 키워드를 더한 것이다 */
const STALE_SCREEN_CODES = ['KEYWORD_LIMIT', 'KEYWORD_DUPLICATE'];

export type WriteFailure = { message: string; variant: 'error' | 'info'; reload: boolean };

/**
 * 쓰기(상태·메모 고치기, 담기, 키워드 추가·삭제)가 거절됐을 때의 알림과, 목록을 다시 읽을지.
 * - 404(`gone` 문구를 준 요청만): 다른 담당자가 지웠거나 우리 회사 것이 아니다 — 정해 둔 안내를 보이고 다시 읽는다
 * - 키워드 상한·중복(`code`): 서버가 적어 준 까닭을 보이고 다시 읽는다(알림은 30개라는데 화면에는 옛 개수가 남지 않게)
 * - 그 밖의 409: 다른 작업(회사별 맞추기·키워드 소급)이 검토 항목을 고치는 중이다 — 잠시 뒤 다시 하면 되는 일이라
 *   오류가 아니라 안내로 보인다(통합 관리의 수집 패널과 같은 색)
 * - 나머지: 서버가 사람에게 준 문구를 오류로. 없으면(서버 기본 문구 포함) 정해 둔 문구
 */
export function writeFailure(err: unknown, texts: { fallback: string; gone?: string }): WriteFailure {
  const status = (err as { response?: { status?: unknown } } | null)?.response?.status;
  if (status === 404 && texts.gone) return { message: texts.gone, variant: 'error', reload: true };
  const message = serverMessage(err) ?? texts.fallback;
  const code = errorCode(err);
  if (code && STALE_SCREEN_CODES.includes(code)) return { message, variant: 'error', reload: true };
  return { message, variant: status === 409 ? 'info' : 'error', reload: false };
}
