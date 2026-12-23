import { baseDateOf, type DocumentDiff, type DocumentDraft } from './regulatory-diff';
import { BILL_STAGES, type RegulatorySourceCode } from './regulatory.types';

/**
 * 받은 목록을 저장해도 되는가 (T-241, SRS LAW-31·32) — 순수 함수다.
 *
 * 원천이 날짜 형식이나 칸 이름을 바꿔도 응답의 겉모양은 그대로라 받기는 성공한다. 그런데 날짜를 읽지 못한 법률안은 모두 접수 단계로
 * 읽히고, 그대로 저장하면 문서마다 "앞 단계로 돌아갔다"는 변경 기록이 생겨 회사마다 틀린 알림이 나간다. 그런 목록은 저장하지 않고
 * 실행을 실패로 남긴다 — 형식을 확인하고 읽는 규칙을 고친 뒤 다시 수집한다. 문턱을 넘은 목록을 그대로 받아들이게 하는 설정은 없다.
 */

/** 이 비율을 넘으면 원천의 정정이 아니라 형식이 바뀐 것으로 본다 */
export const SUSPECT_RATIO = 0.05;
/** 이 건수 아래는 비율이 높아도 정정으로 본다 — 문서가 몇 건뿐일 때(새 대수의 첫 주) 한두 건으로 수집이 멈추지 않게 */
export const SUSPECT_MIN = 5;

const tooMany = (count: number, of: number) => count >= SUSPECT_MIN && count > of * SUSPECT_RATIO;

/** 사유에 적는 원천 이름 — 수집기의 다른 사유와 같은 이름을 쓴다 */
export const SOURCE_LABEL: Record<RegulatorySourceCode, string> = { assembly_bill: '열린국회정보', moleg_law: '법제처' };

/** 접수에서 공포까지의 순서. 폐기는 어느 단계에서든 갈 수 있어 여기 없다 */
const FORWARD: readonly string[] = BILL_STAGES.filter((stage) => stage !== 'discarded');

/**
 * 저장된 단계보다 앞 단계로 읽혔는가. 법률안은 접수에서 공포까지 앞으로만 가고, 폐기된 법률안은 되살아나지 않는다.
 * 폐기로 가는 것은 어느 단계에서든 정상이다(임기 만료로 계류 법률안이 한꺼번에 폐기된다). 모르는 단계 값은 판단하지 않는다
 */
export function stageRegressed(from: string, to: string): boolean {
  const next = FORWARD.indexOf(to);
  if (next < 0) return false;
  if (from === 'discarded') return true;
  const before = FORWARD.indexOf(from);
  return before >= 0 && next < before;
}

/** 이번 목록대로 쓰면 단계가 되돌아가는 문서 수 */
export const regressedCount = (diff: DocumentDiff): number =>
  diff.updates.filter((update) => update.fromStage !== null && stageRegressed(update.fromStage, update.draft.stage)).length;

/** 기준 날짜(법률안은 제안일, 법령은 공포일)가 빈 문서 수 — 그런 문서는 새 문서 변경 기록이 만들어지지 않는다 */
export const undatedCount = (drafts: readonly DocumentDraft[]): number => drafts.filter((draft) => !baseDateOf(draft)).length;

/**
 * 받은 목록만 보고 아는 것 — 값이 있는데 날짜로 읽지 못한 칸, 기준 날짜가 빈 문서. 문턱을 넘으면 실행 기록에 적을 사유, 아니면 null.
 * @param fetched 원천에서 받은 행 수
 * @param unreadableDates 값이 있는데 날짜로 읽지 못해 비운 칸 수(`unreadableDateCells`)
 */
export function suspectList(name: string, drafts: readonly DocumentDraft[], fetched: number, unreadableDates: number): string | null {
  if (tooMany(unreadableDates, fetched)) {
    return `${name} 응답의 날짜를 읽지 못했습니다(읽지 못한 날짜 칸 ${unreadableDates}개 / 받은 ${fetched}행). 응답 형식이 바뀌었는지 확인하세요.`;
  }
  const undated = undatedCount(drafts);
  if (tooMany(undated, drafts.length)) {
    const label = drafts[0].docType === 'law' ? '공포일' : '제안일';
    return `${name} 응답에 ${label}이 없는 문서가 너무 많습니다(${undated}건 / ${drafts.length}건). 응답 형식이 바뀌었는지 확인하세요.`;
  }
  return null;
}

/**
 * 저장된 문서와 견준 뒤에 아는 것 — 단계가 되돌아가는 문서. 날짜 칸이 비어 오거나(칸 이름이 바뀌었다) 결과 칸의 말이 바뀌면
 * 읽지 못한 값은 없는데 단계만 한꺼번에 뒤로 간다. 다시 본 문서 가운데 문턱을 넘으면 사유, 아니면 null
 */
export function suspectDiff(name: string, diff: DocumentDiff): string | null {
  const regressed = regressedCount(diff);
  if (!tooMany(regressed, diff.seenIds.length)) return null;
  return `${name} 응답대로면 저장된 문서 ${regressed}건의 단계가 되돌아갑니다(다시 본 ${diff.seenIds.length}건 가운데). 저장하지 않았습니다 — 응답 형식이 바뀌었는지 확인하세요.`;
}
