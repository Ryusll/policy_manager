import { Prisma } from '@prisma/client';
import { asOfState, currentVersionIdsSql } from '../common/as-of';
import { todayDateOnly } from '../common/date-only';
import type { PrismaService } from '../common/prisma/prisma.service';

/**
 * 법령 관계가 읽는 조문의 판 — 목록의 '지금 판'(T-177)과 인용 찾기가 훑는 판(T-156)이 같은 "현재" 규칙(common/as-of)을 쓴다.
 * 현재 판 규칙을 여기에 새로 적지 않는다 — `currentVersionIdsSql` 과 `asOfState` 를 부를 뿐이다.
 */

type Db = Pick<PrismaService, '$queryRaw' | 'articleVersion'>;

export interface VersionText {
  id: string;
  versionNum: number;
  content: string;
}

const VERSION_SELECT = { id: true, articleId: true, versionNum: true, content: true, repealedOn: true } as const;

/**
 * 조문마다 오늘 시행 중인 판 — 규칙은 시점 조회의 "현재"(common/as-of) 하나. 오늘 폐지 상태인 조문은 시행 중인 판이 없다(asOfState).
 * 본문은 근거 문구가 담겼는지 재거나 인용을 찾는 데만 쓰고 응답에 싣지 않는다(T-177)
 */
export async function currentVersionsOf(db: Db, articleIds: string[]): Promise<Map<string, VersionText>> {
  if (!articleIds.length) return new Map();
  const today = todayDateOnly();
  const ids = await db.$queryRaw<{ id: string }[]>(currentVersionIdsSql(articleIds, today));
  const rows = await db.articleVersion.findMany({ where: { id: { in: ids.map((r) => r.id) } }, select: VERSION_SELECT });
  return new Map(
    rows.filter((r) => asOfState(r, today) === 'in_force').map((r) => [r.articleId, { id: r.id, versionNum: r.versionNum, content: r.content }]),
  );
}

/** 조문마다 판 번호가 가장 큰 판의 id — 초안·검토 중인 판도 든다 */
const latestVersionIdsSql = (articleIds: string[]) => Prisma.sql`
  SELECT DISTINCT ON (article_id) id
  FROM article_versions
  WHERE article_id IN (${Prisma.join(articleIds)})
  ORDER BY article_id, version_num DESC`;

export interface ScanVersion extends VersionText {
  /** current = 오늘 시행 중인 판, latest = 시행 중인 판이 없어 가장 최근 판 */
  basis: 'current' | 'latest';
}

/**
 * 인용을 찾을 판(T-156) — 오늘 시행 중인 판. 예전에는 판 번호가 가장 큰 판을 읽어, 아직 승인되지 않은 초안의 인용으로 연결을
 * 추천했다(초안이 반려되면 근거가 사라진다). 시행 중인 판이 없는 조문(새 조문의 초안, 시행 예정뿐인 조문, 폐지된 조문)은 가장 최근
 * 판을 읽고 `basis: 'latest'` 로 알린다. 판이 하나도 없으면 싣지 않는다
 */
export async function scanVersionsOf(db: Db, articleIds: string[]): Promise<Map<string, ScanVersion>> {
  const out = new Map<string, ScanVersion>();
  for (const [articleId, v] of await currentVersionsOf(db, articleIds)) out.set(articleId, { ...v, basis: 'current' });
  const rest = articleIds.filter((id) => !out.has(id));
  if (!rest.length) return out;
  const ids = await db.$queryRaw<{ id: string }[]>(latestVersionIdsSql(rest));
  const rows = await db.articleVersion.findMany({ where: { id: { in: ids.map((r) => r.id) } }, select: VERSION_SELECT });
  for (const r of rows) out.set(r.articleId, { id: r.id, versionNum: r.versionNum, content: r.content, basis: 'latest' });
  return out;
}
