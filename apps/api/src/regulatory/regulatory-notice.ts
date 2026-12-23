import { toDateOnlyString } from '../common/date-only';
import { certaintyOf } from './regulatory-view';
import type { RegulatoryCertainty, RegulatoryDocType } from './regulatory.types';

/**
 * 입법 동향 알림 문구 (T-242, SRS NOTIFY-4·LAW-32) — 수집 한 번에 회사마다 한 건.
 * 법률안을 확정된 법령처럼 적지 않는다: 문서마다 확정 정도(`certaintyOf`)를 머리에 붙이고, 본회의를 통과해도 공포 전이면
 * '국회 통과(공포 전)'로 적는다. 등록한 법령의 공포는 개정 후보 알림(`law_amendment`, '[법령 개정]')과 겹칠 수 있다 —
 * 합치지 않고 머리말('[입법 동향]')과 '공포' 표기로 가른다.
 */

/** `UserNotification.kind` — 문자열 칸이라 값만 정해 쓴다 */
export const TREND_NOTICE_KIND = 'legislative_trend';
/** 알림을 누르면 가는 화면(T-243) */
export const TREND_NOTICE_LINK = '/trends';
/** 본문에 제목을 적는 문서 수 — 나머지는 '외 N건' */
export const NOTICE_TITLE_LIMIT = 3;

/** 알림에 적는 문서 한 건 */
export interface NoticeDocument {
  docType: string;
  stage: string;
  title: string;
  effectiveDate?: Date | null;
}

const CERTAINTY_LABEL: Record<RegulatoryCertainty, string> = {
  proposal: '법률안',
  passed: '국회 통과(공포 전)',
  enacted: '공포',
  dropped: '폐기',
};

/** 단계 변경 줄에 덧붙이는 단계 이름 — 공포·폐기는 머리 표기가 이미 말한다 */
const STAGE_LABEL: Record<string, string> = {
  proposed: '접수',
  committee: '소관위 심사',
  committee_passed: '소관위 의결',
  judiciary: '법사위 심사',
  plenary_passed: '본회의 의결',
  transferred: '정부 이송',
};

const certainty = (d: NoticeDocument) => certaintyOf(d.docType as RegulatoryDocType, d.stage);

export function certaintyLabel(d: NoticeDocument): string {
  return CERTAINTY_LABEL[certainty(d)];
}

function line(d: NoticeDocument, withStage: boolean): string {
  const head = `· [${certaintyLabel(d)}] ${d.title}`;
  if (d.docType === 'law') return d.effectiveDate ? `${head} (시행 ${toDateOnlyString(d.effectiveDate)})` : head;
  const stage = withStage ? STAGE_LABEL[d.stage] : undefined;
  return stage ? `${head} — ${stage}` : head;
}

/** 제목을 적는 순서 — 확정된 것부터. 세 건만 적으므로 공포된 법령이 법률안 여러 건 뒤의 '외 N건'에 묻히지 않게 한다 */
const LISTING_ORDER: Record<RegulatoryCertainty, number> = { enacted: 0, passed: 1, proposal: 2, dropped: 3 };

function listed(docs: NoticeDocument[], withStage: boolean): string[] {
  // 같은 확정 정도 안에서는 받은 순서(오래된 변경 기록부터)를 지킨다 — sort 는 순서를 보존한다
  const ordered = [...docs].sort((a, b) => LISTING_ORDER[certainty(a)] - LISTING_ORDER[certainty(b)]);
  const lines = ordered.slice(0, NOTICE_TITLE_LIMIT).map((d) => line(d, withStage));
  if (docs.length > NOTICE_TITLE_LIMIT) lines.push(`외 ${docs.length - NOTICE_TITLE_LIMIT}건`);
  return lines;
}

/**
 * 회사 한 곳에 보낼 알림 — 새 검토 항목과, 확인 전·검토 중인 항목 가운데 단계가 바뀐 것.
 * 둘 다 없으면 null(보내지 않는다)
 */
export function trendNotice(n: { created: NoticeDocument[]; stageChanged: NoticeDocument[] }): { title: string; body: string; link: string } | null {
  const created = n.created.length;
  const changed = n.stageChanged.length;
  if (!created && !changed) return null;

  const title = created && changed ? `새 검토 항목 ${created}건 · 단계 변경 ${changed}건` : created ? `새 검토 항목 ${created}건` : `단계가 바뀐 검토 항목 ${changed}건`;
  const body: string[] = [];
  if (created) {
    // 확정 정도로 나눈다(NOTIFY-4 '법률안·공포 법령으로 나눠') — 공포된 것만 '공포 법령', 국회를 통과했어도 공포 전이면 법률안 쪽이다
    const enacted = n.created.filter((d) => certainty(d) === 'enacted').length;
    const split = [created - enacted ? `법률안 ${created - enacted}건` : '', enacted ? `공포 법령 ${enacted}건` : ''].filter(Boolean).join(', ');
    body.push(`새 검토 항목 ${created}건(${split})`, ...listed(n.created, false));
  }
  if (changed) body.push(`단계가 바뀐 검토 항목 ${changed}건`, ...listed(n.stageChanged, true));
  if ([...n.created, ...n.stageChanged].some((d) => ['proposal', 'passed'].includes(certainty(d)))) {
    body.push('법률안은 아직 확정된 법령이 아닙니다. 국회를 통과해도 공포 전에는 확정이 아닙니다.');
  }
  body.push('입법 동향 화면에서 확인하고 검토 상태를 남겨 주세요.');
  return { title: `[입법 동향] ${title}`, body: body.join('\n'), link: TREND_NOTICE_LINK };
}
