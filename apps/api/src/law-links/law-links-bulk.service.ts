import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { AmendmentCatchupService } from '../amendments/amendment-catchup.service';
import { breather } from '../common/breather';
import { PrismaService } from '../common/prisma/prisma.service';
import { lockLawLinkRows } from '../common/row-locks';
import { compactEvidence } from './evidence-version';
import { type BulkClassified, type BulkSkipped, classifyBulk, evidenceRemains, isExplicit, skippedTotal } from './law-link-bulk-rules';
import { ourLinks } from './our-links';
import { scanVersionsOf } from './scan-version';

/** `POST /law-links/confirm-bulk/preview` 의 응답(계약 5절) */
export interface BulkConfirmPreview {
  /** 확정될 연결 수 — 이 회사의 것이고 추천 상태이며 명시 인용인 것(근거 문구가 지금 글에 남아 있는 것) */
  confirmable: number;
  skipped: number;
  skippedDetail: BulkSkipped;
  /** 확정하면 생길 개정 후보 수 */
  candidates: number;
}

/** `POST /law-links/confirm-bulk` 의 응답(계약 6절) */
export interface BulkConfirmResult {
  confirmed: number;
  skipped: number;
  skippedDetail: BulkSkipped;
  /** 실제로 만든 개정 후보 수 */
  candidates: number;
  /** 개정 후보를 일부라도 만들지 못했다 — 확정은 저장됐고 실패 알림이 남는다 */
  failed: boolean;
}

/**
 * 추천 연결 한꺼번에 확정(T-166, SRS LAW-26).
 *
 * 확정된 연결은 개정 후보의 입력이다(ADR-0021) — 그래서 한꺼번에 확정할 수 있는 것은 명시 인용 추천뿐이고, 화면이 무엇을 보내든
 * 서버가 다시 거른다(`classifyBulk`). 개정 후보는 하나씩 확정할 때와 같은 함수(`afterLinksConfirmed`)가 만든다 — 여러 건을 확정해도
 * 한 번만 불러 알림이 1건이다. 미리 보기는 같은 길을 '쓰지 않고' 지나가며 센다(`forConfirmedLinks` 의 plan). 미리 보기와 확정은 같은
 * 함수(`classify`)로 가른다 — 미리 본 수와 확정되는 수가 다른 기준으로 갈리지 않는다.
 *
 * ⚠️ 회사 경계 — 연결은 `ourLinks` 로만 읽는다. 다른 회사의 연결 id 는 없는 id 와 같이 센다(있는지조차 알리지 않는다).
 */
@Injectable()
export class LawLinksBulkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catchup: AmendmentCatchupService,
  ) {}

  private async classify(tenantId: string, linkIds: string[]): Promise<BulkClassified> {
    const ids = [...new Set(linkIds)];
    const rows = await this.prisma.lawLink.findMany({
      where: ourLinks(tenantId, { id: { in: ids } }),
      select: { id: true, confirmState: true, suggestDetail: true, articleId: true, evidenceText: true },
    });
    const gone = await this.evidenceGone(rows.filter((r) => r.confirmState === 'suggested' && isExplicit(r.suggestDetail)));
    return classifyBulk(
      ids,
      rows.map((r) => ({ id: r.id, confirmState: r.confirmState, suggestDetail: r.suggestDetail, evidenceGone: gone.has(r.id) })),
    );
  }

  /**
   * 근거 문구가 지금 글에서 사라진 추천의 id. 추천은 찾을 때의 글로 만든 것이라, 그 뒤 조문이 개정돼 인용이 빠져도 명시 인용이라는
   * 기록은 그대로 남는다(다시 훑어도 이미 있는 연결은 고쳐 쓰지 않는다). 그런 추천이 사람 눈을 거치지 않고 확정돼 개정 후보의 입력이
   * 되지 않게, 찾기가 지금 읽는 글 — 오늘 시행 중인 판(없으면 가장 최근 판)의 본문과 관련 법령 메모 — 에 근거 문구가 있는지 다시 잰다.
   * 연결은 `ourLinks` 로 읽은 것이라 조문도 이 회사의 것이다
   */
  private async evidenceGone(rows: { id: string; articleId: string; evidenceText: string | null }[]): Promise<Set<string>> {
    const gone = new Set<string>();
    const byArticle = new Map<string, typeof rows>();
    for (const r of rows) byArticle.set(r.articleId, [...(byArticle.get(r.articleId) ?? []), r]);
    if (!byArticle.size) return gone;
    const articleIds = [...byArticle.keys()];
    const [versions, articles] = await Promise.all([
      scanVersionsOf(this.prisma, articleIds),
      this.prisma.article.findMany({ where: { id: { in: articleIds } }, select: { id: true, relatedLawNote: true } }),
    ]);
    const notes = new Map(articles.map((a) => [a.id, a.relatedLawNote]));
    const pause = breather();
    for (const [articleId, links] of byArticle) {
      const texts = [versions.get(articleId)?.content, notes.get(articleId)].flatMap((text) => (text ? [compactEvidence(text)] : []));
      for (const l of links) if (!evidenceRemains(l.evidenceText, texts)) gone.add(l.id);
      await pause();
    }
    return gone;
  }

  /** 아무것도 쓰지 않는다 — 연결·후보·알림 모두 그대로다 */
  async preview(tenantId: string, linkIds: string[]): Promise<BulkConfirmPreview> {
    const { confirmable, skippedDetail } = await this.classify(tenantId, linkIds);
    const plan = await this.catchup.forConfirmedLinks(tenantId, confirmable, { plan: true });
    // 세다가 멈춘 변경이 있으면 틀린 수를 보여 주지 않는다 — 사람이 그 수를 보고 확정을 정한다
    if (plan.failed.length) throw new InternalServerErrorException('확정하면 생길 개정 후보를 세지 못했습니다 — 잠시 뒤 다시 시도하세요.');
    return { confirmable: confirmable.length, skipped: skippedTotal(skippedDetail), skippedDetail, candidates: plan.created };
  }

  /**
   * 확정은 한 트랜잭션이다 — 연결을 id 순으로 잡고, 잡은 뒤에도 추천 상태인 것만 확정으로 바꾼다. 두 사람이 같은 추천을 동시에
   * 확정하면 뒤에 선 쪽은 이미 확정된 것을 보고 건너뛴다(그 사이 반려·삭제된 것도 건너뛴다). 개정 후보는 실제로 바꾼 연결로만, 확정이
   * 저장된 뒤에 한 번 만든다 — 후보를 못 만들어도 확정은 되돌리지 않는다(하나씩 확정과 같다)
   */
  async confirm(tenantId: string, userId: string, linkIds: string[]): Promise<BulkConfirmResult> {
    const { confirmable, skippedDetail: first } = await this.classify(tenantId, linkIds);
    const { confirmed, gone, changed } = confirmable.length
      ? await this.prisma.$transaction(async (tx) => {
          const held = await lockLawLinkRows(tx, confirmable);
          const still = held.filter((l) => l.confirmState === 'suggested').map((l) => l.id);
          if (still.length) {
            // 잡은 행이라 그 사이 바뀌지 않는다 — 그래도 조건을 함께 걸어, 잠금이 빠져도 남이 확정·반려한 연결을 덮어쓰지 않게 한다
            await tx.lawLink.updateMany({
              where: { id: { in: still }, tenantId, confirmState: 'suggested' },
              data: { confirmState: 'confirmed', confirmMethod: 'bulk', confirmedBy: userId, confirmedAt: new Date() },
            });
          }
          return { confirmed: still, gone: confirmable.length - held.length, changed: held.length - still.length };
        })
      : { confirmed: [], gone: 0, changed: 0 };
    // 잡기를 기다리는 사이 지워진 연결은 없는 연결로, 다른 사람이 확정·반려한 연결은 이미 정해진 것으로 센다
    const skippedDetail = { ...first, notFound: first.notFound + gone, notSuggested: first.notSuggested + changed };
    const outcome = confirmed.length ? await this.catchup.afterLinksConfirmed(tenantId, confirmed, userId) : { created: 0, failed: false };
    return { confirmed: confirmed.length, skipped: skippedTotal(skippedDetail), skippedDetail, candidates: outcome.created, failed: outcome.failed };
  }
}
