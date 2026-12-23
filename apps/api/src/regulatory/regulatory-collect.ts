import { ServiceUnavailableException } from '@nestjs/common';
import { RecentLawListError, type RecentLawList, type RecentLawRange } from '../lawgokr/lawgokr-recent';
import type { AssemblyBillList } from './assembly-bill.client';
import { billsToDrafts } from './regulatory-bill-rules';
import type { DocumentDraft } from './regulatory-diff';
import { IngestSourceError } from './regulatory-ingest.errors';
import { LAW_PROMULGATED_DAYS, lawRanges, lawRowsToDrafts } from './regulatory-law-rules';
import { SOURCE_LABEL, suspectList, undatedCount } from './regulatory-plausibility';

/**
 * 원천 하나에서 받은 것 (T-241) — 목록을 끝까지 받은 뒤에만 만들어진다. 받지 못하면 `IngestSourceError` 를 던진다
 * (실행 기록의 상태와 사유가 거기 있다). DB 에는 쓰지 않는다.
 */
export interface Collected {
  drafts: DocumentDraft[];
  /** 원천에서 받은 행 수 */
  fetched: number;
  /** 실행 기록의 detail — 범위·쪽 수·다시 시도 횟수, 읽지 못한 날짜 칸 수와 기준 날짜가 빈 문서 수 */
  detail: Record<string, unknown>;
}

/** 형식이 바뀐 것으로 보이는 목록이면 저장으로 넘기지 않는다 — 문턱 아래의 수치는 detail 에 남아 조금씩 느는 것을 볼 수 있다 */
function refuseSuspect(reason: string | null, detail: Record<string, unknown>): void {
  if (reason) throw new IngestSourceError('failed', reason, detail);
}

/** 열린국회정보 — 현재 대수의 법률안 전부 */
export async function collectAssemblyBills(client: { listBills(): Promise<AssemblyBillList> }): Promise<Collected> {
  const list = await client.listBills();
  // 재의요구 행(`returned`)은 문서가 아니라 원안의 단계에 합쳐진다 — 받은 행 수보다 문서 수가 그만큼 적다
  const { drafts, returned, skipped } = billsToDrafts(list.rows);
  const { age, total, pages, cachedPages, retries, restarts, unreadableDates } = list;
  const detail = { age, total, pages, cachedPages, retries, restarts, returned, skipped, unreadableDates, undated: undatedCount(drafts) };
  // 받은 행이 있는데 하나도 읽지 못했으면 칸 이름이 바뀐 것이다 — '바뀐 것 없음'으로 끝내지 않는다
  if (list.rows.length && !drafts.length) {
    throw new IngestSourceError('failed', '열린국회정보 응답에서 법률안을 읽지 못했습니다. 응답 형식이 바뀌었는지 확인하세요.', detail);
  }
  refuseSuspect(suspectList(SOURCE_LABEL.assembly_bill, drafts, list.rows.length, unreadableDates), detail);
  return { drafts, fetched: list.rows.length, detail };
}

/** 법제처 호출 실패 → 실행 기록의 상태와 사유. 모르는 오류는 그대로 돌려준다(부르는 쪽이 로그에 남기고 고정 문구로 닫는다) */
function molegFailure(error: unknown): unknown {
  if (error instanceof RecentLawListError) return new IngestSourceError('failed', error.message);
  if (error instanceof ServiceUnavailableException) {
    const code = (error.getResponse() as { code?: string } | null)?.code;
    if (code === 'LAWGOKR_NOT_CONFIGURED') return new IngestSourceError('not_configured', '인증값이 없어 수집하지 않았습니다.');
    // 인증값이 있는데 거절된 것은 '설정 필요'가 아니라 실패다. 법제처가 준 거절 사유는 서버 로그에만 있다
    if (code === 'LAWGOKR_AUTH') return new IngestSourceError('failed', '법제처가 이 서버의 연결을 거절했습니다. 서버 로그의 거절 사유를 확인하세요.');
  }
  return error;
}

/**
 * 법제처 — 최근 30일에 공포된 판과 60일 안에 시행되는 시행예정 판.
 * @param today 한국 날짜의 UTC 자정(`todayDateOnly()`)
 */
export async function collectMolegLaws(lawGoKr: { listRecentLaws(range: RecentLawRange): Promise<RecentLawList> }, today: Date): Promise<Collected> {
  const ranges = lawRanges(today);
  let promulgated: RecentLawList;
  let upcoming: RecentLawList;
  try {
    promulgated = await lawGoKr.listRecentLaws(ranges.promulgated);
    upcoming = await lawGoKr.listRecentLaws(ranges.upcoming);
  } catch (error) {
    throw molegFailure(error);
  }
  const { drafts, skipped } = lawRowsToDrafts(promulgated.items, upcoming.items);
  const part = (range: RecentLawRange, list: RecentLawList) => ({ from: range.from, to: range.to, total: list.total, pages: list.pages });
  const detail = {
    promulgated: part(ranges.promulgated, promulgated),
    upcoming: part(ranges.upcoming, upcoming),
    cachedPages: promulgated.cachedPages + upcoming.cachedPages,
    retries: promulgated.retries + upcoming.retries,
    skipped,
    undated: undatedCount(drafts),
  };
  // 30일 동안 공포된 법령이 한 건도 없는 날은 없다(2026-12-19 실호출 427행) — 조회 조건이 먹지 않았거나 형식이 바뀐 것이다
  if (!promulgated.total || !drafts.length) {
    throw new IngestSourceError('failed', `법제처가 최근 ${LAW_PROMULGATED_DAYS}일에 공포된 법령을 주지 않았거나 응답을 읽지 못했습니다. 응답 형식이 바뀌었는지 확인하세요.`, detail);
  }
  const fetched = promulgated.items.length + upcoming.items.length;
  // 공포일을 읽지 못한 법령은 날짜 없이 저장되고 새 법령 변경 기록에서 빠진다 — 법제처 쪽 매핑은 읽지 못한 날짜를 세지 않아 빈 날짜만 본다
  refuseSuspect(suspectList(SOURCE_LABEL.moleg_law, drafts, fetched, 0), detail);
  return { drafts, fetched, detail };
}
