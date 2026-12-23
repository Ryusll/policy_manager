import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AmendmentCatchupService } from '../apps/api/src/amendments/amendment-catchup.service';
import { AmendmentsService } from '../apps/api/src/amendments/amendments.service';
import type { LawChangesService } from '../apps/api/src/law-changes/law-changes.service';
import type { VariablesService } from '../apps/api/src/variables/variables.service';
import type { PrismaService } from '../apps/api/src/common/prisma/prisma.service';
import type { LawFindService } from '../apps/api/src/law-links/law-find.service';
import {
  BULK_CONFIRM_MAX,
  classifyBulk,
  evidenceRemains,
  isExplicit,
  POLICY_SCAN_MAX_ARTICLES,
  presentSuggestion,
  skippedTotal,
  SUGGESTION_MAX_ROWS,
} from '../apps/api/src/law-links/law-link-bulk-rules';
import { LawLinksBulkService } from '../apps/api/src/law-links/law-links-bulk.service';
import { LawLinksPolicyService } from '../apps/api/src/law-links/law-links-policy.service';
import { LawLinksService } from '../apps/api/src/law-links/law-links.service';
import { confirmedLinks, linkTrail, ourLinks } from '../apps/api/src/law-links/our-links';
import { parseDateOnly } from '../apps/api/src/common/date-only';
import { LockBusyException } from '../apps/api/src/common/row-locks';
import { compactEvidence } from '../apps/api/src/law-links/evidence-version';
import { type ArticleTexts, fakeReadDb } from './lawReadKit';

/**
 * 규정 단위 찾기·한꺼번에 확정(T-166, SRS LAW-26) — 거르는 규칙과, 미리 보기·확정이 따라잡기의 같은 길을 부르는 모양.
 * 실제 DB 를 거치는 확인(미리 보기 수 = 실제 생성 수, 알림 1건, 동시 확정)은 통합 시험(law-link-bulk)이 한다.
 */

const EXPLICIT = { rule: 'article', via: 'name', explicit: true };
const ALIAS = { rule: 'article', via: 'alias', explicit: false };

describe('한꺼번에 확정할 수 있는 추천 — 명시 인용뿐', () => {
  it('찾기가 explicit: true 로 적은 것만이다 — 값이 없거나(이 기능 전의 추천) 모양이 다르면 아니다', () => {
    expect(isExplicit(EXPLICIT)).toBe(true);
    expect(isExplicit(ALIAS)).toBe(false);
    expect(isExplicit({ rule: 'list', via: 'name', explicit: false })).toBe(false);
    expect(isExplicit(null)).toBe(false);
    expect(isExplicit(undefined)).toBe(false);
    expect(isExplicit({})).toBe(false);
    expect(isExplicit({ explicit: 'true' })).toBe(false);
    expect(isExplicit({ explicit: 1 })).toBe(false);
    expect(isExplicit([{ explicit: true }])).toBe(false);
    expect(isExplicit('{"explicit":true}')).toBe(false);
  });

  it('요청의 id 를 가른다 — 없는 id(다른 회사 포함)·이미 확정/반려·명시 인용 아님은 건너뛴다', () => {
    const rows = [
      { id: 'ok1', confirmState: 'suggested', suggestDetail: EXPLICIT },
      { id: 'alias', confirmState: 'suggested', suggestDetail: ALIAS },
      { id: 'old', confirmState: 'suggested', suggestDetail: null },
      { id: 'done', confirmState: 'confirmed', suggestDetail: EXPLICIT },
      { id: 'no', confirmState: 'rejected', suggestDetail: EXPLICIT },
      { id: 'ok2', confirmState: 'suggested', suggestDetail: EXPLICIT },
    ];
    const r = classifyBulk(['ok2', 'alias', 'old', 'done', 'no', 'ok1', 'other-tenant', 'missing'], rows);
    expect(r.confirmable).toEqual(['ok2', 'ok1']);
    expect(r.skippedDetail).toEqual({ notExplicit: 2, notSuggested: 2, notFound: 2 });
    expect(skippedTotal(r.skippedDetail)).toBe(6);
  });

  it('같은 id 를 두 번 보내도 한 번만 센다. 이미 확정·반려한 것은 명시 인용이 아니어도 notSuggested 다', () => {
    const rows = [
      { id: 'a', confirmState: 'suggested', suggestDetail: EXPLICIT },
      { id: 'b', confirmState: 'rejected', suggestDetail: ALIAS },
    ];
    const r = classifyBulk(['a', 'a', 'b', 'b', 'x', 'x'], rows);
    expect(r.confirmable).toEqual(['a']);
    expect(r.skippedDetail).toEqual({ notExplicit: 0, notSuggested: 1, notFound: 1 });
  });

  it('상한 — 한 번에 확정 200건, 훑는 조문 3,000행(규정의 조문을 모두 훑는다), 목록 500줄', () => {
    expect([BULK_CONFIRM_MAX, POLICY_SCAN_MAX_ARTICLES, SUGGESTION_MAX_ROWS]).toEqual([200, 3000, 500]);
  });

  it('지금 글에서는 명시 인용이 아닌 추천은 찾을 때 명시 인용이었어도 건너뛴다(notExplicit) — 이미 확정·반려한 것은 그대로 notSuggested', () => {
    const rows = [
      { id: 'kept', confirmState: 'suggested', suggestDetail: EXPLICIT, staleNow: false },
      { id: 'gone', confirmState: 'suggested', suggestDetail: EXPLICIT, staleNow: true },
      { id: 'done-gone', confirmState: 'confirmed', suggestDetail: EXPLICIT, staleNow: true },
      { id: 'unknown', confirmState: 'suggested', suggestDetail: EXPLICIT },
    ];
    const r = classifyBulk(['kept', 'gone', 'done-gone', 'unknown'], rows);
    expect(r.confirmable).toEqual(['kept', 'unknown']);
    expect(r.skippedDetail).toEqual({ notExplicit: 1, notSuggested: 1, notFound: 0 });
  });
});

describe('근거 문구가 지금 글에 남아 있는가 (T-166 검토 반영)', () => {
  const texts = (...raw: string[]) => raw.map(compactEvidence);

  it('공백을 무시하고 포함을 잰다 — 본문이든 관련 법령 메모든 한 곳에 있으면 남아 있다', () => {
    expect(evidenceRemains('근로기준법 제60조에 따라', texts('연차휴가는 근로기준법  제60조에\n따라 준다.'))).toBe(true);
    expect(evidenceRemains('근로기준법 제60조에 따라', texts('법령을 인용하지 않는 문장이다.', '근로기준법 제60조에 따라'))).toBe(true);
    expect(evidenceRemains('근로기준법 제60조에 따라', texts('법령을 인용하지 않는 문장이다.', '상법 제1조'))).toBe(false);
  });

  it('조 번호만 달라져도 사라진 것이다. 읽을 글이 없어도(판·메모 없음) 사라진 것이다', () => {
    expect(evidenceRemains('근로기준법 제60조에 따라', texts('근로기준법 제61조에 따라 준다.'))).toBe(false);
    expect(evidenceRemains('근로기준법 제60조에 따라', [])).toBe(false);
  });

  it('두 글에 걸쳐 이어 붙여야 나오는 문구는 남은 것이 아니다', () => {
    expect(evidenceRemains('근로기준법 제60조', texts('이 조는 근로기준법', '제60조와 무관하다'))).toBe(false);
  });

  it('근거 문구가 없거나 너무 짧아 잴 수 없으면 남아 있지 않은 것으로 본다', () => {
    expect(evidenceRemains(null, texts('근로기준법 제60조'))).toBe(false);
    expect(evidenceRemains('', texts('근로기준법 제60조'))).toBe(false);
    expect(evidenceRemains(' 법 ', texts('근로기준법 제60조'))).toBe(false);
  });
});

describe('추천 목록 한 줄(계약 3절)', () => {
  const link = {
    id: 'l1',
    articleId: 'a1',
    lawArticleId: 'la1',
    evidenceText: '근로기준법 제60조제1항에 따라',
    relationType: 'citation',
    scope: null,
    confidence: 0.9,
    suggestSource: 'pattern',
    suggestDetail: EXPLICIT,
    article: { number: 12, branchNumber: null, clauseNumber: null, itemNumber: null, title: '휴가' },
    lawArticle: { label: '제60조제1항', law: { id: 'law1', lawName: '근로기준법' } },
  };

  it('조문 머리·법령 이름·조항 표기를 화면이 그대로 쓰게 싣고, explicit 을 꺼내 준다', () => {
    expect(presentSuggestion(link, 12, true)).toEqual({
      id: 'l1',
      articleId: 'a1',
      articleLabel: '제12조(휴가)',
      articleOrder: 12,
      lawId: 'law1',
      lawName: '근로기준법',
      lawArticleId: 'la1',
      lawArticleLabel: '제60조제1항',
      evidenceText: '근로기준법 제60조제1항에 따라',
      relationType: 'citation',
      scope: null,
      confidence: 0.9,
      suggestSource: 'pattern',
      suggestDetail: EXPLICIT,
      explicit: true,
      isNew: true,
    });
  });

  it('이 기능 전에 만든 추천(세부 없음)은 explicit 이 false 다. 가지 조·항 행의 머리도 같은 규칙이다', () => {
    const old = presentSuggestion({ ...link, suggestSource: null, suggestDetail: null, article: { number: 3, branchNumber: 2, clauseNumber: 1, itemNumber: null, title: '' } }, 4, false);
    expect(old).toMatchObject({ explicit: false, isNew: false, articleLabel: '제3조의2제1항', suggestDetail: null, suggestSource: null });
  });
});

describe('확정된 연결 조건 — 미리 보기만 추천을 확정된 것으로 본다', () => {
  it('가정이 없으면 확정된 연결뿐이다(쓰는 길)', () => {
    expect(confirmedLinks()).toEqual({ confirmState: 'confirmed' });
    expect(confirmedLinks([])).toEqual({ confirmState: 'confirmed' });
  });

  it('가정한 id 는 추천 상태일 때만 확정으로 본다 — 반려한 연결은 가정해도 들지 않는다', () => {
    expect(confirmedLinks(['l1', 'l2'])).toEqual({ OR: [{ confirmState: 'confirmed' }, { id: { in: ['l1', 'l2'] }, confirmState: 'suggested' }] });
  });

  it('연결의 추천 출처·세부·확정 방식을 근거 기록에 실을 모양으로 꺼낸다', () => {
    expect(linkTrail({ suggestSource: 'pattern', suggestDetail: EXPLICIT, confirmMethod: 'bulk' })).toEqual({ suggestSource: 'pattern', suggestDetail: EXPLICIT, confirmMethod: 'bulk' });
    expect(linkTrail({ suggestSource: null, suggestDetail: null, confirmMethod: null })).toEqual({ suggestSource: null, suggestDetail: null, confirmMethod: null });
  });
});

const EVIDENCE = '근로기준법 제60조에 따라';

interface BulkRow {
  id: string;
  confirmState: string;
  suggestDetail: unknown;
  articleId?: string;
  lawArticleId?: string;
  evidenceText?: string | null;
}

/**
 * 한꺼번에 확정 서비스의 가짜 — `held` 는 잠근 뒤 읽힌 연결(기본: 확정할 수 있는 것 모두가 그 사이 바뀌지 않았다).
 * `texts` 는 조문마다 찾기가 지금 읽는 글(기본: 조문 a1 의 시행 중인 판이 근거 문구를 담고 있다). 연결은 따로 적지 않으면 조문 a1 이
 * 근로기준법 제60조를 인용한 것이다. 글을 읽는 쪽(판·메모·사전·법령조항)은 `lawReadKit` 의 가짜 DB 다
 */
function bulkSetup(input: BulkRow[], held?: { id: string; confirmState: string }[], texts: ArticleTexts = { a1: { current: `연차휴가는 ${EVIDENCE} 준다.` } }) {
  const rows = input.map((r) => ({ articleId: 'a1', lawArticleId: 'labor:60//', evidenceText: EVIDENCE, ...r }));
  const unchanged = rows.filter((r) => r.confirmState === 'suggested' && isExplicit(r.suggestDetail)).map((r) => ({ id: r.id, confirmState: r.confirmState }));
  const tx = {
    // 잠금 도우미는 기다림 한도를 건 뒤(set_config) 잠금 문장을 보낸다 — 문장으로 가른다. 잡으라고 준 id 의 행만 돌려준다
    $queryRaw: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      if (!strings.join('?').includes('FROM law_links')) return Promise.resolve([{ prev: '0' }]);
      const asked = new Set((values[0] as Prisma.Sql).values);
      return Promise.resolve(held ?? unchanged.filter((r) => asked.has(r.id)));
    }),
    $executeRaw: vi.fn(() => Promise.resolve(1)),
    lawLink: { updateMany: vi.fn((_args: { where: unknown; data: Record<string, unknown> }) => Promise.resolve({ count: 0 })) },
  };
  const prisma = {
    ...fakeReadDb({ texts }),
    lawLink: { findMany: vi.fn((_args: { where: unknown; select: Record<string, boolean> }) => Promise.resolve(rows)) },
    $transaction: vi.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const none = { events: 0, articles: 0, created: 0, failed: [] as string[], notifyFailed: false, failedLawIds: [] as string[] };
  const catchup = {
    forConfirmedLinks: vi.fn((_t: string, _ids: string[], _o: unknown) => Promise.resolve(none)),
    afterLinksConfirmed: vi.fn((_t: string, _ids: string[], _by: string) => Promise.resolve({ created: 0, failed: false })),
  };
  const svc = new LawLinksBulkService(prisma as unknown as PrismaService, catchup as unknown as AmendmentCatchupService);
  return { svc, prisma, tx, catchup, none };
}

const ROWS = [
  { id: 'e1', confirmState: 'suggested', suggestDetail: EXPLICIT },
  { id: 'e2', confirmState: 'suggested', suggestDetail: EXPLICIT },
  { id: 'alias', confirmState: 'suggested', suggestDetail: ALIAS },
  { id: 'done', confirmState: 'confirmed', suggestDetail: EXPLICIT },
];
const IDS = ['e1', 'e2', 'alias', 'done', 'other-tenant'];

describe('한꺼번에 확정 미리 보기 — 아무것도 쓰지 않고 따라잡기와 같은 길로 센다', () => {
  it('우리 회사 연결만 읽고(ourLinks), 확정할 수 있는 것만 확정된 것으로 가정해 센다', async () => {
    const { svc, prisma, catchup, none } = bulkSetup(ROWS);
    catchup.forConfirmedLinks.mockResolvedValue({ ...none, events: 2, articles: 2, created: 3 });
    expect(await svc.preview('t1', IDS)).toEqual({ confirmable: 2, skipped: 3, skippedDetail: { notExplicit: 1, notSuggested: 1, notFound: 1 }, candidates: 3 });
    expect(prisma.lawLink.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: ourLinks('t1', { id: { in: IDS } }) }));
    expect(catchup.forConfirmedLinks).toHaveBeenCalledWith('t1', ['e1', 'e2'], { plan: true });
    // 쓰는 길은 하나도 밟지 않는다
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(catchup.afterLinksConfirmed).not.toHaveBeenCalled();
  });

  it('세다가 멈춘 변경이 있으면 틀린 수를 보여 주지 않고 오류로 답한다', async () => {
    const { svc, catchup, none } = bulkSetup(ROWS);
    catchup.forConfirmedLinks.mockResolvedValue({ ...none, created: 1, failed: ['ev1'] });
    await expect(svc.preview('t1', IDS)).rejects.toThrow('확정하면 생길 개정 후보를 세지 못했습니다');
  });
});

describe('한꺼번에 확정 — 명시 인용 추천만, 후보 만들기는 한 번', () => {
  it('확정할 수 있는 것만 잡아 확정으로 바꾸고(방식 bulk·사람·때), 바꾼 연결로 따라잡기를 한 번 부른다', async () => {
    const { svc, tx, catchup } = bulkSetup(ROWS, [
      { id: 'e1', confirmState: 'suggested' },
      { id: 'e2', confirmState: 'suggested' },
    ]);
    catchup.afterLinksConfirmed.mockResolvedValue({ created: 4, failed: false });
    const r = await svc.confirm('t1', 'u1', IDS);
    expect(r).toEqual({ confirmed: 2, skipped: 3, skippedDetail: { notExplicit: 1, notSuggested: 1, notFound: 1 }, candidates: 4, failed: false });
    expect(tx.lawLink.updateMany).toHaveBeenCalledTimes(1);
    const update = tx.lawLink.updateMany.mock.calls[0][0];
    expect(update.where).toEqual({ id: { in: ['e1', 'e2'] }, tenantId: 't1', confirmState: 'suggested' });
    expect(update.data).toMatchObject({ confirmState: 'confirmed', confirmMethod: 'bulk', confirmedBy: 'u1' });
    expect(update.data.confirmedAt).toBeInstanceOf(Date);
    expect(catchup.afterLinksConfirmed).toHaveBeenCalledTimes(1);
    expect(catchup.afterLinksConfirmed).toHaveBeenCalledWith('t1', ['e1', 'e2'], 'u1');
    // 확정 저장이 먼저다 — 후보는 저장된 확정을 읽는다
    expect(tx.lawLink.updateMany.mock.invocationCallOrder[0]).toBeLessThan(catchup.afterLinksConfirmed.mock.invocationCallOrder[0]);
  });

  it('잡는 사이 다른 사람이 확정·반려했거나 지운 연결은 건너뛴다 — 덮어쓰지 않고 따라잡기에도 넘기지 않는다', async () => {
    // e1 은 그 사이 확정됐고, e2 는 지워졌다
    const { svc, tx, catchup } = bulkSetup(ROWS, [{ id: 'e1', confirmState: 'confirmed' }]);
    const r = await svc.confirm('t1', 'u1', ['e1', 'e2']);
    expect(r).toEqual({ confirmed: 0, skipped: 2, skippedDetail: { notExplicit: 0, notSuggested: 1, notFound: 1 }, candidates: 0, failed: false });
    expect(tx.lawLink.updateMany).not.toHaveBeenCalled();
    expect(catchup.afterLinksConfirmed).not.toHaveBeenCalled();
  });

  it('둘 가운데 하나만 아직 추천이면 그것만 확정한다', async () => {
    const { svc, tx, catchup } = bulkSetup(ROWS, [
      { id: 'e1', confirmState: 'rejected' },
      { id: 'e2', confirmState: 'suggested' },
    ]);
    const r = await svc.confirm('t1', 'u1', ['e1', 'e2']);
    expect(r).toMatchObject({ confirmed: 1, skipped: 1, skippedDetail: { notExplicit: 0, notSuggested: 1, notFound: 0 } });
    expect(tx.lawLink.updateMany.mock.calls[0][0].where).toEqual({ id: { in: ['e2'] }, tenantId: 't1', confirmState: 'suggested' });
    expect(catchup.afterLinksConfirmed).toHaveBeenCalledWith('t1', ['e2'], 'u1');
  });

  it('확정할 것이 없으면 트랜잭션도 따라잡기도 없다', async () => {
    const { svc, prisma, catchup } = bulkSetup(ROWS);
    expect(await svc.confirm('t1', 'u1', ['alias', 'done', 'x'])).toEqual({
      confirmed: 0,
      skipped: 3,
      skippedDetail: { notExplicit: 1, notSuggested: 1, notFound: 1 },
      candidates: 0,
      failed: false,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(catchup.afterLinksConfirmed).not.toHaveBeenCalled();
  });

  it('후보를 못 만들어도 확정은 그대로이고 failed 로 알린다', async () => {
    const { svc, catchup } = bulkSetup(ROWS);
    catchup.afterLinksConfirmed.mockResolvedValue({ created: 1, failed: true });
    expect(await svc.confirm('t1', 'u1', ['e1', 'e2'])).toMatchObject({ confirmed: 2, candidates: 1, failed: true });
  });
});

describe('한꺼번에 확정 — 근거 문구가 지금 글에서 사라진 옛 추천 (T-166 검토 반영)', () => {
  // 찾을 때는 명시 인용이었다. 그 뒤 조문이 개정돼 시행 중인 본문에서 인용이 빠졌다
  const STALE = [
    { id: 'kept', confirmState: 'suggested', suggestDetail: EXPLICIT, articleId: 'a1' },
    { id: 'gone', confirmState: 'suggested', suggestDetail: EXPLICIT, articleId: 'a2' },
  ];
  const TEXTS: ArticleTexts = { a1: { current: `연차휴가는 ${EVIDENCE} 준다.` }, a2: { current: '법령을 인용하지 않는 문장이다.' } };

  it('미리 보기 — 사라진 추천은 확정할 수 있는 것으로 세지 않고(notExplicit) 후보 수를 세는 데도 넘기지 않는다', async () => {
    const { svc, catchup } = bulkSetup(STALE, undefined, TEXTS);
    expect(await svc.preview('t1', ['kept', 'gone'])).toMatchObject({ confirmable: 1, skipped: 1, skippedDetail: { notExplicit: 1, notSuggested: 0, notFound: 0 } });
    expect(catchup.forConfirmedLinks).toHaveBeenCalledWith('t1', ['kept'], { plan: true });
  });

  it('확정 — 미리 보기와 같게 가른다: 사라진 추천은 잡지도 확정하지도 않고 따라잡기에 넘기지 않는다', async () => {
    const { svc, tx, catchup } = bulkSetup(STALE, undefined, TEXTS);
    const r = await svc.confirm('t1', 'u1', ['kept', 'gone']);
    expect(r).toMatchObject({ confirmed: 1, skipped: 1, skippedDetail: { notExplicit: 1, notSuggested: 0, notFound: 0 } });
    expect(tx.lawLink.updateMany.mock.calls[0][0].where).toEqual({ id: { in: ['kept'] }, tenantId: 't1', confirmState: 'suggested' });
    expect(catchup.afterLinksConfirmed).toHaveBeenCalledWith('t1', ['kept'], 'u1');
  });

  it('모두 사라졌으면 트랜잭션도 따라잡기도 없다', async () => {
    const { svc, prisma, catchup } = bulkSetup(STALE, undefined, { a1: { current: '바뀐 본문' }, a2: { current: '바뀐 본문' } });
    expect(await svc.confirm('t1', 'u1', ['kept', 'gone'])).toMatchObject({ confirmed: 0, skipped: 2, skippedDetail: { notExplicit: 2, notSuggested: 0, notFound: 0 } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(catchup.afterLinksConfirmed).not.toHaveBeenCalled();
  });

  it('읽는 글은 찾기와 같다 — 시행 중인 판이 없으면 가장 최근 판(가져온 초안), 그리고 관련 법령 메모', async () => {
    const rows = [
      { id: 'draft', confirmState: 'suggested', suggestDetail: EXPLICIT, articleId: 'a1' },
      { id: 'note', confirmState: 'suggested', suggestDetail: EXPLICIT, articleId: 'a2' },
      { id: 'no-text', confirmState: 'suggested', suggestDetail: EXPLICIT, articleId: 'a3' },
      { id: 'old-draft', confirmState: 'suggested', suggestDetail: EXPLICIT, articleId: 'a4' },
    ];
    const { svc } = bulkSetup(rows, undefined, {
      a1: { latest: `초안 — ${EVIDENCE} 준다.` },
      a2: { current: '본문에는 없다.', note: EVIDENCE },
      // a3 은 판도 메모도 없다. a4 는 시행 중인 판에서 빠졌고, 더 최근의 초안에만 있다 — 찾기는 시행 중인 판을 읽는다
      a4: { current: '시행 중인 본문에는 없다.', latest: `초안 — ${EVIDENCE} 준다.` },
    });
    expect(await svc.preview('t1', ['draft', 'note', 'no-text', 'old-draft'])).toMatchObject({ confirmable: 2, skippedDetail: { notExplicit: 2, notSuggested: 0, notFound: 0 } });
  });

  it('잴 것이 없으면(명시 인용 추천이 없다) 판도 조문도 읽지 않는다 — 이미 확정·반려한 것, 명시 인용이 아닌 것은 글을 보지 않는다', async () => {
    const { svc, prisma } = bulkSetup(
      [
        { id: 'alias', confirmState: 'suggested', suggestDetail: ALIAS },
        { id: 'done', confirmState: 'confirmed', suggestDetail: EXPLICIT },
      ],
      undefined,
      {},
    );
    expect(await svc.preview('t1', ['alias', 'done'])).toMatchObject({ confirmable: 0, skippedDetail: { notExplicit: 1, notSuggested: 1, notFound: 0 } });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.articleVersion.findMany).not.toHaveBeenCalled();
    expect(prisma.article.findMany).not.toHaveBeenCalled();
  });
});

describe('한꺼번에 확정 — 근거 문구의 글자는 남았지만 찾기가 지금 그 글을 명시 인용으로 읽지 않는 옛 추천 (T-166 재검토 반영)', () => {
  // 찾을 때는 '근로기준법 제60조'의 명시 인용이었다. 그 뒤 본문이 바뀌었는데 근거 문구의 글자는 여전히 들어 있다
  const CITE = '근로기준법 제60조';
  const DRIFT = [
    { id: 'kept', confirmState: 'suggested', suggestDetail: EXPLICIT, articleId: 'a1', evidenceText: CITE },
    { id: 'branch', confirmState: 'suggested', suggestDetail: EXPLICIT, articleId: 'a2', evidenceText: CITE },
    { id: 'newline', confirmState: 'suggested', suggestDetail: EXPLICIT, articleId: 'a3', evidenceText: CITE },
    { id: 'negated', confirmState: 'suggested', suggestDetail: EXPLICIT, articleId: 'a4', evidenceText: CITE },
  ];
  const TEXTS: ArticleTexts = {
    a1: { current: '연차휴가는  근로기준법 제60조에\n따라 준다.' },
    a2: { current: '연차휴가는 근로기준법 제60조의2에 따라 준다.' },
    a3: { current: '연차휴가는 근로기준법\n제60조에 따라 준다.' },
    a4: { current: '근로기준법 제60조는 적용하지 아니한다.' },
  };
  const IDS = DRIFT.map((r) => r.id);
  const SKIP = { notExplicit: 3, notSuggested: 0, notFound: 0 };

  it('미리 보기 — 다른 조(제60조의2)를 인용하게 된 글, 이름과 조 번호 사이에서 줄이 바뀐 글, 부정문이 된 글의 추천은 세지 않는다', async () => {
    const { svc, prisma, catchup } = bulkSetup(DRIFT, undefined, TEXTS);
    expect(await svc.preview('t1', IDS)).toMatchObject({ confirmable: 1, skipped: 3, skippedDetail: SKIP });
    expect(catchup.forConfirmedLinks).toHaveBeenCalledWith('t1', ['kept'], { plan: true });
    // 어느 법령조항의 추천인지를 함께 읽어야 다시 잴 수 있다
    expect(prisma.lawLink.findMany.mock.calls[0][0].select).toMatchObject({ articleId: true, lawArticleId: true, evidenceText: true });
  });

  it('확정 — 미리 보기와 같게 가른다: 그런 추천은 잡지도 확정하지도 않고 따라잡기에 넘기지 않는다', async () => {
    const { svc, tx, catchup } = bulkSetup(DRIFT, undefined, TEXTS);
    expect(await svc.confirm('t1', 'u1', IDS)).toMatchObject({ confirmed: 1, skipped: 3, skippedDetail: SKIP });
    expect(tx.lawLink.updateMany.mock.calls[0][0].where).toEqual({ id: { in: ['kept'] }, tenantId: 't1', confirmState: 'suggested' });
    expect(catchup.afterLinksConfirmed).toHaveBeenCalledWith('t1', ['kept'], 'u1');
  });

  it('글을 다시 읽는 것은 한꺼번에 확정할 뻔한 추천뿐이다 — 이미 확정한 것, 명시 인용이 아닌 것의 조문은 읽지 않는다', async () => {
    const rows = [
      { id: 'kept', confirmState: 'suggested', suggestDetail: EXPLICIT, articleId: 'a1', evidenceText: CITE },
      { id: 'done', confirmState: 'confirmed', suggestDetail: EXPLICIT, articleId: 'a2', evidenceText: CITE },
      { id: 'alias', confirmState: 'suggested', suggestDetail: ALIAS, articleId: 'a3', evidenceText: CITE },
    ];
    const { svc, prisma } = bulkSetup(rows, undefined, TEXTS);
    expect(await svc.preview('t1', ['kept', 'done', 'alias'])).toMatchObject({ confirmable: 1, skippedDetail: { notExplicit: 1, notSuggested: 1, notFound: 0 } });
    expect(prisma.article.findMany.mock.calls[0][0].where).toMatchObject({ id: { in: ['a1'] } });
  });
});

const d = (s: string) => parseDateOnly(s)!;
const TODAY = d('2026-12-20');

describe('따라잡기의 세기 경로(plan) — 미리 보기가 확정 뒤와 같은 길을 지난다', () => {
  const links = [
    { id: 'l1', articleId: 'a1', lawArticle: { lawId: 'L', nodeKey: '60//' } },
    { id: 'l2', articleId: 'a2', lawArticle: { lawId: 'L', nodeKey: '60/2/' } },
  ];
  const events = [{ id: 'e602', lawId: 'L', nodeKey: '60/2/', lawEffectiveDate: d('2026-12-10') }];
  const none = { events: 0, articles: 0, created: 0, failed: [], notifyFailed: false };

  it('준 연결을 확정된 것으로 가정해 읽고(추천 상태만), 읽힌 연결을 가정 목록으로 넘겨 쓰지 않고 센다', async () => {
    const prisma = { lawLink: { findMany: vi.fn(() => Promise.resolve(links)) }, lawChangeEvent: { findMany: vi.fn(() => Promise.resolve(events)) } };
    const svc = new AmendmentCatchupService(prisma as unknown as PrismaService, {} as AmendmentsService);
    const generate = vi.spyOn(svc, 'generate').mockResolvedValue(none);
    await svc.forConfirmedLinks('t1', ['l1', 'l2', 'gone'], { today: TODAY, plan: true });
    expect(prisma.lawLink.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: ourLinks('t1', { id: { in: ['l1', 'l2', 'gone'] }, ...confirmedLinks(['l1', 'l2', 'gone']) }) }),
    );
    expect(generate).toHaveBeenCalledWith('t1', [{ eventId: 'e602', articleIds: ['a1', 'a2'], linkIds: ['l1', 'l2'] }], {
      origin: 'link_confirm',
      confirmedBy: undefined,
      plan: true,
      assumeConfirmed: ['l1', 'l2'],
    });
  });

  it('확정 뒤의 길(plan 없음)은 확정된 연결만 읽고 가정을 넘기지 않는다', async () => {
    const prisma = { lawLink: { findMany: vi.fn(() => Promise.resolve(links)) }, lawChangeEvent: { findMany: vi.fn(() => Promise.resolve(events)) } };
    const svc = new AmendmentCatchupService(prisma as unknown as PrismaService, {} as AmendmentsService);
    const generate = vi.spyOn(svc, 'generate').mockResolvedValue(none);
    await svc.forConfirmedLinks('t1', ['l1', 'l2'], { today: TODAY, confirmedBy: 'u1' });
    expect(prisma.lawLink.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: ourLinks('t1', { id: { in: ['l1', 'l2'] }, confirmState: 'confirmed' }) }));
    const opts = generate.mock.calls[0][2];
    expect(opts).toEqual({ origin: 'link_confirm', confirmedBy: 'u1' });
    expect('plan' in opts).toBe(false);
    expect('assumeConfirmed' in opts).toBe(false);
  });

  const fakeAmendments = (planned: string[]) => ({
    generateForEvent: vi.fn((_t: string, _e: string, opts: { plan?: boolean }) =>
      Promise.resolve(opts.plan ? { created: [], planned } : { created: planned.map((articleId) => ({ id: `c-${articleId}`, articleId })) }),
    ),
  });
  const notifyPrisma = () => ({
    user: { findMany: vi.fn(() => Promise.resolve([{ id: 'admin' }])) },
    userNotification: { createMany: vi.fn(({ data }: { data: unknown[] }) => Promise.resolve({ count: data.length })) },
  });

  it('세기는 가정 목록을 후보 생성 함수에 넘기고 알림을 쓰지 않는다', async () => {
    const prisma = notifyPrisma();
    const amendments = fakeAmendments(['a1', 'a2']);
    const svc = new AmendmentCatchupService(prisma as unknown as PrismaService, amendments as unknown as AmendmentsService);
    const r = await svc.generate('t1', [{ eventId: 'e1', articleIds: ['a1', 'a2'], linkIds: ['l1'] }], { origin: 'link_confirm', plan: true, assumeConfirmed: ['l1'] });
    expect(r).toEqual({ events: 1, articles: 2, created: 2, failed: [], notifyFailed: false });
    expect(amendments.generateForEvent).toHaveBeenCalledWith('t1', 'e1', {
      userId: null,
      onlyNew: true,
      articleIds: ['a1', 'a2'],
      origin: 'link_confirm',
      plan: true,
      trace: { confirmedLinkIds: ['l1'] },
      assumeConfirmed: ['l1'],
    });
    expect(prisma.userNotification.createMany).not.toHaveBeenCalled();
  });

  it('쓰는 길에서는 가정 목록을 받아도 넘기지 않는다 — 추천 연결로 후보를 만들지 않는다(ADR-0021)', async () => {
    const amendments = fakeAmendments(['a1']);
    const svc = new AmendmentCatchupService(notifyPrisma() as unknown as PrismaService, amendments as unknown as AmendmentsService);
    await svc.generate('t1', [{ eventId: 'e1', articleIds: ['a1'] }], { origin: 'link_confirm', assumeConfirmed: ['l1'] });
    expect('assumeConfirmed' in amendments.generateForEvent.mock.calls[0][2]).toBe(false);
  });
});

describe('후보 생성 함수는 세기(plan)일 때만 가정한 연결을 영향 판정에 넘긴다', () => {
  const event = {
    id: 'ev1',
    lawId: 'L',
    lawArticleId: 'la1',
    nodeKey: '60//',
    changeType: 'amended',
    beforeContent: '① 사용자는 15일의 유급휴가를 주어야 한다.',
    afterContent: '① 사용자는 16일의 유급휴가를 주어야 한다.',
    beforeVersionKey: 'v1:a',
    afterVersionKey: 'v1:b',
    promulgatedDate: null,
    lawEffectiveDate: d('2026-12-10'),
    effectiveInfo: null,
    law: { lawName: '근로기준법' },
    lawArticle: { label: '제60조' },
  };
  const setup = () => {
    const prisma = { lawChangeEvent: { findUnique: vi.fn(() => Promise.resolve(event)) }, $transaction: vi.fn() };
    const lawChanges = { referenceDate: vi.fn(() => d('2026-12-20')), impactedArticles: vi.fn((..._args: unknown[]) => Promise.resolve([])) };
    const svc = new AmendmentsService(prisma as unknown as PrismaService, lawChanges as unknown as LawChangesService, {} as VariablesService);
    return { svc, prisma, lawChanges };
  };

  it('세기 — 가정한 연결 id 를 넘기고 아무것도 쓰지 않는다', async () => {
    const { svc, prisma, lawChanges } = setup();
    const r = await svc.generateForEvent('t1', 'ev1', { userId: null, plan: true, articleIds: ['a1'], assumeConfirmed: ['l1', 'l2'] });
    expect(lawChanges.impactedArticles).toHaveBeenCalledWith('t1', 'la1', d('2026-12-20'), ['l1', 'l2']);
    expect(r.planned).toEqual([]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('만들기 — 가정을 받아도 영향 판정에 넘기지 않는다(확정된 연결만 읽는다)', async () => {
    const { svc, lawChanges } = setup();
    await svc.generateForEvent('t1', 'ev1', { userId: null, articleIds: ['a1'], assumeConfirmed: ['l1', 'l2'] });
    expect(lawChanges.impactedArticles).toHaveBeenCalledWith('t1', 'la1', d('2026-12-20'), undefined);
  });
});

describe('연결 확정 뒤 — 만든 후보 수와 실패 여부를 돌려준다', () => {
  const setup = () => {
    const prisma = {
      user: { findMany: vi.fn(() => Promise.resolve([{ id: 'admin' }])) },
      userNotification: { createMany: vi.fn(({ data }: { data: unknown[] }) => Promise.resolve({ count: data.length })) },
      law: { findMany: vi.fn(() => Promise.resolve([{ lawName: '확정시험법' }])) },
    };
    return { svc: new AmendmentCatchupService(prisma as unknown as PrismaService, {} as AmendmentsService), prisma };
  };
  const ok = { events: 2, articles: 3, created: 3, failed: [] as string[], notifyFailed: false, failedLawIds: [] as string[] };

  it('다 만들었으면 만든 수와 failed: false', async () => {
    const { svc } = setup();
    vi.spyOn(svc, 'forConfirmedLinks').mockResolvedValue(ok);
    expect(await svc.afterLinksConfirmed('t1', ['l1', 'l2'], 'u1')).toEqual({ created: 3, failed: false });
  });

  it('일부 변경을 못 만들면 만든 수와 failed: true — 실패 알림은 그대로 남긴다', async () => {
    const { svc, prisma } = setup();
    vi.spyOn(svc, 'forConfirmedLinks').mockResolvedValue({ ...ok, created: 1, failed: ['e2'], failedLawIds: ['L1'] });
    expect(await svc.afterLinksConfirmed('t1', ['l1', 'l2'], 'u1')).toEqual({ created: 1, failed: true });
    expect(prisma.userNotification.createMany).toHaveBeenCalledTimes(1);
  });

  it('통째로 실패하면 0건과 failed: true — 던지지 않는다', async () => {
    const { svc } = setup();
    vi.spyOn(svc, 'forConfirmedLinks').mockRejectedValue(new Error('db down'));
    expect(await svc.afterLinksConfirmed('t1', ['l1'], 'u1')).toEqual({ created: 0, failed: true });
  });

  it('후보는 만들었는데 묶음 알림만 못 썼으면 실패로 치지 않는다(후보는 있다)', async () => {
    const { svc } = setup();
    vi.spyOn(svc, 'forConfirmedLinks').mockResolvedValue({ ...ok, notifyFailed: true });
    expect(await svc.afterLinksConfirmed('t1', ['l1'], 'u1')).toEqual({ created: 3, failed: false });
  });
});

describe('하나씩 확정·반려가 남기는 확정 방식', () => {
  type State = 'suggested' | 'confirmed' | 'rejected';
  /** `read` 는 잠그기 전에 읽힌 상태, `held` 는 연결 행을 잡은 뒤의 상태(기본: 그 사이 바뀌지 않았다, null 이면 그 사이 지워졌다) */
  const setup = (read: State, held: State | null = read) => {
    const existing = { id: 'link-1', tenantId: 't1', articleId: 'a1', lawArticleId: 'la1', confirmState: read, evidenceText: null, evidenceVersionId: null, evidenceFromBody: false };
    const tx = {
      // 잠금 도우미는 기다림 한도를 건 뒤(set_config) 잠금 문장을 보낸다 — 문장으로 가른다
      $queryRaw: vi.fn((strings: TemplateStringsArray) =>
        Promise.resolve(strings.join('?').includes('FROM law_links') ? (held ? [{ id: 'link-1', confirmState: held }] : []) : [{ prev: '0' }]),
      ),
      $executeRaw: vi.fn(() => Promise.resolve(1)),
      lawLink: {
        update: vi.fn(({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Promise.resolve({ ...existing, ...data, id: where.id })),
      },
    };
    const prisma = {
      lawLink: { findFirst: vi.fn(() => Promise.resolve(existing)), update: vi.fn() },
      $transaction: vi.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const catchup = { afterLinksConfirmed: vi.fn((_t: string, _ids: string[], _by: string) => Promise.resolve({ created: 0, failed: false })) };
    const svc = new LawLinksService(prisma as unknown as PrismaService, catchup as unknown as AmendmentCatchupService, {} as LawFindService);
    const data = () => tx.lawLink.update.mock.calls[0][0].data;
    const lockCall = () => tx.$queryRaw.mock.calls.findIndex(([strings]) => strings.join('?').includes('FROM law_links'));
    return { svc, data, tx, prisma, catchup, lockCall };
  };

  it('추천을 확정하면 single 과 확정한 사람·때를 적는다', async () => {
    const { svc, data, catchup } = setup('suggested');
    await svc.update('t1', 'link-1', 'u1', { confirmState: 'confirmed' });
    expect(data()).toMatchObject({ confirmState: 'confirmed', confirmMethod: 'single', confirmedBy: 'u1' });
    expect(data().confirmedAt).toBeInstanceOf(Date);
    expect(catchup.afterLinksConfirmed).toHaveBeenCalledTimes(1);
    expect(catchup.afterLinksConfirmed).toHaveBeenCalledWith('t1', ['link-1'], 'u1');
  });

  it('연결 행을 잡은 뒤의 상태로 가른다 — 읽을 때는 추천이었어도 잡고 보니 이미 확정이면 확정 기록을 덮지 않고 후보도 만들지 않는다 (T-166 검토 반영)', async () => {
    // 한꺼번에 확정(또는 다른 사람의 확정)이 먼저 끝났다 — 이 요청이 읽은 상태는 낡았다
    const { svc, data, tx, prisma, catchup, lockCall } = setup('suggested', 'confirmed');
    await svc.update('t1', 'link-1', 'u1', { confirmState: 'confirmed' });
    expect(data()).toMatchObject({ confirmState: 'confirmed' });
    for (const key of ['confirmedBy', 'confirmedAt', 'confirmMethod']) expect(key in data(), key).toBe(false);
    expect(catchup.afterLinksConfirmed).not.toHaveBeenCalled();
    // 잡은 뒤에 쓴다 — 같은 트랜잭션 안에서, 잠금 문장이 쓰기보다 먼저다
    expect(prisma.lawLink.update).not.toHaveBeenCalled();
    expect(lockCall()).toBeGreaterThanOrEqual(0);
    expect(tx.$queryRaw.mock.invocationCallOrder[lockCall()]).toBeLessThan(tx.lawLink.update.mock.invocationCallOrder[0]);
  });

  it('읽을 때는 확정이었어도 잡고 보니 반려돼 있으면(그 사이 반려) 이 요청이 확정한 것이다 — 확정 기록을 쓰고 후보를 만든다', async () => {
    const { svc, data, catchup } = setup('confirmed', 'rejected');
    await svc.update('t1', 'link-1', 'u1', { confirmState: 'confirmed' });
    expect(data()).toMatchObject({ confirmState: 'confirmed', confirmMethod: 'single', confirmedBy: 'u1' });
    expect(catchup.afterLinksConfirmed).toHaveBeenCalledWith('t1', ['link-1'], 'u1');
  });

  it('잡기를 기다리는 사이 지워진 연결은 404 — 쓰지 않고 후보도 만들지 않는다', async () => {
    const { svc, tx, catchup } = setup('suggested', null);
    await expect(svc.update('t1', 'link-1', 'u1', { confirmState: 'confirmed' })).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.lawLink.update).not.toHaveBeenCalled();
    expect(catchup.afterLinksConfirmed).not.toHaveBeenCalled();
  });

  it('반려하면 확정 방식을 비운다 — 한꺼번에 확정했던 연결을 반려해도 남지 않는다', async () => {
    const { svc, data, catchup } = setup('confirmed');
    await svc.update('t1', 'link-1', 'u1', { confirmState: 'rejected' });
    expect(data()).toMatchObject({ confirmState: 'rejected', confirmMethod: null });
    expect('confirmedBy' in data()).toBe(false);
    expect(catchup.afterLinksConfirmed).not.toHaveBeenCalled();
  });

  it('이미 확정인 연결의 관계 유형·적용 범위만 고치면 확정 방식을 건드리지 않는다(한꺼번에 확정한 기록이 남는다)', async () => {
    const { svc, data, tx, catchup } = setup('confirmed');
    await svc.update('t1', 'link-1', 'u1', { relationType: 'application', scope: '정규직에 한함' });
    expect('confirmMethod' in data()).toBe(false);
    await svc.update('t1', 'link-1', 'u1', { confirmState: 'confirmed' });
    expect('confirmMethod' in tx.lawLink.update.mock.calls[1][0].data).toBe(false);
    expect(catchup.afterLinksConfirmed).not.toHaveBeenCalled();
  });
});

describe('규정 단위 찾기 — 조문을 읽는 순서로 훑고 확정 전 추천을 한 목록으로', () => {
  const article = (id: string, number: number) => ({ id, number, branchNumber: null, clauseNumber: null, itemNumber: null, title: `제목${number}` });
  const scanOf = (articleId: string, created: string[], o: { scanned?: number; mentions?: number; unregistered?: { name: string; count: number }[] } = {}) => ({
    articleId,
    created: created.map((id) => ({ id })),
    scanned: o.scanned ?? created.length,
    scannedVersion: null,
    mentions: Array.from({ length: o.mentions ?? 0 }, (_, i) => ({ lawId: `m${i}`, lawName: '법', evidenceText: '' })),
    unregistered: o.unregistered ?? [],
  });
  const linkRow = (id: string, articleId: string, number: number, detail: unknown = EXPLICIT) => ({
    id,
    articleId,
    lawArticleId: `la-${id}`,
    evidenceText: '근로기준법 제60조',
    relationType: 'citation',
    scope: null,
    confidence: 0.9,
    suggestSource: 'pattern',
    suggestDetail: detail,
    article: { number, branchNumber: null, clauseNumber: null, itemNumber: null, title: `제목${number}` },
    lawArticle: { label: '제60조', law: { id: 'law1', lawName: '근로기준법' } },
  });

  function setup(o: { owned?: boolean; articles?: ReturnType<typeof article>[]; links?: ReturnType<typeof linkRow>[]; scans?: ReturnType<typeof scanOf>[] } = {}) {
    const prisma = {
      policy: { findFirst: vi.fn((_args: { where: unknown }) => Promise.resolve(o.owned === false ? null : { id: 'p1' })) },
      article: { findMany: vi.fn((_args: { where: unknown }) => Promise.resolve(o.articles ?? [])) },
      lawLink: { findMany: vi.fn((_args: { where: unknown; take: number }) => Promise.resolve(o.links ?? [])) },
    };
    const finder = { scanArticles: vi.fn((_t: string, _ids: string[], _opts: unknown) => Promise.resolve(o.scans ?? [])) };
    const svc = new LawLinksPolicyService(prisma as unknown as PrismaService, finder as unknown as LawFindService);
    return { svc, prisma, finder };
  }

  it('다른 회사의 규정(없는 규정)은 404 — 아무것도 훑지 않는다', async () => {
    const { svc, prisma, finder } = setup({ owned: false });
    await expect(svc.suggestPolicy('t1', 'p-other')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.suggested('t1', 'p-other')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.policy.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'p-other', tenantId: 't1' } }));
    expect(finder.scanArticles).not.toHaveBeenCalled();
    expect(prisma.lawLink.findMany).not.toHaveBeenCalled();
  });

  it('조문을 규정 순서대로 넘겨 줄임말을 이어 주게 하고(carry), 결과를 모아 계약 3절 모양으로 준다', async () => {
    const { svc, prisma, finder } = setup({
      articles: [article('a1', 1), article('a2', 2), article('a3', 3)],
      scans: [
        scanOf('a1', [], { scanned: 0, mentions: 1 }),
        scanOf('a2', ['new1', 'new2'], { scanned: 3, unregistered: [{ name: '상법', count: 1 }] }),
        scanOf('a3', [], { scanned: 1, mentions: 2, unregistered: [{ name: '상법', count: 2 }, { name: '민법', count: 1 }] }),
      ],
      links: [linkRow('new1', 'a2', 2), linkRow('old', 'a2', 2, ALIAS), linkRow('new2', 'a2', 2), linkRow('old3', 'a3', 3, null)],
    });
    const r = await svc.suggestPolicy('t1', 'p1');
    expect(finder.scanArticles).toHaveBeenCalledWith('t1', ['a1', 'a2', 'a3'], { carry: true });
    expect(prisma.article.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { chapter: { policyId: 'p1', policy: { tenantId: 't1' } } } }));
    expect(prisma.lawLink.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: ourLinks('t1', { confirmState: 'suggested', article: { chapter: { policyId: 'p1' } } }), take: SUGGESTION_MAX_ROWS + 1 }),
    );
    expect(r).toMatchObject({
      policyId: 'p1',
      articles: 3,
      created: 2,
      scanned: 4,
      mentions: 3,
      unregistered: [
        { name: '상법', count: 3 },
        { name: '민법', count: 1 },
      ],
      truncated: false,
    });
    expect(r.suggestions.map((s) => [s.id, s.articleOrder, s.articleLabel, s.isNew, s.explicit])).toEqual([
      ['new1', 2, '제2조(제목2)', true, true],
      ['old', 2, '제2조(제목2)', false, false],
      ['new2', 2, '제2조(제목2)', true, true],
      ['old3', 3, '제3조(제목3)', false, false],
    ]);
  });

  it('조문 행이 300개를 넘어도 모두 훑는다 — 301번째 조문도 넘기고 truncated 가 아니다 (T-166 검토 반영)', async () => {
    const many = Array.from({ length: 301 }, (_, i) => article(`a${i}`, i + 1));
    const { svc, finder } = setup({ articles: many });
    const r = await svc.suggestPolicy('t1', 'p1');
    expect(finder.scanArticles.mock.calls[0][1]).toHaveLength(301);
    expect(finder.scanArticles.mock.calls[0][1][300]).toBe('a300');
    expect(r.truncated).toBe(false);
  });

  it('조문 행이 상한(3,000)을 넘는 규정만 앞에서부터 상한만큼 훑고 truncated 로 알린다', async () => {
    const many = Array.from({ length: POLICY_SCAN_MAX_ARTICLES + 1 }, (_, i) => article(`a${i}`, i + 1));
    const { svc, finder } = setup({ articles: many });
    const r = await svc.suggestPolicy('t1', 'p1');
    expect(finder.scanArticles.mock.calls[0][1]).toHaveLength(POLICY_SCAN_MAX_ARTICLES);
    expect(finder.scanArticles.mock.calls[0][1][0]).toBe('a0');
    expect(r.truncated).toBe(true);
    const exact = setup({ articles: many.slice(0, POLICY_SCAN_MAX_ARTICLES) });
    expect((await exact.svc.suggestPolicy('t1', 'p1')).truncated).toBe(false);
  });

  it('확정 전 목록만 받을 때도 truncated 는 찾기 응답과 같은 뜻 — 조문 행이 상한을 넘으면 추천이 적어도 참 (통합 반영)', async () => {
    const many = Array.from({ length: POLICY_SCAN_MAX_ARTICLES + 1 }, (_, i) => article(`a${i}`, i + 1));
    const { svc, finder } = setup({ articles: many, links: [linkRow('l1', 'a1', 2)] });
    const r = await svc.suggested('t1', 'p1');
    expect(finder.scanArticles).not.toHaveBeenCalled();
    expect(r.suggestions).toHaveLength(1);
    expect(r.truncated).toBe(true);
    const exact = setup({ articles: many.slice(0, POLICY_SCAN_MAX_ARTICLES), links: [linkRow('l1', 'a1', 2)] });
    expect((await exact.svc.suggested('t1', 'p1')).truncated).toBe(false);
  });

  it('추천이 상한을 넘으면 상한만큼만 싣고 truncated 로 알린다', async () => {
    const links = Array.from({ length: SUGGESTION_MAX_ROWS + 1 }, (_, i) => linkRow(`l${i}`, 'a1', 1));
    const { svc } = setup({ articles: [article('a1', 1)], links });
    const r = await svc.suggestPolicy('t1', 'p1');
    expect(r.suggestions).toHaveLength(SUGGESTION_MAX_ROWS);
    expect(r.truncated).toBe(true);
    const listed = await svc.suggested('t1', 'p1');
    expect(listed.suggestions).toHaveLength(SUGGESTION_MAX_ROWS);
    expect(listed.truncated).toBe(true);
  });

  it('목록만 볼 때는 다시 훑지 않고 isNew 가 늘 false 다', async () => {
    const { svc, finder } = setup({ articles: [article('a1', 1)], links: [linkRow('l1', 'a1', 1)] });
    const r = await svc.suggested('t1', 'p1');
    expect(finder.scanArticles).not.toHaveBeenCalled();
    expect(r).toEqual({ suggestions: [expect.objectContaining({ id: 'l1', isNew: false, articleOrder: 1 })], truncated: false });
  });

  it('가져오기 뒤 찾기는 기다리지 않고, 실패해도 던지지 않는다 — 조문 수를 자르지 않고 순서대로 넘긴다', async () => {
    const many = Array.from({ length: POLICY_SCAN_MAX_ARTICLES + 5 }, (_, i) => article(`a${i}`, i + 1));
    const { svc, finder } = setup({ articles: many });
    finder.scanArticles.mockImplementation(() => Promise.reject(new Error('find down')));
    const error = vi.spyOn((svc as unknown as { log: { error: (m: string) => void } }).log, 'error').mockImplementation(() => undefined);
    expect(svc.scanAfterImport('t1', 'p1')).toBeUndefined();
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect(error.mock.calls[0][0]).toContain('가져온 규정의 법령 인용 찾기 실패');
    expect(finder.scanArticles.mock.calls[0][1]).toHaveLength(POLICY_SCAN_MAX_ARTICLES + 5);
    expect(finder.scanArticles.mock.calls[0][2]).toEqual({ carry: true });
    // 잠금 다툼이 아닌 실패는 다시 해도 같다 — 한 번만 훑는다
    expect(finder.scanArticles).toHaveBeenCalledTimes(1);
  });

  describe('가져오기 뒤 찾기가 잠긴 조문에서 멈추면 잠시 뒤 한 번 더 훑는다 (T-166 검토 반영)', () => {
    const quiet = (svc: LawLinksPolicyService) => {
      const log = (svc as unknown as { log: { error: (m: string) => void; log: (m: string) => void } }).log;
      (svc as unknown as { retryAfterMs: number }).retryAfterMs = 5;
      return { error: vi.spyOn(log, 'error').mockImplementation(() => undefined), done: vi.spyOn(log, 'log').mockImplementation(() => undefined) };
    };
    const busy = [
      ['잠금 도우미의 409', () => new LockBusyException('article', 3000)],
      ['쓰기의 암묵적 기다림(lock timeout)', () => new Prisma.PrismaClientKnownRequestError('canceling statement due to lock timeout', { code: 'P2010', clientVersion: 'test', meta: { code: '55P03' } })],
      ['교착', () => new Prisma.PrismaClientKnownRequestError('deadlock detected', { code: 'P2034', clientVersion: 'test' })],
    ] as const;

    for (const [name, make] of busy) {
      it(`${name} — 처음부터 다시 훑어 끝내고 실패로 남기지 않는다`, async () => {
        const { svc, finder } = setup({ articles: [article('a1', 1), article('a2', 2)] });
        const { error, done } = quiet(svc);
        finder.scanArticles.mockImplementationOnce(() => Promise.reject(make()));
        svc.scanAfterImport('t1', 'p1');
        await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
        expect(finder.scanArticles).toHaveBeenCalledTimes(2);
        expect(finder.scanArticles.mock.calls[1]).toEqual(['t1', ['a1', 'a2'], { carry: true }]);
        expect(error).not.toHaveBeenCalled();
      });
    }

    it('다시 훑어도 잠겨 있으면 그만두고 실패로 남긴다 — 세 번째는 없다. 다음 규정은 그대로 훑는다', async () => {
      const { svc, prisma, finder } = setup();
      prisma.article.findMany.mockImplementation((args) => Promise.resolve([article(`a-${(args.where as { chapter: { policyId: string } }).chapter.policyId}`, 1)]));
      const { error, done } = quiet(svc);
      finder.scanArticles.mockImplementation((_t, ids) => (ids[0] === 'a-p1' ? Promise.reject(new LockBusyException('article', 3000)) : Promise.resolve([])));
      svc.scanAfterImport('t1', ['p1', 'p2']);
      await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
      expect(finder.scanArticles.mock.calls.map((c) => c[1])).toEqual([['a-p1'], ['a-p1'], ['a-p2']]);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0][0]).toContain('policy p1');
    });

    it('사람이 누른 규정 전체 찾기는 다시 하지 않고 409 를 그대로 올린다 — 다시 누르면 이어진다', async () => {
      const { svc, finder } = setup({ articles: [article('a1', 1)] });
      finder.scanArticles.mockImplementation(() => Promise.reject(new LockBusyException('article', 3000)));
      await expect(svc.suggestPolicy('t1', 'p1')).rejects.toBeInstanceOf(LockBusyException);
      expect(finder.scanArticles).toHaveBeenCalledTimes(1);
    });
  });

  it('규정이 여럿이면(일괄 가져오기) 하나씩 차례로 훑는다 — 한 규정이 실패해도 나머지는 훑고, 줄임말은 규정마다 따로 잇는다', async () => {
    const { svc, prisma, finder } = setup();
    // 규정마다 조문 하나 — 조문 조회의 조건에서 규정 id 를 읽어 그 규정의 조문을 돌려준다
    prisma.article.findMany.mockImplementation((args) => Promise.resolve([article(`a-${(args.where as { chapter: { policyId: string } }).chapter.policyId}`, 1)]));
    let running = 0;
    let most = 0;
    finder.scanArticles.mockImplementation(async (_t, ids) => {
      most = Math.max(most, (running += 1));
      await new Promise((r) => setTimeout(r, 5));
      running -= 1;
      if (ids[0] === 'a-p2') throw new Error('find down');
      return [];
    });
    const log = (svc as unknown as { log: { error: (m: string) => void; log: (m: string) => void } }).log;
    const error = vi.spyOn(log, 'error').mockImplementation(() => undefined);
    const done = vi.spyOn(log, 'log').mockImplementation(() => undefined);
    expect(svc.scanAfterImport('t1', ['p1', 'p2', 'p3'])).toBeUndefined();
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(2));
    // 규정마다 따로 부른다 — 한 번의 훑기에 다른 규정의 조문을 섞지 않는다(줄임말이 규정을 넘지 않는다)
    expect(finder.scanArticles.mock.calls.map((c) => c[1])).toEqual([['a-p1'], ['a-p2'], ['a-p3']]);
    expect(most).toBe(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain('policy p2');
  });
});
