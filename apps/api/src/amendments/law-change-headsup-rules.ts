/**
 * 확정 전 연결이 걸린 법령 개정 알림 (T-240, SRS LAW-30) — 세는 규칙과 문구. DB 를 모르는 순수 함수다(읽기·쓰기는 law-change-headsup.ts).
 *
 * 확정된 연결이 없는 회사는 법령이 바뀌어도 개정 후보가 없어 알림이 한 건도 가지 않았다. 추천 연결만 있거나 법령 이름만
 * 언급한 회사에도 '이 법령이 바뀌었으니 확인하라'고 알린다. 후보는 만들지 않는다 — 후보는 확정 연결에서만 나온다(ADR-0021).
 */

/** 개정 후보 알림(`[법령 개정] 법령명 조항`)과 같은 화면으로 가므로 제목 머리로 가른다 */
export const HEADSUP_TITLE_TAG = '[법령 개정 · 확인 필요]';

/** 본문에 이름을 적는 조문 수 — 나머지는 '외 N곳'. 어느 조문인지 한두 곳은 보여야 확인하러 갈 수 있다 */
export const HEADSUP_NAMED = 3;

/** 한 회사의 대상 — 조문 id 와 눌렀을 때 펼칠 변경 */
export type HeadsUpTarget = {
  /** 바뀐 조항(그 위 조·항 포함)에 추천 연결이 걸린 조문 — 그 추천이 닿는 변경마다 같은 조문의 확정 연결도 닿는 조문은 뺀 것 */
  suggested: string[];
  /** 이 법령을 조 번호 없이 언급한 조문 — 이 판의 변경에 닿는 연결이 걸린 조문은 뺀 것 */
  mentions: string[];
  eventId: string;
};

/**
 * 한 회사가 이 판으로 알림을 받는가, 받으면 무엇을 세는가.
 *
 * - 세는 것은 연결 행이 아니라 조문이다 — 한 조문이 조와 항에 함께 걸려 있어도, 바뀐 조항이 여럿이어도 한 번.
 * - 언급에서 빼는 것은 이 판의 변경에 닿는 연결이 걸린 조문뿐이다. 닿는 추천이 걸린 조문은 추천 쪽에서 이미 셌고(두 번 세지
 *   않는다), 닿는 확정이 걸린 조문은 개정 후보로 간다. 같은 법령의 바뀌지 않은 조항에만 연결이 걸린 조문은 빼지 않는다 — 그 연결은
 *   이 판의 알림 길이 아니라서, 빼면 언급과 그 연결이 한 조문에 있는 회사가 아무 알림도 받지 못한다. 반려한 연결은 연결로 치지
 *   않는다(반려는 그 조항과의 관계를 부정한 것이지 법령을 언급한 사실을 지운 것이 아니다).
 * - 펼칠 변경은 같은 조문의 확정 연결 없이 추천만 닿는 조문이 있는 첫 변경이다. 언급뿐이면 판의 첫 변경(법령 화면 목록의 그 판 맨 위 줄).
 * - 둘 다 0이면 null — 보내지 않는다. 확정 연결만 닿는 회사는 후보 알림으로 끝나고, 추천 쪽에 셀 조문이나 다른 조문의 언급이
 *   있으면 받는다. 추천이 남아 있어도 그 추천이 닿는 변경마다 같은 조문의 확정 연결도 닿으면 받지 않는다(아래).
 */
export function headsUpTarget(args: {
  /** 이 판의 변경 — 법령 화면 목록과 같은 순서 */
  eventIds: string[];
  /** 그 변경들에 연결이 닿는 우리 조문 — 확정·추천(law-link-reach 의 groupImpactArticles 가 센 것) */
  reachedOf: (eventIds: string[]) => { confirmed: Set<string>; suggested: Set<string> };
  /** 이 법령을 언급한 우리 조문 */
  mentionArticleIds: string[];
}): HeadsUpTarget | null {
  const reached = args.reachedOf(args.eventIds);
  // 변경마다, 그 변경에 같은 조문의 확정 연결도 닿으면 그 변경으로는 그 조문의 추천을 세지 않는다(최종 검토 12/21, 대장 D-33).
  // 그 조문은 확정 연결로 이미 그 변경의 영향 범위에 들어 있어, 후보를 만들지는 확정 연결만 걸린 조문과 같은 규칙으로 정해진다 —
  // 동기화가 후보를 만들면 후보 알림이 가고, 건너뛰면(시행 중 본문·시행일이 없거나 폐지됐거나 연혁 표기만 바뀐 변경) 이 판의
  // 알림은 없다. 자동 생성(onlyNew)은 (회사, 변경, 조문)마다 한 번이라, 동기화가 후보를 만든 뒤에는 추천을 확정해도 그 변경으로
  // 새 후보가 없어 '확정해야 후보가 만들어집니다'가 틀린 안내가 된다. 동기화가 건너뛴 조문은 나중에 시행 중이 된 뒤 추천을
  // 확정하면 후보가 생길 수 있다(자동 생성은 후보 행이 있는지만 본다 — 대장 T-250). 다른 변경에 확정 없이 닿으면 그 변경으로
  // 센다. 추천만 걸린 조문은 확정해도 후보가 생기지 않는 경우(본문 없음·연혁만·확정 창 밖)에도 세는데, 이 수정 전부터의 동작이다
  // (T-250). 법령 화면의 '확인 필요' 수(law-link-reach 의 countArticles)는 겹친 조문도 센다 — 확정하면 다음 개정부터 그 연결로 찾는다
  const open = (id: string) => {
    const r = args.reachedOf([id]);
    return [...r.suggested].filter((a) => !r.confirmed.has(a));
  };
  const byEvent = args.eventIds.map((id) => ({ id, open: open(id) }));
  const suggested = [...new Set(byEvent.flatMap((e) => e.open))];
  const mentions = [...new Set(args.mentionArticleIds)].filter((id) => !reached.suggested.has(id) && !reached.confirmed.has(id));
  if (!suggested.length && !mentions.length) return null;
  const first = byEvent.find((e) => e.open.length > 0)?.id;
  return { suggested, mentions, eventId: first ?? args.eventIds[0] };
}

/** 본문 한 줄의 재료 — 조문 수와 앞에서부터 몇 곳의 이름("취업규칙 제12조(휴가)") */
export type HeadsUpSide = { count: number; names: string[] };

function sideLine(lead: string, side: HeadsUpSide): string | null {
  if (!side.count) return null;
  const names = side.names.slice(0, side.count);
  const rest = side.count - names.length;
  return `${lead} ${side.count}곳${names.length ? `: ${names.join(', ')}${rest > 0 ? ` 외 ${rest}곳` : ''}` : ''}`;
}

/**
 * 알림 한 건의 제목·본문·이동 주소. 수가 0인 쪽은 줄째 뺀다. 마지막 줄은 무엇을 해야 후보가 생기는지다 —
 * 추천 연결이 있으면 확정, 언급뿐이면 조항에 연결부터.
 */
export function headsUpNotice(n: {
  lawId: string;
  lawName: string;
  eventId: string;
  /** 판 표기("법률 제21700호, 2026. 5. 26. 공포, 2026. 11. 27. 시행") — 한 법령의 판 둘이 함께 반영되면 이 줄로 가른다. 없으면 빈 문자열 */
  version: string;
  suggested: HeadsUpSide;
  mentions: HeadsUpSide;
}): { title: string; body: string; link: string } {
  const body = [
    n.version || null,
    sideLine('바뀐 조항에 추천 연결이 걸린 우리 조문', n.suggested),
    sideLine('이 법령을 조 번호 없이 언급한 우리 조문', n.mentions),
    n.suggested.count ? '연결을 확정해야 개정 후보가 만들어집니다.' : '법령 조항에 연결하고 확정해야 개정 후보가 만들어집니다.',
  ]
    .filter(Boolean)
    .join('\n');
  // 이동 주소는 개정 후보 알림과 같은 형식이다 — 법령 화면이 `change` 로 그 변경을 펼친다
  return { title: `${HEADSUP_TITLE_TAG} ${n.lawName}`, body, link: `/laws/${n.lawId}?change=${n.eventId}` };
}
