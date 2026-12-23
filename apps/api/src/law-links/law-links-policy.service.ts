import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { lockBusyException } from '../common/lock-busy.filter';
import { PrismaService } from '../common/prisma/prisma.service';
import { LockBusyException } from '../common/row-locks';
import { mergeUnregistered, type UnregisteredLaw } from './law-citation-unregistered';
import { LawFindService } from './law-find.service';
import type { ArticleScanOf, WriteTally } from './law-find.types';
import { POLICY_SCAN_MAX_ARTICLES, presentSuggestion, SUGGESTION_MAX_ROWS, type SuggestedLinkRow } from './law-link-bulk-rules';
import { ourLinks } from './our-links';
import { POLICY_ARTICLE_ORDER, policyArticleRows } from './policy-articles';

const SUGGESTION_SELECT = {
  id: true,
  articleId: true,
  lawArticleId: true,
  evidenceText: true,
  relationType: true,
  scope: true,
  confidence: true,
  suggestSource: true,
  suggestDetail: true,
  article: { select: { number: true, branchNumber: true, clauseNumber: true, itemNumber: true, title: true } },
  lawArticle: { select: { label: true, law: { select: { id: true, lawName: true } } } },
} satisfies Prisma.LawLinkSelect;

/** 조문 순서(화면과 같다) → 법령 이름 → 법령 안 조항 순서. 줄 수를 자를 때도 이 순서의 앞부분이 남는다 */
const SUGGESTION_ORDER: Prisma.LawLinkOrderByWithRelationInput[] = [
  ...POLICY_ARTICLE_ORDER.map((order) => ({ article: order })),
  { lawArticle: { law: { lawName: 'asc' } } },
  { lawArticle: { sortOrder: 'asc' } },
  { id: 'asc' },
];

export interface PolicySuggestions {
  suggestions: SuggestedLinkRow[];
  /** 추천이 `SUGGESTION_MAX_ROWS` 줄을 넘어 앞부분만 실었다(규정 전체 찾기에서는 조문 행이 상한을 넘어 앞부분만 훑은 때도) */
  truncated: boolean;
}

/** `POST /law-links/suggest-policy` 의 응답(계약 3절) */
export interface PolicyScanResult extends PolicySuggestions {
  policyId: string;
  /** 훑은 조문 수 */
  articles: number;
  /** 새로 만든 추천 연결 수 */
  created: number;
  /** 찾은 조 단위 인용 수 */
  scanned: number;
  /** 법령 단위 언급이 있는 (조문, 법령) 쌍의 수 */
  mentions: number;
  unregistered: UnregisteredLaw[];
}

const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const errorText = (err: unknown) => (err as Error)?.message ?? String(err);
/** 가져오기 뒤 찾기가 잠긴 조문에서 멈췄을 때 다시 해 보기까지 — 조문을 잡는 요청(저장·승인)은 대개 몇 초 안에 끝난다 */
const RETRY_AFTER_MS = 10_000;

/**
 * 규정 단위 찾기(T-166, SRS LAW-26) — 규정의 조문을 순서대로 훑어 추천 연결을 만들고, 그 규정의 확정 전 추천을 한 목록으로 준다.
 *
 * 찾기와 저장은 조문 하나 찾기와 같은 `LawFindService` 가 한다 — 여기서는 조문을 읽는 순서로 넘기고(앞 조문에서 정한 줄임말이 뒤
 * 조문에 이어진다) 결과를 모은다. 추천까지만 만든다 — 확정은 사람이 한다(ADR-0021).
 *
 * ⚠️ 회사 경계 — 규정이 이 회사 것인지 먼저 확인하고(다른 회사의 규정 id 는 404), 연결은 `ourLinks` 로 읽는다.
 */
@Injectable()
export class LawLinksPolicyService {
  private readonly log = new Logger(LawLinksPolicyService.name);
  private readonly retryAfterMs: number = RETRY_AFTER_MS;

  constructor(
    private readonly prisma: PrismaService,
    private readonly finder: LawFindService,
  ) {}

  private async requireOwnedPolicy(tenantId: string, policyId: string): Promise<void> {
    const policy = await this.prisma.policy.findFirst({ where: { id: policyId, tenantId }, select: { id: true } });
    if (!policy) throw new NotFoundException('규정을 찾을 수 없습니다.');
  }

  /**
   * 규정 전체 찾기. 폐지된 조문도 훑는다 — 조문 행과 그 연결은 남아 있고 조문별 목록에도 보이므로 조문 하나 찾기와 같은 규칙(시행
   * 중인 판이 없으면 최근 판)을 따른다. 조문은 모두 훑고 목록만 `SUGGESTION_MAX_ROWS` 줄에서 자른다 — 뒤쪽 조문의 인용을 훑을 다른
   * 길이 없다. 조문 행이 `POLICY_SCAN_MAX_ARTICLES` 를 넘는 규정만 앞에서부터 그만큼 훑는다. 다른 작업이 조문을 잡고 있으면 409 로
   * 멈춘다 — 그때까지 훑은 조문의 추천은 남고, 다시 누르면 이어진다
   */
  async suggestPolicy(tenantId: string, policyId: string): Promise<PolicyScanResult> {
    await this.requireOwnedPolicy(tenantId, policyId);
    const scan = await this.scan(tenantId, policyId, POLICY_SCAN_MAX_ARTICLES);
    const list = await this.list(tenantId, policyId, scan.order, scan.fresh);
    return {
      policyId,
      articles: scan.articles,
      created: scan.fresh.size,
      scanned: scan.scanned,
      mentions: scan.mentions,
      unregistered: scan.unregistered,
      suggestions: list.suggestions,
      truncated: scan.cut || list.truncated,
    };
  }

  /**
   * 확정 전 추천 목록만 — 다시 훑지 않는다(계약 4절). `truncated` 는 찾기 응답과 같은 뜻이다: 조문 행이 상한을 넘는 규정은 뒤쪽을
   * 훑지 않았으니, 확정 뒤 목록만 다시 받아도 잘림 안내가 사라지면 안 된다
   */
  async suggested(tenantId: string, policyId: string): Promise<PolicySuggestions> {
    await this.requireOwnedPolicy(tenantId, policyId);
    const order = (await policyArticleRows(this.prisma, tenantId, policyId)).map((a) => a.id);
    const list = await this.list(tenantId, policyId, order, new Set());
    return { ...list, truncated: list.truncated || order.length > POLICY_SCAN_MAX_ARTICLES };
  }

  /**
   * 가져오기가 규정을 만든 뒤(T-166) — 같은 찾기를 돌려 추천까지만 만든다. 기다리지 않는다: 가져오기는 이미 저장됐고, 찾기가 늦거나
   * 실패해도 가져오기 응답이 늦어지거나 실패하면 안 된다. 실패는 로그로만 남긴다 — 규정 화면의 '규정 전체 찾기'로 다시 돌릴 수 있다.
   * 응답을 기다리는 사람이 없으니 조문 수를 자르지 않는다. 규정이 여럿이면(일괄 가져오기) 하나씩 차례로 훑는다 — 한꺼번에 돌려 DB 를
   * 붙잡지 않게. 한 규정이 실패해도 나머지는 훑는다. 다른 작업이 조문을 잡고 있어 멈췄으면 잠시 뒤 한 번 더 훑는다 — 다시 눌러 줄
   * 사람이 없다(이미 만든 추천은 다시 만들지 않으니 처음부터 훑어도 된다)
   */
  scanAfterImport(tenantId: string, policyIds: string | string[]): void {
    void (async () => {
      for (const policyId of [policyIds].flat()) {
        const where = `policy ${policyId}, tenant ${tenantId}`;
        try {
          const r = await this.scanWithRetry(tenantId, policyId);
          this.log.log(`가져온 규정의 법령 인용 찾기 — ${where}: 조문 ${r.articles}개, 추천 ${r.fresh.size}건`);
        } catch (err) {
          this.log.error(`가져온 규정의 법령 인용 찾기 실패(가져오기는 저장됐다) — ${where}: ${errorText(err)}`);
        }
      }
      // 여기까지 오는 것은 로그 쓰기가 던진 때뿐이다 — 받는 곳이 없는 거부로 서버가 내려가지 않게 삼킨다
    })().catch(() => undefined);
  }

  /**
   * 규정 하나를 조문 수 상한 없이 끝까지 훑는다 — 가져오기 뒤 찾기와 배포 뒤 일괄 찾기(T-249 CLI)가 같은 규칙·상수를 쓴다. 다른 작업이
   * 조문을 잡고 있어 멈췄으면 `retryAfterMs` 뒤 처음부터 한 번 더 훑는다(이미 만든 추천·채운 근거는 다시 쓰지 않는다). 그 밖의 실패와
   * 두 번째 실패는 그대로 던진다. `holdProcess` 면 기다리는 동안 프로세스를 붙든다 — CLI 에는 그 타이머 말고 붙드는 것이 없을 수 있다.
   * `tally` 를 주면 조문을 저장할 때마다 쓴 수를 더한다 — 첫 시도가 멈추기 전에 쓴 것은 두 번째 시도에서 '이미 있음'으로 건너뛰고, 던지면
   * 돌려줄 값이 없으니 결과만으로는 빠진다
   */
  async scanWithRetry(tenantId: string, policyId: string, o: { holdProcess?: boolean; tally?: WriteTally } = {}) {
    try {
      return { ...(await this.scan(tenantId, policyId, Number.POSITIVE_INFINITY, o.tally)), retried: false };
    } catch (err) {
      // 잠시 뒤면 풀릴 실패만 — 잠금을 기다리다 끝남(명시적 잠금, 쓰기의 암묵적 기다림·교착)과 연결을 못 얻어 시작하지 못함.
      // 그 밖의 실패는 다시 해도 같다
      if (!(err instanceof LockBusyException) && !lockBusyException(err)) throw err;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.retryAfterMs);
        // 서버에서는 이 타이머가 종료를 붙들지 않게 한다
        if (!o.holdProcess) timer.unref();
      });
      return { ...(await this.scan(tenantId, policyId, Number.POSITIVE_INFINITY, o.tally)), retried: true };
    }
  }

  private async scan(tenantId: string, policyId: string, max = Number.POSITIVE_INFINITY, tally?: WriteTally) {
    const order = (await policyArticleRows(this.prisma, tenantId, policyId)).map((a) => a.id);
    const cut = order.length > max;
    const onScanned =
      tally &&
      ((s: ArticleScanOf) => {
        tally.created += s.created.length;
        tally.filled += s.filled;
        tally.mentionsWritten += s.mentionsWritten;
      });
    const scans = await this.finder.scanArticles(tenantId, cut ? order.slice(0, max) : order, onScanned ? { carry: true, onScanned } : { carry: true });
    return {
      order,
      cut,
      articles: scans.length,
      fresh: new Set(scans.flatMap((s) => s.created.map((l) => l.id))),
      scanned: sum(scans.map((s) => s.scanned)),
      mentions: sum(scans.map((s) => s.mentions.length)),
      unregistered: mergeUnregistered(scans.map((s) => s.unregistered)),
    };
  }

  /** 이 규정의 확정 전(suggested) 연결 — 반려·확정은 뺀다. `fresh` 는 이번 호출이 만든 연결 */
  private async list(tenantId: string, policyId: string, order: string[], fresh: Set<string>): Promise<PolicySuggestions> {
    const links = await this.prisma.lawLink.findMany({
      where: ourLinks(tenantId, { confirmState: 'suggested', article: { chapter: { policyId } } }),
      select: SUGGESTION_SELECT,
      orderBy: SUGGESTION_ORDER,
      take: SUGGESTION_MAX_ROWS + 1,
    });
    const orderOf = new Map(order.map((id, i) => [id, i + 1]));
    return {
      suggestions: links.slice(0, SUGGESTION_MAX_ROWS).map((l) => presentSuggestion(l, orderOf.get(l.articleId) ?? order.length + 1, fresh.has(l.id))),
      truncated: links.length > SUGGESTION_MAX_ROWS,
    };
  }
}
