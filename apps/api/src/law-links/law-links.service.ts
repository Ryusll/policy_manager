import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { lockLawLinkRows } from '../common/row-locks';
import { AmendmentCatchupService } from '../amendments/amendment-catchup.service';
import { CreateLawLinkDto, UpdateLawLinkDto } from './law-links.dto';
import { LawFindService } from './law-find.service';
import { ourLinks } from './our-links';
import { EVIDENCE_VERSION_SELECT, evidenceInContent, evidenceSource, evidenceSummary, withHeldVersions } from './evidence-version';
import { currentVersionsOf } from './scan-version';

/**
 * 법령 관계 정보 (T-101).
 *
 * ⚠️ **테넌트별 데이터다.** `LawArticle`은 테넌트 공용(ADR-0020)이라 tenantId 가 없으므로,
 * 법령조항 id 로 시작하는 조회(`byLawArticle`)는 **이 서비스에서** 경계를 걸어야 한다 —
 * `LawArticle` 조회는 어디에도 tenantId 조건이 없다는 걸 잊기 쉽다. 모든 메서드가
 * `LawLink` 쪽 `where`에 tenantId 를 반드시 넣는다. 조문을 먼저 확인하지 않고 연결을 찾는 조회
 * (법령조항별 목록·수정·삭제)는 연결이 가리키는 조문의 실제 소속까지 본다 — `ourLinks`(T-148).
 *
 * `Article` 도 자체 tenantId 가 없다(chapter→policy 로 도달). 새 연결을 만들 때는
 * `comments.service.ts` 와 같은 패턴으로 소유를 확인한다: 존재 여부와 테넌트 소속을
 * 한 쿼리(`article.findFirst({ where: { id, chapter: { policy: { tenantId } } } })`)로
 * 같이 검증한다 — 따로 물으면 그 사이에 검사가 빠지는 코드가 나중에 추가되기 쉽다.
 */
@Injectable()
export class LawLinksService {
  constructor(
    private readonly prisma: PrismaService,
    // 연결이 확정되면 개정 후보를 만든다(T-149) — 만들기·확정으로 바꾸기가 같은 함수(afterLinksConfirmed)를 부른다
    private readonly catchup: AmendmentCatchupService,
    // 본문에서 인용을 찾아 추천하는 일은 따로 둔다(T-165) — 규정 전체 찾기(T-166)가 같은 서비스를 조문마다 부른다
    private readonly finder: LawFindService,
  ) {}

  private async requireOwnedArticle(tenantId: string, articleId: string) {
    const article = await this.prisma.article.findFirst({
      where: { id: articleId, chapter: { policy: { tenantId } } },
      select: { id: true },
    });
    if (!article) throw new NotFoundException('조문을 찾을 수 없습니다.');
    return article;
  }

  private async requireLawArticle(lawArticleId: string) {
    // LawArticle 은 테넌트 공용이라 존재만 확인한다. 소속 확인은 필요 없다.
    const row = await this.prisma.lawArticle.findUnique({
      where: { id: lawArticleId },
      select: { id: true, lawId: true, deletedAt: true },
    });
    if (!row) throw new NotFoundException('법령조항을 찾을 수 없습니다.');
    return row;
  }

  /**
   * 목록에 근거 문구의 원천 판과 조문의 지금 판을 싣는다(T-177). 원천은 요약만(같은 조문의 판일 때만, 시행일은 날짜만), 지금 판은 번호와
   * "근거 문구가 그 본문에 있나"(hasEvidence)를 — 화면은 판 id 가 다르다고 알리지 않고 근거 문구가 지금 본문에 없을 때 알린다. 개정을
   * 승인할 때마다 헛 알림이 뜨지 않고, 원천 초안이 고쳐져 문구가 빠진 채 시행돼도 잡힌다. 재는 것은 본문에서 찾은 근거(evidenceFromBody —
   * 원천 판이 그 뒤 지워졌어도)뿐이다 — 처음부터 본문 밖 문구(메모 인용·직접 쓴 설명)는 늘 "없음"이라 알림이 헛돈다(null)
   */
  private async withEvidence<L extends { articleId: string; evidenceText: string | null; evidenceFromBody: boolean } & Parameters<typeof evidenceSummary>[0]>(
    links: L[],
  ) {
    const current = await currentVersionsOf(this.prisma, [...new Set(links.map((l) => l.articleId))]);
    return links.map((l) => {
      const now = current.get(l.articleId);
      return {
        ...l,
        evidenceVersion: evidenceSummary(l),
        articleCurrentVersion: now
          ? { id: now.id, versionNum: now.versionNum, hasEvidence: l.evidenceFromBody ? evidenceInContent(now.content, l.evidenceText) : null }
          : null,
      };
    });
  }

  /** 이 사내 조문에 걸린 법령조항 목록 — 근거 문구의 원천 판과 조문의 지금 판을 함께 싣는다(T-177) */
  async byArticle(tenantId: string, articleId: string) {
    await this.requireOwnedArticle(tenantId, articleId);
    const links = await this.prisma.lawLink.findMany({
      where: { tenantId, articleId },
      include: {
        lawArticle: { include: { law: { select: { id: true, lawName: true } } } },
        evidenceVersion: EVIDENCE_VERSION_SELECT,
      },
      orderBy: { createdAt: 'desc' },
    });
    return this.withEvidence(links);
  }

  /**
   * 이 법령조항에 걸린 *우리 회사* 조문 목록.
   *
   * ⚠️ `lawArticleId` 만으로 조회하면 테넌트 경계가 없다 — 반드시 `tenantId` 를
   * where 에 함께 건다. 여기서 빠뜨리면 다른 회사가 이 법에 어떻게 대응해 뒀는지가
   * 새어 나간다(회사 기밀).
   */
  async byLawArticle(tenantId: string, lawArticleId: string) {
    await this.requireLawArticle(lawArticleId);
    const links = await this.prisma.lawLink.findMany({
      where: ourLinks(tenantId, { lawArticleId }),
      include: {
        article: { select: { id: true, title: true, number: true, clauseNumber: true, itemNumber: true } },
        evidenceVersion: EVIDENCE_VERSION_SELECT,
      },
      orderBy: { createdAt: 'desc' },
    });
    return this.withEvidence(links);
  }

  /** 수동 생성 — 사람이 직접 만든 연결이므로 바로 확정 상태로 저장한다. 출처는 사람, 확정 방식은 하나씩으로 남긴다(T-166, SRS LAW-26) */
  async create(tenantId: string, userId: string, dto: CreateLawLinkDto) {
    await this.requireOwnedArticle(tenantId, dto.articleId);
    const lawArticle = await this.requireLawArticle(dto.lawArticleId);
    // 법령에서 사라진 조항(T-124)은 걸어 둔 연결만 남겨 둔다 — 새로 걸 대상은 아니다
    if (lawArticle.deletedAt) {
      throw new ConflictException('법령에서 삭제된 조항에는 새로 연결할 수 없습니다.');
    }

    const dup = await this.prisma.lawLink.findUnique({
      where: {
        tenantId_lawArticleId_articleId: {
          tenantId,
          lawArticleId: dto.lawArticleId,
          articleId: dto.articleId,
        },
      },
      select: { id: true },
    });
    if (dup) throw new ConflictException('이미 연결된 조합입니다.');

    // 근거 문구를 본문에 담은 판을 원천으로 남긴다(T-177) — 판 id 는 요청에서 받지 않고, 조문과 판들을 잡은 채 서버가 고른다
    const link = await withHeldVersions(this.prisma, dto.articleId, (tx, versions, today) =>
      tx.lawLink.create({
        data: {
          tenantId,
          lawArticleId: dto.lawArticleId,
          articleId: dto.articleId,
          relationType: dto.relationType,
          scope: dto.scope,
          evidenceText: dto.evidenceText,
          ...evidenceSource(versions, dto.evidenceText, today),
          confirmState: 'confirmed',
          confirmedBy: userId,
          confirmedAt: new Date(),
          suggestSource: 'person',
          confirmMethod: 'single',
        },
      }),
    );
    await this.catchup.afterLinksConfirmed(tenantId, [link.id], userId);
    return link;
  }

  /**
   * 고치기 — 확정·반려·관계 유형·근거 문구. 확정으로 바뀌는지는 **연결 행을 잡은 뒤의 상태**로 가른다(T-166): 잡기 전에 읽은 상태로
   * 가르면 한꺼번에 확정(또는 다른 사람의 확정)과 겹칠 때 양쪽이 모두 '내가 확정했다'고 보고, 확정한 사람·때·방식을 덮어쓰고 개정 후보
   * 만들기를 두 번 부른다(알림 두 건). 뒤에 선 쪽은 이미 확정된 것을 보고 확정 기록을 건드리지 않는다. 연결은 맨 끝 순서로 잡는다
   * (row-locks: 조문 → 판 → 연결) — 근거 문구를 보내면 조문·판을 먼저 잡은 뒤다
   */
  async update(tenantId: string, id: string, userId: string, dto: UpdateLawLinkDto) {
    const existing = await this.prisma.lawLink.findFirst({ where: ourLinks(tenantId, { id }) });
    if (!existing) throw new NotFoundException('연결을 찾을 수 없습니다.');

    const write = async (tx: Prisma.TransactionClient, source: { evidenceVersionId: string | null; evidenceFromBody: boolean } | null) => {
      const [held] = await lockLawLinkRows(tx, [id]);
      // 잡기를 기다리는 사이 지워졌다
      if (!held) throw new NotFoundException('연결을 찾을 수 없습니다.');
      const becomingConfirmed = dto.confirmState === 'confirmed' && held.confirmState !== 'confirmed';
      const saved = await tx.lawLink.update({
        where: { id },
        data: {
          relationType: dto.relationType,
          scope: dto.scope,
          evidenceText: dto.evidenceText,
          ...(source ?? {}),
          confirmState: dto.confirmState,
          // 확정 방식(T-166, SRS LAW-26) — 이 경로는 하나씩 확정이다. 반려하면 비운다(확정 전·반려는 확정 방식이 없다)
          ...(becomingConfirmed ? { confirmedBy: userId, confirmedAt: new Date(), confirmMethod: 'single' } : {}),
          ...(dto.confirmState === 'rejected' ? { confirmMethod: null } : {}),
        },
      });
      return { saved, becomingConfirmed };
    };
    // 근거 문구를 보내지 않으면(확정·반려·관계 유형) 원천은 그대로 — 판을 잡지 않는다.
    // 보내면 원천도 함께 쓴다(T-177) — 바뀌었으면 잡은 판들로 다시 고르고, 같으면 읽어 둔 원천 그대로(그 판이 그 사이 지워졌으면 비운다).
    // 다른 요청이 그 사이 근거 문구를 고쳐도 문구와 원천이 짝으로 남는다(마지막 요청이 둘 다 쓴다)
    const evidenceText = dto.evidenceText;
    const { saved, becomingConfirmed } =
      evidenceText === undefined
        ? await this.prisma.$transaction((tx) => write(tx, null))
        : await withHeldVersions(this.prisma, existing.articleId, (tx, versions, today) =>
            write(
              tx,
              evidenceText !== existing.evidenceText
                ? evidenceSource(versions, evidenceText, today)
                : {
                    evidenceVersionId: versions.some((v) => v.id === existing.evidenceVersionId) ? existing.evidenceVersionId : null,
                    evidenceFromBody: existing.evidenceFromBody,
                  },
            ),
          );
    // 확정으로 바꾼 요청만(T-149) — 이미 확정인 연결의 문구·관계 유형 수정과 반려는 후보를 만들지 않는다
    if (becomingConfirmed) await this.catchup.afterLinksConfirmed(tenantId, [id], userId);
    return saved;
  }

  async remove(tenantId: string, id: string) {
    const existing = await this.prisma.lawLink.findFirst({ where: ourLinks(tenantId, { id }), select: { id: true } });
    if (!existing) throw new NotFoundException('연결을 찾을 수 없습니다.');
    await this.prisma.lawLink.delete({ where: { id } });
    return { ok: true };
  }

  /**
   * 본문에서 법령 인용을 찾아 `suggested` 상태로 연결을 만든다 — 찾기와 저장은 `LawFindService`(T-165·T-156)가 한다.
   * 오늘 시행 중인 판을 읽고, 조 번호 없는 언급은 `law_mentions` 에 쓴다. 자동 확정은 없다(ADR-0021)
   */
  suggest(tenantId: string, articleId: string) {
    return this.finder.scanArticle(tenantId, articleId);
  }
}
