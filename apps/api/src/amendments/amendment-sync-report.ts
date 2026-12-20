import { NOTICE_FAILED } from './amendment-notice-rules';

/**
 * 동기화 명령(laws/law-sync.cli.ts, 서버 cron)이 찍는 개정 후보 요약 한 줄 — `AmendmentsService.processPendingEvents` 의 결과를
 * 운영자가 읽는 말로 옮긴다. 명령 파일은 불러오면 바로 돌아 시험할 수 없어서 문구만 여기에 둔다.
 */

/**
 * 동기화 끝 처리의 요약. tenants 는 새 후보가 생긴 회사 수(회사를 한 번씩 센다). 실패는 둘로 가른다 — failed 는 다음 실행이
 * 다시 처리하는 실패(후보 생성·회사 찾기, 처리 표시·확인 알림)의 수, noticeFailed 는 후보 알림을 두 번 다 쓰지 못한 수
 * (회사·판마다 1 — 한 회사가 두 판의 알림을 못 받았으면 2)
 */
export type PendingSummary = { events: number; tenants: number; created: number; failed: number; noticeFailed: number; headsUps: number };

/**
 * 두 실패를 갈라 찍는다. failed 는 그 변경이 처리 전으로 남아 다음 실행이 다시 하므로 손쓸 일이 없다. noticeFailed 는 다르다 —
 * 후보가 이미 있어 다음 실행에는 알릴 것이 없고, 그 회사의 후보 알림은 다시 가지 않는다. 어느 회사인지는 요약에 없어서
 * 찾을 로그 문구를 함께 찍는다(오류 로그는 이 명령의 출력에 남는다).
 */
export function amendmentsLine(a: PendingSummary): string {
  return (
    `[law-sync] 개정 후보 — 이벤트 ${a.events}건 처리 · 새 후보 ${a.created}건(회사 ${a.tenants}곳)` +
    // 확정 연결이 없어 후보가 0건인 실행에서도 '확인 필요' 알림(T-240)이 갔는지 보이게 늘 찍는다
    ` · 확인 필요 알림 ${a.headsUps}건(회사·판마다 1건)` +
    (a.failed ? ` · 실패 ${a.failed}건(다음 실행에서 다시 처리)` : '') +
    (a.noticeFailed
      ? ` · 후보 알림 실패 ${a.noticeFailed}건(회사·판마다 1건, 다시 가지 않는다 — 로그의 '${NOTICE_FAILED}' 줄에 적힌 회사에 따로 알린다. 후보는 개정 후보 목록에 있다)`
      : '')
  );
}
