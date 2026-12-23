import { parseDateOnly, toDateOnlyString } from '../common/date-only';
import type { RecentLawRange } from '../lawgokr/lawgokr-recent';
import type { LawSearchResultItem } from '../lawgokr/lawgokr.types';
import type { DocumentDraft } from './regulatory-diff';
import { compareKey } from './regulatory-view';

/**
 * 법제처 공포 법령을 문서로 읽는 규칙 (T-241, SRS LAW-31) — 받을 범위, 판(법령일련번호)으로 합치기. 순수 함수다.
 */

/** 공포일이 오늘에서 이 날수 안인 판을 받는다 — 변경 기록(new)을 만드는 창(`NEW_EVENT_WINDOW_DAYS`)과 같은 길이다 */
export const LAW_PROMULGATED_DAYS = 30;
/** 시행일이 오늘부터 이 날수 안인 시행예정 판도 받는다 — 공포된 지 오래됐어도 곧 시행되는 법령이 목록에 들어오게 */
export const LAW_UPCOMING_DAYS = 60;

const DAY_MS = 86_400_000;
const shift = (today: Date, days: number) => toDateOnlyString(new Date(today.getTime() + days * DAY_MS));

/** @param today 한국 날짜의 UTC 자정(`todayDateOnly()`) */
export function lawRanges(today: Date): { promulgated: RecentLawRange; upcoming: RecentLawRange } {
  const day = toDateOnlyString(today);
  return {
    promulgated: { kind: 'promulgated', from: shift(today, -LAW_PROMULGATED_DAYS), to: day },
    upcoming: { kind: 'upcoming', from: day, to: shift(today, LAW_UPCOMING_DAYS) },
  };
}

const validDate = (value: string | null): string | null => (value && parseDateOnly(value) ? value : null);

/**
 * 두 목록의 행을 판마다 한 문서로 합친다. 같은 판이 단계 시행일마다 따로 나온다 — 시행일은 그 가운데 가장 이른 날이다.
 *
 * '시행 예정' 목록에서만 본 판은 `keepStored` 를 단다. 그 목록은 조회 기간 안의 시행일만 주기 때문에, 이미 저장한 문서를 그 값으로
 * 덮으면 공포 때 받은 가장 이른 시행일이 뒤 날짜로 바뀐다. 처음 보는 판이면 아는 날짜 가운데 가장 이른 날로 넣는다.
 *
 * 법제처 행의 상세 링크는 여기까지 오지 않는다(`mapSearchItem` 이 옮기지 않는다) — `payload` 에는 약칭과 시행일 목록만 둔다.
 * @returns `skipped` — 법령일련번호가 숫자가 아니거나 법령명이 빈 행 수
 */
export function lawRowsToDrafts(
  promulgated: readonly LawSearchResultItem[],
  upcoming: readonly LawSearchResultItem[],
): { drafts: DocumentDraft[]; skipped: number } {
  const versions = new Map<string, { item: LawSearchResultItem; dates: Set<string>; promulgated: boolean }>();
  let skipped = 0;
  const add = (item: LawSearchResultItem, fromPromulgated: boolean) => {
    if (!item || !/^\d+$/.test(item.mst ?? '') || !item.title) {
      skipped += 1;
      return;
    }
    let version = versions.get(item.mst);
    if (!version) {
      version = { item, dates: new Set(), promulgated: false };
      versions.set(item.mst, version);
    }
    if (fromPromulgated) version.promulgated = true;
    const date = validDate(item.effectiveDate);
    if (date) version.dates.add(date);
  };
  for (const item of promulgated) add(item, true);
  for (const item of upcoming) add(item, false);

  const drafts: DocumentDraft[] = [];
  for (const { item, dates, promulgated: full } of versions.values()) {
    const effectiveDates = [...dates].sort();
    const promulgatedDate = validDate(item.promulgationDate);
    drafts.push({
      source: 'moleg_law',
      externalId: item.mst,
      docType: 'law',
      title: item.title,
      lawName: item.title,
      lawNameKey: compareKey(item.title),
      externalLawId: item.lawId || null,
      revisionType: item.revisionType,
      // 저장 단계는 '공포' 하나다 — 시행 중인지는 읽을 때 시행일로 계산한다(`stageOn`)
      stage: 'promulgated',
      stageDate: promulgatedDate,
      result: null,
      billNo: null,
      proposerKind: null,
      proposer: null,
      committee: null,
      ministry: item.ministry,
      lawType: item.lawType,
      promulgationNo: item.promulgationNo,
      proposedDate: null,
      plenaryDate: null,
      promulgatedDate,
      effectiveDate: effectiveDates[0] ?? null,
      payload: { ...(item.shortTitle ? { shortTitle: item.shortTitle } : {}), effectiveDates },
      ...(full ? {} : { keepStored: true }),
    });
  }
  return { drafts, skipped };
}
