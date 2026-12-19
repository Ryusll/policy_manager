import type { LawChangeListItem, LawImpact } from '../api/lawChanges';

/**
 * 주소(`?change=`)로 들어온 변경이 개정 내역 목록에 없을 때 (T-240 검토 반영).
 *
 * 법령 화면의 개정 내역은 최근 30건만 받는다. 변경이 30건을 넘는 판이나 그 뒤로 판이 더 쌓인 법령에서는 알림이 가리키는 변경이
 * 목록 밖이라 펼칠 줄이 없었다 — 확인 알림은 그 회사의 추천 연결이 닿는 변경을 가리켜 판의 뒤쪽일 수 있고, 개정 후보 알림도 같다.
 * 그 변경 한 건을 영향 조회(펼친 줄이 쓰는 것과 같은 응답)로 받아 목록 끝에 붙인다.
 */

/** 따로 받아야 하는가 — 들어온 변경이 있고, 목록을 다 받았는데 거기 없을 때. '우리 조문에 걸린 변경만'으로 거른 목록에는 붙이지 않는다 */
export function needsTargetChange(o: {
  targetId: string | null | undefined;
  lawId: string | undefined;
  loaded: boolean;
  affectedOnly: boolean;
  events: Array<{ id: string }>;
}): boolean {
  if (!o.targetId || !o.lawId || !o.loaded || o.affectedOnly) return false;
  return !o.events.some((e) => e.id === o.targetId);
}

/**
 * 영향 응답을 목록의 한 줄로. 수는 목록이 세는 것과 같다 — 확정 연결이 걸린 조문 수(영향 목록은 조문마다 한 줄이다)와
 * 추천 연결이 걸린 조문 수. 주소의 법령과 다른 법령의 변경이면 null(이 목록에 붙이지 않는다)
 */
export function targetChangeRow(impact: LawImpact | undefined, lawId: string | undefined): LawChangeListItem | null {
  if (!impact || !lawId || impact.event.lawId !== lawId) return null;
  return { ...impact.event, impact: { confirmed: impact.impacted.length, suggested: impact.suggestedCount } };
}

/** 목록에 들어온 변경 한 줄을 붙인다. 목록은 최근 순이라 목록 밖의 변경은 끝에 온다 */
export function withTargetChange(events: LawChangeListItem[], extra: LawChangeListItem | null): LawChangeListItem[] {
  if (!extra || events.some((e) => e.id === extra.id)) return events;
  return [...events, extra];
}
