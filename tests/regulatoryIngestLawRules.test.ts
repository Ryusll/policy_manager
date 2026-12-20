import { describe, it, expect } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { RecentLawListError, type RecentLawRange } from '../apps/api/src/lawgokr/lawgokr-recent';
import { mapSearchItem } from '../apps/api/src/lawgokr/lawgokr.mapper';
import type { LawGoKrSearchItem } from '../apps/api/src/lawgokr/lawgokr.types';
import { collectMolegLaws } from '../apps/api/src/regulatory/regulatory-collect';
import { IngestSourceError } from '../apps/api/src/regulatory/regulatory-ingest.errors';
import { lawRanges, lawRowsToDrafts } from '../apps/api/src/regulatory/regulatory-law-rules';

/**
 * 법제처 공포 법령을 문서로 읽기 (T-241, SRS LAW-31) — 받을 범위, 판으로 합치기, 실패를 실행 기록의 사유로.
 *
 * 막고 싶은 사고:
 * 1. 단계 시행일마다 따로 오는 행을 문서 여러 개로 만들거나, 시행일을 뒤 날짜로 적는다
 * 2. 법제처 행의 상세 링크(인증값 OC 가 들어 있다)가 문서의 값으로 옮겨진다
 * 3. 법제처가 준 거절 문구가 실행 기록의 사유로 화면에 나간다
 */
const OC = 'unit-secret-oc';
const raw = (mst: string, over: Partial<LawGoKrSearchItem> = {}): LawGoKrSearchItem => ({
  id: '1',
  법령일련번호: mst,
  법령ID: '001872',
  법령명한글: '근로기준법',
  법령약칭명: '',
  법령구분명: '법률',
  현행연혁코드: '현행',
  공포일자: '20261201',
  공포번호: '21001',
  제개정구분명: '일부개정',
  소관부처명: '고용노동부',
  시행일자: '20261210',
  법령상세링크: `/DRF/lawService.do?OC=${OC}&target=eflaw&MST=${mst}&type=HTML&efYd=20261210`,
  ...over,
});
const promulgated: RecentLawRange = { kind: 'promulgated', from: '2026-11-19', to: '2026-12-19' };
const upcoming: RecentLawRange = { kind: 'upcoming', from: '2026-12-19', to: '2027-02-17' };

describe('법제처 행 → 문서 (T-241)', () => {
  const today = new Date('2026-12-19T00:00:00Z');
  const item = (mst: string, over: Partial<LawGoKrSearchItem> = {}) => mapSearchItem(raw(mst, over));

  it('받을 범위 — 공포일은 오늘에서 30일 전부터 오늘까지, 시행일은 오늘부터 60일 뒤까지', () => {
    expect(lawRanges(today)).toEqual({
      promulgated: { kind: 'promulgated', from: '2026-11-19', to: '2026-12-19' },
      upcoming: { kind: 'upcoming', from: '2026-12-19', to: '2027-02-17' },
    });
  });

  it('법령 한 판을 문서 칸으로 옮긴다 — 단계는 공포 하나, 상세 링크는 없다', () => {
    const { drafts, skipped } = lawRowsToDrafts([item('270001', { 법령약칭명: '근기법' })], []);
    expect(skipped).toBe(0);
    expect(drafts).toEqual([
      {
        source: 'moleg_law',
        externalId: '270001',
        docType: 'law',
        title: '근로기준법',
        lawName: '근로기준법',
        lawNameKey: '근로기준법',
        externalLawId: '001872',
        revisionType: '일부개정',
        stage: 'promulgated',
        stageDate: '2026-12-01',
        result: null,
        billNo: null,
        proposerKind: null,
        proposer: null,
        committee: null,
        ministry: '고용노동부',
        lawType: '법률',
        promulgationNo: '21001',
        proposedDate: null,
        plenaryDate: null,
        promulgatedDate: '2026-12-01',
        effectiveDate: '2026-12-10',
        payload: { shortTitle: '근기법', effectiveDates: ['2026-12-10'] },
      },
    ]);
    const text = JSON.stringify(drafts);
    for (const banned of [OC, 'OC=', '법령상세링크', 'lawService.do']) expect(text).not.toContain(banned);
  });

  it('받은 행에 모르는 칸(링크)이 섞여 있어도 문서로 옮기지 않는다 — payload 는 정한 칸만', () => {
    const leaky = { ...item('270001'), detailLink: `/DRF/lawService.do?OC=${OC}&MST=270001`, 법령상세링크: `/DRF/lawService.do?OC=${OC}` };
    const { drafts } = lawRowsToDrafts([leaky], [leaky]);
    expect(drafts[0].payload).toEqual({ effectiveDates: ['2026-12-10'] });
    const text = JSON.stringify(drafts);
    for (const banned of [OC, 'OC=', '법령상세링크', 'lawService.do', 'detailLink']) expect(text).not.toContain(banned);
  });

  it('같은 판의 단계 행은 문서 하나로 합치고 시행일은 가장 이른 날 — 두 목록에 걸쳐 있어도', () => {
    const later = item('270001', { 시행일자: '20270101', 현행연혁코드: '시행예정' });
    const { drafts } = lawRowsToDrafts([later, item('270001'), item('270003', { 법령명한글: '산업안전보건법', 법령ID: '001766' })], [later]);
    expect(drafts.map((d) => [d.externalId, d.effectiveDate])).toEqual([
      ['270001', '2026-12-10'],
      ['270003', '2026-12-10'],
    ]);
    expect(drafts[0].payload).toEqual({ effectiveDates: ['2026-12-10', '2027-01-01'] });
    expect(drafts[0].keepStored).toBeUndefined();
  });

  it('시행 예정 목록에서만 본 판은 저장된 문서를 덮지 않게 표시한다', () => {
    const old = item('260555', { 공포일자: '20260601', 시행일자: '20270115', 현행연혁코드: '시행예정' });
    const { drafts } = lawRowsToDrafts([item('270001')], [old]);
    expect(drafts.find((d) => d.externalId === '260555')).toMatchObject({ keepStored: true, promulgatedDate: '2026-06-01', effectiveDate: '2027-01-15' });
    expect(drafts.find((d) => d.externalId === '270001')?.keepStored).toBeUndefined();
  });

  it('법령일련번호가 숫자가 아니거나 법령명이 빈 행은 건너뛰고 센다. 날짜가 아닌 값은 비운다', () => {
    const { drafts, skipped } = lawRowsToDrafts([item(''), item('27000A'), item('270009', { 법령명한글: '' }), item('270010', { 공포일자: '2026', 시행일자: '' })], []);
    expect(skipped).toBe(3);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ externalId: '270010', promulgatedDate: null, stageDate: null, effectiveDate: null, payload: { effectiveDates: [] } });
  });
});

describe('법제처 수집 collectMolegLaws — 실패를 실행 기록의 사유로 (T-241)', () => {
  const today = new Date('2026-12-19T00:00:00Z');
  const list = (rows: LawGoKrSearchItem[]) => ({ items: rows.map(mapSearchItem), total: rows.length, pages: 1, cachedPages: 0, retries: 0 });
  const failing = (error: Error) => ({ listRecentLaws: () => Promise.reject(error) });
  const caught = (lawGoKr: Parameters<typeof collectMolegLaws>[0]) => collectMolegLaws(lawGoKr, today).catch((e) => e);

  it('두 범위를 받아 문서로 합친다 — 받은 행 수와 범위를 남긴다', async () => {
    const ranges: RecentLawRange[] = [];
    const lawGoKr = {
      listRecentLaws: (range: RecentLawRange) => {
        ranges.push(range);
        return Promise.resolve(range.kind === 'promulgated' ? list([raw('270001'), raw('270001', { 시행일자: '20270101' })]) : list([raw('260555', { 공포일자: '20260601', 시행일자: '20270115' })]));
      },
    };
    const got = await collectMolegLaws(lawGoKr, today);
    expect(ranges).toEqual([promulgated, upcoming]);
    expect(got.fetched).toBe(3);
    expect(got.drafts.map((d) => d.externalId)).toEqual(['270001', '260555']);
    expect(got.detail).toMatchObject({ promulgated: { from: '2026-11-19', to: '2026-12-19', total: 2, pages: 1 }, upcoming: { from: '2026-12-19', to: '2027-02-17', total: 1 }, skipped: 0 });
  });

  it('인증값이 없으면 설정 필요, 인증이 거절되면 실패 — 법제처가 준 문구는 싣지 않는다', async () => {
    const none = await caught(failing(new ServiceUnavailableException({ statusCode: 503, code: 'LAWGOKR_NOT_CONFIGURED', message: '법제처 연동이 준비되지 않았습니다. 아스트룸에 문의하세요.' })));
    expect(none).toBeInstanceOf(IngestSourceError);
    expect(none).toMatchObject({ status: 'not_configured', message: '인증값이 없어 수집하지 않았습니다.' });

    const denied = await caught(failing(new ServiceUnavailableException({ statusCode: 503, code: 'LAWGOKR_AUTH', message: '사용자 정보 검증에 실패하였습니다. IP 198.18.0.1' })));
    expect(denied).toBeInstanceOf(IngestSourceError);
    expect(denied.status).toBe('failed');
    expect(denied.message).not.toContain('198.18.0.1');
  });

  it('목록을 끝까지 받지 못하면 그 사유로 실패. 모르는 오류는 그대로 올린다(부르는 쪽이 고정 문구로 닫는다)', async () => {
    expect(await caught(failing(new RecentLawListError('법제처 목록을 받지 못했습니다(3번 시도).')))).toMatchObject({ status: 'failed', message: '법제처 목록을 받지 못했습니다(3번 시도).' });
    const unknown = new Error('boom');
    expect(await caught(failing(unknown))).toBe(unknown);
  });

  it('최근 30일 공포분이 한 건도 없으면 성공으로 끝내지 않는다', async () => {
    const empty = await caught({ listRecentLaws: (range: RecentLawRange) => Promise.resolve(range.kind === 'promulgated' ? list([]) : list([raw('260555')])) });
    expect(empty).toBeInstanceOf(IngestSourceError);
    expect(empty.status).toBe('failed');
  });
});
