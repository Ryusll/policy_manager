import { Injectable, NotFoundException } from '@nestjs/common';
import { breather } from '../common/breather';
import { PrismaService } from '../common/prisma/prisma.service';
import { evidenceSource, withHeldVersions } from './evidence-version';
import { compileLawDictionary, type KnownAliases, type LawDictionary } from './law-citation-dict';
import { definesAlias, type FoundCitations, findLawCitations } from './law-citation-find';
import { refNodeKey } from './law-citation-refs';
import { type LawArticleIndex, type ResolvedCitation, resolveCitations } from './law-citation-resolve';
import type { ArticleScan, ArticleScanOf, LawMentionFound, ScannedVersion, ScanOptions } from './law-find.types';
import { policyArticleRows } from './policy-articles';
import { scanVersionsOf, type ScanVersion } from './scan-version';
import { detailFills, type DetailFill, fillSuggestDetails, SCAN_LINK_SELECT } from './suggest-detail-fill';

interface ScanRun {
  dict: LawDictionary;
  strict: boolean;
  carry: boolean;
  /** 지금 훑는 조문 앞에서 정해진 줄임말 — `carry` 면 조문을 읽을 때마다 갈아 끼운다 */
  known: KnownAliases;
  /** 조문과 조문 사이에 다른 요청이 끼어들 틈 — 찾기는 요청을 받는 줄기에서 돈다 */
  pause: () => Promise<void>;
  onScanned?: (scan: ArticleScanOf) => void;
}

/** 한 번에 읽는 조문 수 — 규정 전체(T-166)를 훑어도 본문을 한꺼번에 다 들고 있지 않게 */
const CHUNK = 100;
/**
 * 인용한 조 번호가 이보다 많으면 번호로 고르지 않고 인용된 법령의 조항을 모두 읽는다 — 번호를 하나씩 조건에 실으면 DB 가 받는 값의
 * 수 한도(32,767)를 넘는다. 조 번호만 수천 개 늘어놓은 글에서나 닿는다
 */
const CITED_KEYS_MAX = 5_000;

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * 조문 글에서 법령 인용을 찾아 추천 연결과 법령 단위 언급을 쓴다(T-165·T-156, SRS LAW-25).
 *
 * 완전 자동 확정이 아니다 — 찾기는 틀릴 수 있어 연결은 늘 `suggested` 로 남기고 사람이 확정한다(ADR-0021 — 개정 후보는 확정된
 * 연결에서만 나온다). 이미 같은 조합의 연결이 있으면(확정이든 추천이든 반려든) 새로 만들지 않는다 — 사람이 이미 본 조합을 다시
 * 올리지 않는다. 그 조합이 근거가 빈 옛 추천이면 근거만 채운다(T-249, `suggest-detail-fill`).
 *
 * ⚠️ 법령·법령조항은 회사 공용(ADR-0020)이지만 연결과 언급은 회사 데이터다. 읽고 쓰는 곳마다 `tenantId` 를 건다. `Article` 은
 * 자체 tenantId 가 없어 `chapter.policy.tenantId` 로 소유를 확인한다 — 다른 회사의 조문 id 는 없는 것으로 다룬다.
 */
@Injectable()
export class LawFindService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 조문 하나 — 다른 회사의 조문·없는 조문은 404. 같은 규정의 앞 조문에서 정한 줄임말도 이어 준다 — 조문 패널에서 눌러도 규정 전체를
   * 훑을 때와 같은 인용이 나온다(T-166)
   */
  async scanArticle(tenantId: string, articleId: string): Promise<ArticleScan> {
    const dict = await this.dictionary();
    const known = await this.aliasesBefore(tenantId, articleId, dict);
    const [scan] = await this.scanChunk(tenantId, [articleId], { dict, strict: true, carry: false, known, pause: breather() });
    if (!scan) throw new NotFoundException('조문을 찾을 수 없습니다.');
    const { articleId: _articleId, filled: _filled, mentionsWritten: _written, ...result } = scan;
    return result;
  }

  /**
   * 조문 여럿 — 등록 법령 사전을 한 번만 읽는다. 준 순서대로 돌려주고, 이 회사의 조문이 아니거나 그 사이 지워진 조문은 결과에서
   * 빠진다(`strict` 면 지워진 조문에서 404 — 조문 하나를 훑는 길). 조문마다 따로 저장한다 — 중간에 멈춰도 다시 훑으면 이어진다.
   * `carry` 면 준 순서를 한 규정의 조문 순서(처음부터)로 보고 줄임말을 이어 준다 — 다른 규정의 조문을 섞어 주지 않는다
   */
  async scanArticles(tenantId: string, articleIds: string[], opts: ScanOptions = {}): Promise<ArticleScanOf[]> {
    const ids = [...new Set(articleIds)];
    if (!ids.length) return [];
    const run: ScanRun = {
      dict: await this.dictionary(),
      strict: !!opts.strict,
      carry: !!opts.carry,
      known: new Map(),
      pause: breather(),
      onScanned: opts.onScanned,
    };
    const out: ArticleScanOf[] = [];
    for (let i = 0; i < ids.length; i += CHUNK) out.push(...(await this.scanChunk(tenantId, ids.slice(i, i + CHUNK), run)));
    return out;
  }

  /**
   * 같은 규정에서 이 조문보다 앞에 있는 조문들이 정한 줄임말(T-166). 사내 규정은 제2조에서 `근로기준법(이하 "법"이라 한다)` 로 정하고
   * 뒤 조문에서 '법 제60조'라고 쓴다 — 조문 글만 읽으면 그 인용을 놓친다. 정의가 있는 조문만 훑는다(대개 한두 개다). 다른 규정의
   * 줄임말은 읽지 않는다 — 규정마다 '법'이 가리키는 법령이 다르다
   */
  private async aliasesBefore(tenantId: string, articleId: string, dict: LawDictionary): Promise<KnownAliases> {
    const article = await this.prisma.article.findFirst({
      where: { id: articleId, chapter: { policy: { tenantId } } },
      select: { chapter: { select: { policyId: true } } },
    });
    if (!article) return new Map();
    const order = (await policyArticleRows(this.prisma, tenantId, article.chapter.policyId)).map((a) => a.id);
    const before = order.slice(0, Math.max(order.indexOf(articleId), 0));
    let known: KnownAliases = new Map();
    const pause = breather();
    for (let i = 0; i < before.length; i += CHUNK) {
      const chunk = before.slice(i, i + CHUNK);
      const versions = await scanVersionsOf(this.prisma, chunk);
      for (const id of chunk) {
        const content = versions.get(id)?.content;
        if (definesAlias(content)) known = findLawCitations([content], dict, known).aliases;
        await pause();
      }
    }
    return known;
  }

  /** 등록 법령 사전 — 제명과 약칭. 법령은 회사 공용이라 경계가 없다. id 순으로 읽어 같은 이름의 법령이 늘 같은 순서로 나온다 */
  private async dictionary(): Promise<LawDictionary> {
    const laws = await this.prisma.law.findMany({ select: { id: true, lawName: true, shortTitle: true }, orderBy: { id: 'asc' } });
    return compileLawDictionary(laws);
  }

  /**
   * 인용된 조 번호에 해당하는 법령조항 — 법령에서 사라진 조항(T-124)은 읽지 않는다(추천하지 않는다). 인용한 번호만 읽되, 범위
   * 인용('제10조부터 제12조까지')이 있는 법령은 사이 조항을 펴야 해서 조항을 모두 읽는다
   */
  private async lawArticlesOf(found: Iterable<FoundCitations>): Promise<LawArticleIndex> {
    const cited = new Map<string, Set<string>>();
    const whole = new Set<string>();
    for (const f of found) {
      for (const g of f.groups) {
        if (g.target.kind !== 'registered') continue;
        const ranged = g.refs.some((r) => r.rule === 'range');
        for (const { law } of g.target.hits) {
          if (ranged) whole.add(law.id);
          let keys = cited.get(law.id);
          if (!keys) cited.set(law.id, (keys = new Set()));
          for (const r of g.refs) keys.add(refNodeKey(r.ref));
        }
      }
    }
    const index: LawArticleIndex = new Map();
    if (!cited.size) return index;
    let keyCount = 0;
    for (const keys of cited.values()) keyCount += keys.size;
    const all = keyCount > CITED_KEYS_MAX;
    const rows = await this.prisma.lawArticle.findMany({
      where: {
        deletedAt: null,
        OR: [...cited].map(([lawId, keys]) => (all || whole.has(lawId) ? { lawId } : { lawId, nodeKey: { in: [...keys] } })),
      },
      select: { id: true, lawId: true, nodeKey: true },
    });
    for (const r of rows) {
      let slot = index.get(r.lawId);
      if (!slot) index.set(r.lawId, (slot = new Map()));
      slot.set(r.nodeKey, r.id);
    }
    return index;
  }

  private async scanChunk(tenantId: string, ids: string[], run: ScanRun): Promise<ArticleScanOf[]> {
    const articles = await this.prisma.article.findMany({
      where: { id: { in: ids }, chapter: { policy: { tenantId } } },
      select: { id: true, relatedLawNote: true },
    });
    if (!articles.length) return [];
    const owned = articles.map((a) => a.id);
    const [versions, links, oldMentions] = await Promise.all([
      scanVersionsOf(this.prisma, owned),
      this.prisma.lawLink.findMany({ where: { tenantId, articleId: { in: owned } }, select: SCAN_LINK_SELECT }),
      this.prisma.lawMention.findMany({ where: { tenantId, articleId: { in: owned } }, select: { articleId: true, lawId: true, evidenceText: true } }),
    ]);
    // 본문을 먼저, 관련 법령 메모를 그다음에 읽는다 — 같은 인용이 두 곳에 있으면 본문의 문구가 근거가 된다(본문에서 찾은 근거여야
    // 본문이 바뀐 뒤 '근거 문구가 지금 본문에 없음'을 알릴 수 있다). 조문은 준 순서대로 읽는다 — 줄임말을 이어 줄 때 앞 조문의
    // 정의가 뒤 조문에 닿아야 한다
    const notes = new Map(articles.map((a) => [a.id, a.relatedLawNote]));
    const found = new Map<string, FoundCitations>();
    for (const id of ids) {
      if (!notes.has(id)) continue;
      const f = findLawCitations([versions.get(id)?.content, notes.get(id)], run.dict, run.known);
      found.set(id, f);
      if (run.carry) run.known = f.aliases;
      await run.pause();
    }
    const index = await this.lawArticlesOf(found.values());

    const out: ArticleScanOf[] = [];
    for (const articleId of ids) {
      const f = found.get(articleId);
      if (!f) continue;
      const mine = links.filter((l) => l.articleId === articleId);
      const { citations, all, scanned } = resolveCitations(f.groups, index);
      const linked = new Set(mine.map((l) => l.lawArticleId));
      // 넣는 순서를 법령조항 id 순으로 — 같은 조문을 동시에 훑어도 같은 순서로 유일 색인을 잡아 서로 기다리다 멈추지 않는다
      const toCreate = citations.filter((c) => !linked.has(c.lawArticleId)).sort((a, b) => byId(a.lawArticleId, b.lawArticleId));
      // 조 번호 없는 언급은 글에 있는 그대로 쓴다 — 이 조문이 같은 법령의 조 번호를 따로 인용했거나 그 법령에 연결(추천·확정·반려)이
      // 있어도 빼지 않는다. 연결은 그 조항이 바뀔 때만 닿고, 언급은 그 법령의 다른 조항이 바뀔 때 알릴 길이다. 한 조문을 두 번 세지
      // 않는 일은 읽는 쪽이 법령의 판마다 한다(T-240 의 headsUpTarget — 그 판의 변경에 닿는 연결이 걸린 조문만 언급에서 뺀다)
      const mentions = f.mentions.map((m) => ({ lawId: m.law.id, lawName: m.law.lawName, evidenceText: m.evidenceText }));
      const before = oldMentions.filter((m) => m.articleId === articleId);
      const sameMentions = before.length === mentions.length && mentions.every((m) => before.some((b) => b.lawId === m.lawId && b.evidenceText === m.evidenceText));

      // 근거를 채울 옛 추천은 같은 조항의 인용을 모두 보고 고른다 — 옛 찾기는 메모의 인용을, 지금 찾기는 본문의 인용을 먼저 고른다
      const fills = detailFills(mine, all);

      const version = versions.get(articleId);
      let wrote: Written = { created: [], filled: 0, mentionsWritten: 0 };
      if (toCreate.length || fills.length || !sameMentions) {
        try {
          wrote = await this.write(tenantId, articleId, toCreate, sameMentions ? null : mentions, fills);
        } catch (e) {
          // 훑는 사이 조문이 지워졌다 — 여럿을 훑는 길에서는 그 조문만 건너뛴다
          if (e instanceof NotFoundException && !run.strict) continue;
          throw e;
        }
      }
      const scan: ArticleScanOf = { articleId, ...wrote, scanned, scannedVersion: version ? scannedVersionOf(version) : null, mentions, unregistered: f.unregistered };
      out.push(scan);
      run.onScanned?.(scan);
      await run.pause();
    }
    return out;
  }

  /**
   * 한 트랜잭션에 한꺼번에 — 조문과 판들을 잡은 채(T-177) 인용마다 같은 규칙으로 근거 문구의 원천을 고르고, 그 조문의 언급을 지우고
   * 새로 쓴다. 중간에 막혀도 반쪽만 저장되지 않는다. 그 사이 같은 조합이 생겼으면 건너뛴다(`skipDuplicates`) — 조문 잠금은 함께
   * 잡히는 잠금(FOR KEY SHARE)이라 같은 조문을 동시에 훑는 호출을 줄 세우지 못한다. 언급도 법령 id 순으로 넣어 유일 색인에서 서로
   * 기다리다 멈추지 않게 한다. `mentions` 가 null 이면 언급은 그대로다. 옛 추천의 근거는 이 조문의 연결만 id 순으로 잡은 뒤 채운다(T-249)
   * — 잠그는 단계가 하나 늘어 트랜잭션 제한도 한도 하나만큼 늘린다
   */
  private write(tenantId: string, articleId: string, toCreate: ResolvedCitation[], mentions: LawMentionFound[] | null, fills: DetailFill[]): Promise<Written> {
    return withHeldVersions(this.prisma, articleId, async (tx, versions, today) => {
      const created = toCreate.length
        ? await tx.lawLink.createManyAndReturn({
            data: toCreate.map((c) => ({
              tenantId,
              lawArticleId: c.lawArticleId,
              articleId,
              relationType: c.relationType,
              evidenceText: c.evidenceText,
              ...evidenceSource(versions, c.evidenceText, today),
              confidence: c.confidence,
              confirmState: 'suggested' as const,
              suggestSource: 'pattern',
              suggestDetail: { ...c.detail },
            })),
            skipDuplicates: true,
          })
        : [];
      const filled = await fillSuggestDetails(tx, tenantId, articleId, fills);
      let mentionsWritten = 0;
      if (mentions) {
        await tx.lawMention.deleteMany({ where: { tenantId, articleId } });
        if (mentions.length) {
          const rows = [...mentions].sort((a, b) => byId(a.lawId, b.lawId));
          ({ count: mentionsWritten } = await tx.lawMention.createMany({
            data: rows.map((m) => ({ tenantId, articleId, lawId: m.lawId, evidenceText: m.evidenceText })),
            skipDuplicates: true,
          }));
        }
      }
      return { created, filled, mentionsWritten };
    }, { extraLockSteps: fills.length ? 1 : 0 });
  }
}

type Written = Pick<ArticleScanOf, 'created' | 'filled' | 'mentionsWritten'>;

const scannedVersionOf = (v: ScanVersion): ScannedVersion => ({ id: v.id, versionNum: v.versionNum, basis: v.basis });
