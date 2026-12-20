/**
 * 개정 후보 생성 알림의 규칙 (T-159, SRS LAW-6a ②) — 누가 어느 후보를 받는지 나누기, 판으로 묶기, 문구, 쓰기가 실패했을 때.
 * DB 를 모르는 함수들이다(규정 설정을 읽는 일은 amendment-recipients.ts, 동기화 끝에 쓰는 일은 amendment-version-notice.ts).
 *
 * 전에는 조항 하나가 바뀔 때마다 회사의 관리자·편집자 전원에게 한 건씩 갔다. 한 판에서 조항 30개가 바뀌면 한 사람이 30건을 받아
 * 알림이 묻혔고, 규정에 정해 둔 '개정 알림 팀·개인'은 쓰이지 않았다. 이제 받는 사람마다 (회사, 법령 판) 1건이고, 그 사람 몫
 * 규정의 후보만 센다.
 */

/** 새로 만든 후보 하나 — 어느 변경으로 어느 조문에 */
export type MadeCandidate = { eventId: string; articleId: string };
/** 조문이 든 규정까지 붙인 것 */
export type Placed<T extends MadeCandidate = MadeCandidate> = T & { policyId: string; policyTitle: string };
/** 한 사람의 몫 */
export type RecipientShare<T extends MadeCandidate = MadeCandidate> = { userId: string; items: Placed<T>[] };

/** 규칙으로 고칠 수 없어 사람이 직접 써야 하는 후보의 검토 표시(amendment-rules.ts) */
export const MANUAL_FLAG = 'manual_draft_required';

/** 본문에 이름을 적는 규정 수 — 나머지는 '외 N개' */
export const NOTICE_NAMED_POLICIES = 3;

/**
 * 후보를 받는 사람별로 나눈다. 받는 사람은 규정마다 다르다 — 규정 A 에 지정된 사람은 A 의 후보를, 지정이 없는(또는 지정한 사람
 * 가운데 검토 권한자가 없는) 규정 B 의 후보는 관리자·편집자 전원이 받는다. 한 사람이 여러 규정으로 받아도 몫은 하나로 합친다.
 */
export function sharesByRecipient<T extends MadeCandidate>(items: Placed<T>[], recipientsOf: Map<string, string[]>): RecipientShare<T>[] {
  const shares = new Map<string, Placed<T>[]>();
  for (const item of items) {
    for (const userId of new Set(recipientsOf.get(item.policyId) ?? [])) {
      const mine = shares.get(userId);
      if (mine) mine.push(item);
      else shares.set(userId, [item]);
    }
  }
  return [...shares].map(([userId, mine]) => ({ userId, items: mine }));
}

type Versioned = { id: string; lawVersionId: string | null };

/**
 * 처리할 변경을 판으로 묶는다 — 알림을 판마다 한 번 쓰려는 것이다. 판이 처음 나온 순서, 판 안에서는 받은 순서 그대로.
 * 판이 없는 변경(같은 판을 다시 등록해 생긴 것, 판 기록 전의 옛 이벤트)은 묶을 기준이 없어 하나씩 따로 둔다.
 */
export function versionGroups<E extends Versioned>(events: E[]): E[][] {
  const groups: E[][] = [];
  const at = new Map<string, E[]>();
  for (const e of events) {
    const group = e.lawVersionId ? at.get(e.lawVersionId) : undefined;
    if (group) {
      group.push(e);
      continue;
    }
    const made = [e];
    if (e.lawVersionId) at.set(e.lawVersionId, made);
    groups.push(made);
  }
  return groups;
}

/**
 * 잘린 판을 끝까지 채우는 크기 — 처리 전 변경이 이보다 많은 판은 채우지 않는다.
 *
 * 상한(한 실행이 새로 집는 변경 수, 기본 100)보다 큰 판도 채운다: 전부개정처럼 변경이 많은 판이야말로 알림이 여러 건으로 나뉘면
 * 안 된다. 다만 끝없이 채우지는 않는다 — 이 처리는 통합 관리 화면의 '지금 동기화' 요청 안에서도 돌아 그 응답 시간 안에 끝나야 한다.
 */
export const VERSION_FILL_MAX = 1_000;

/**
 * 상한에 걸려 중간에서 잘린 판을 채운다 — 잘린 채로 두면 그 판의 알림이 이번 실행과 다음 실행에 한 건씩 간다.
 * `pending` 은 묶음에 든 판들의 아직 처리하지 않은 변경 전부다(묶음에 이미 든 것 포함. 읽은 순서 그대로 뒤에 붙인다).
 *
 * 처리 전 변경이 `VERSION_FILL_MAX` 이하인 판만 채운다. 그보다 큰 판은 읽은 만큼만 처리해 실행마다 상한만큼 나뉘고(그때는
 * 실행마다 한 건이 간다), 남은 변경이 그 수 이하로 줄어든 실행에서 끝까지 간다. 크기는 판마다 따로 센다.
 */
export function withWholeVersions<E extends Versioned>(batch: E[], pending: E[]): E[] {
  const size = new Map<string, number>();
  for (const e of pending) if (e.lawVersionId) size.set(e.lawVersionId, (size.get(e.lawVersionId) ?? 0) + 1);
  const taken = new Set(batch.map((e) => e.id));
  const rest = pending.filter((e) => e.lawVersionId && !taken.has(e.id) && (size.get(e.lawVersionId) ?? 0) <= VERSION_FILL_MAX);
  return [...batch, ...rest];
}

/** 후보 알림을 끝내 쓰지 못했을 때 남기는 오류 로그의 머리 — 동기화 명령의 요약 줄(amendment-sync-report.ts)이 이 문구를 찾으라고 알려 준다 */
export const NOTICE_FAILED = '개정 후보 알림 실패';

/**
 * 알림 쓰기가 실패하면 그 자리에서 한 번 더 한다 — 동기화 끝의 판 알림과 확정·일괄 처리의 묶음 알림이 함께 쓴다.
 *
 * 후보 알림은 나중에 되살릴 수 없다: 후보가 이미 있어 다음 실행에는 새로 만든 것이 없다. 받는 사람이 그 사이 지워져 외래 키로
 * 실패했다면 다시 읽어 쓰면 되므로, `write` 는 받는 사람 읽기부터 다시 하는 트랜잭션 하나여야 한다(실패하면 통째로 되돌려져
 * 두 번 쓰이지 않는다). 첫 실패는 삼키지 않고 `onFirstFailure` 로 넘긴다 — 되풀이되면 로그에서 보여야 한다. 두 번째도
 * 실패하면 그 오류를 던진다.
 */
export async function writeTwice<T>(write: () => Promise<T>, onFirstFailure: (err: unknown) => void): Promise<T> {
  try {
    return await write();
  } catch (first) {
    onFirstFailure(first);
    return write();
  }
}

const policyLine = (titles: string[]) => {
  const named = titles.slice(0, NOTICE_NAMED_POLICIES);
  const rest = titles.length - named.length;
  return `${titles.length > 1 ? `규정 ${titles.length}개` : '규정'}: ${named.join(', ')}${rest > 0 ? ` 외 ${rest}개` : ''}`;
};

/**
 * 한 사람이 받는 알림 한 건 — 제목·본문·이동 주소. 그 사람 몫의 후보만 센다.
 *
 * - 제목은 `[법령 개정] 법령명 조항`. 바뀐 조항이 여럿이면 첫 조항 뒤에 '외 N개 조항'. T-240 의 확인 알림(`[법령 개정 · 확인 필요]`)과
 *   같은 화면으로 가므로 제목 머리로 갈린다.
 * - 이동 주소는 법령 화면에서 그 사람 몫 후보가 있는 첫 변경을 펼친다 — 판의 맨 앞 변경으로 보내면 자기 규정과 무관한 조항이 열릴 수 있다.
 * - 본문 첫 줄은 조문 수다. 한 조문이 변경 둘로 후보 둘을 받으면 조문 수와 후보 수가 달라 둘 다 적는다.
 * - 법령 줄은 판 표기(공포번호·공포일·시행일)이고, 판이 없는 변경은 전처럼 그 변경의 법령 시행일이다.
 *
 * 그 사람 몫 후보의 변경이 `changes` 에 하나도 없으면 null(변경이 그 사이 지워졌다 — 후보도 함께 지워진다).
 */
export function candidateNotice(n: {
  lawId: string;
  lawName: string;
  /** 판 표기("법률 제21700호, 2026. 5. 26. 공포, 2026. 11. 27. 시행") — 판이 없는 변경이면 빈 문자열 */
  version: string;
  /** 판 표기가 없을 때 적을 법령 시행일(YYYY-MM-DD) */
  lawEffectiveDate: string | null;
  /** 이번에 처리한 변경 — 법령 화면의 순서 */
  changes: Array<{ eventId: string; label: string }>;
  items: Array<Placed & { reviewFlags: string[] }>;
}): { title: string; body: string; link: string } | null {
  const known = new Set(n.changes.map((c) => c.eventId));
  const items = n.items.filter((i) => known.has(i.eventId));
  const mine = new Set(items.map((i) => i.eventId));
  const [first, ...more] = n.changes.filter((c) => mine.has(c.eventId));
  if (!first) return null;

  const articles = new Set(items.map((i) => i.articleId)).size;
  const same = articles === items.length;
  const manual = items.filter((i) => i.reviewFlags.includes(MANUAL_FLAG)).length;
  const policies = [...new Map(items.map((i) => [i.policyId, i.policyTitle])).values()].sort();
  const body = [
    same ? `우리 조문 ${articles}곳에 개정 후보를 만들었습니다.` : `우리 조문 ${articles}곳에 개정 후보 ${items.length}건을 만들었습니다.`,
    policyLine(policies),
    manual ? `그중 ${manual}${same ? '곳' : '건'}은 규칙으로 고칠 수 없어 직접 작성해야 합니다.` : null,
    n.version || (n.lawEffectiveDate ? `법령 시행일 ${n.lawEffectiveDate}` : null),
    '검토하고 승인해야 우리 규정에 반영됩니다.',
  ]
    .filter(Boolean)
    .join('\n');
  return {
    title: `[법령 개정] ${n.lawName} ${first.label}${more.length ? ` 외 ${more.length}개 조항` : ''}`,
    body,
    link: `/laws/${n.lawId}?change=${first.eventId}`,
  };
}

/** 여러 변경으로 만든 후보를 목록으로 보내는 알림(T-149 의 bundleNotice)에 넣을 수 — 그 사람 몫만 */
export function bundleCounts(items: MadeCandidate[]): { events: number; articles: number; created: number } {
  return { events: new Set(items.map((i) => i.eventId)).size, articles: new Set(items.map((i) => i.articleId)).size, created: items.length };
}
