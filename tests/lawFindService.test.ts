import { afterEach, describe, expect, it, vi } from 'vitest';
import { breather } from '../apps/api/src/common/breather';
import { setup } from './lawFindFake';

/**
 * 인용 찾기 서비스(T-165·T-156·T-166 검토 반영) — DB 를 가짜(lawFindFake)로 두고 재는 것:
 * 1. 조문 여럿을 훑는 사이 다른 요청이 끼어들 틈을 준다(찾기는 요청을 받는 줄기에서 돈다)
 * 2. 조 번호 없는 언급은 같은 법령의 조 번호 인용·연결이 함께 있어도 쓴다
 * 3. 인용한 조 번호가 아주 많으면 번호를 조건에 늘어놓지 않는다
 * 옛 추천의 근거 채우기와 일괄 찾기가 세는 값(T-249)은 lawFindServiceFill 이 본다.
 * 실제 DB 를 거치는 확인(저장·다시 훑기·동시 호출·회사 경계)은 통합 시험(law-find, law-find-policy)이 한다.
 */

afterEach(() => vi.restoreAllMocks());

describe('breather — 정해진 시간이 지났을 때만 이벤트 루프를 내준다 (T-165 검토 반영)', () => {
  /** 밀려 있는 다른 일 — 이벤트 루프가 돌아야 실행된다 */
  const queued = () => {
    let ran = false;
    setImmediate(() => {
      ran = true;
    });
    return () => ran;
  };

  it('시간이 지나기 전에는 비켜 주지 않는다 — 짧은 일에는 비용이 없다', async () => {
    const pause = breather(60_000);
    const ran = queued();
    for (let i = 0; i < 100; i += 1) await pause();
    expect(ran()).toBe(false);
  });

  it('시간이 지났으면 밀린 일이 먼저 돈다', async () => {
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const pause = breather(20);
    const ran = queued();
    now += 19;
    await pause();
    expect(ran()).toBe(false);
    now += 1;
    await pause();
    expect(ran()).toBe(true);
  });

  it('비켜 준 때부터 다시 잰다', async () => {
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const pause = breather(20);
    now = 25;
    await pause();
    const ran = queued();
    now = 40;
    await pause();
    expect(ran()).toBe(false);
    now = 45;
    await pause();
    expect(ran()).toBe(true);
  });
});

describe('조문 여럿을 훑는 사이 다른 요청이 끼어든다 (T-165·T-166 검토 반영)', () => {
  const CONTENTS = { a1: '근로기준법 제60조에 따른다.', a2: '근로기준법 제60조에 따라 준다.', a3: '근로기준법 제60조를 따른다.' };

  it('찾는 동안에도, 저장하는 동안에도 — 조문마다 틈을 준다', async () => {
    // 틈을 재는 시계가 볼 때마다 25ms 가 흘렀다 — 조문 하나가 오래 걸린 셈이다
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 25));
    const { svc, order } = setup(CONTENTS, {
      onWrite: (articleId) => {
        if (articleId === 'a1') setImmediate(() => order.push('둘째 요청'));
      },
    });
    setImmediate(() => order.push('첫째 요청'));
    const scans = await svc.scanArticles('t1', ['a1', 'a2', 'a3']);
    expect(scans.map((s) => s.created.length)).toEqual([1, 1, 1]);
    // 첫째 요청은 조문을 찾는 사이에(저장 전에), 둘째 요청은 첫 조문을 저장한 뒤 다음 조문을 저장하기 전에 돌았다
    expect(order).toEqual(['첫째 요청', '저장 a1', '둘째 요청', '저장 a2', '저장 a3']);
  });

  it('오래 걸리지 않으면 비켜 주지 않는다 — 훑기가 끝날 때까지 한 번에 간다', async () => {
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 0.001));
    const { svc, order } = setup(CONTENTS);
    setImmediate(() => order.push('다른 요청'));
    await svc.scanArticles('t1', ['a1', 'a2', 'a3']);
    expect(order).toEqual(['저장 a1', '저장 a2', '저장 a3']);
  });
});

describe('법령 단위 언급 — 글에 조 번호 없는 언급이 있으면 쓴다 (T-165, 12/20 결정)', () => {
  const BOTH = '연차휴가는 근로기준법 제60조에 따른다. 그 밖의 사항은 근로기준법에 따른다.';
  /** 언급의 근거 문구 — 법령 이름부터 그 문장 끝까지 */
  const MENTION = '근로기준법에 따른다';
  const mentionRows = (tx: ReturnType<typeof setup>['tx']) => tx.lawMention.createMany.mock.calls.flatMap((c) => c[0].data);

  it('같은 조문이 그 법령을 조 번호로도 인용해도 언급 한 행을 쓴다 — 연결은 제60조에만 닿는다', async () => {
    const { svc, tx } = setup({ a1: BOTH });
    const [scan] = await svc.scanArticles('t1', ['a1']);
    expect(scan.created.map((l) => l.lawArticleId)).toEqual(['labor:60//']);
    expect(scan.mentions).toEqual([{ lawId: 'labor', lawName: '근로기준법', evidenceText: MENTION }]);
    expect(mentionRows(tx)).toEqual([{ tenantId: 't1', articleId: 'a1', lawId: 'labor', evidenceText: MENTION }]);
  });

  it('그 법령에 이미 연결이 있어도(추천·확정·반려를 가리지 않는다) 언급 한 행을 쓴다', async () => {
    const { svc, tx } = setup({ a1: BOTH }, { links: [{ articleId: 'a1', lawArticleId: 'labor:60//', lawArticle: { lawId: 'labor' } }] });
    const [scan] = await svc.scanArticles('t1', ['a1']);
    // 이미 있는 조합은 다시 만들지 않는다
    expect(scan.created).toEqual([]);
    expect(scan.scanned).toBe(1);
    expect(scan.mentions).toHaveLength(1);
    expect(mentionRows(tx)).toEqual([{ tenantId: 't1', articleId: 'a1', lawId: 'labor', evidenceText: MENTION }]);
    // 지우고 새로 쓴다 — 이 회사·이 조문의 언급만
    expect(tx.lawMention.deleteMany).toHaveBeenCalledWith({ where: { tenantId: 't1', articleId: 'a1' } });
  });

  it('이름 바로 뒤에 조 번호가 오는 인용만 있으면 언급이 아니다', async () => {
    const { svc, tx } = setup({ a1: '연차휴가는 근로기준법 제60조에 따른다.' });
    const [scan] = await svc.scanArticles('t1', ['a1']);
    expect(scan.created).toHaveLength(1);
    expect(scan.mentions).toEqual([]);
    expect(tx.lawMention.createMany).not.toHaveBeenCalled();
  });
});

describe('인용한 조 번호가 아주 많은 글 (T-165 검토 반영)', () => {
  /** 문장마다 다른 조 번호 하나 — 한 문장에 늘어놓으면 열거 상한에 걸린다 */
  const cite = (n: number) => Array.from({ length: n }, (_, i) => `근로기준법 제${i + 1}조에 따른다.`).join(' ');

  it('5,000개를 넘으면 번호를 조건에 늘어놓지 않고 그 법령의 조항을 모두 읽는다 — DB 가 받는 값의 수 한도를 넘지 않게', async () => {
    const { svc, prisma } = setup({ a1: cite(5_001) }, { lawArticles: ['1//', '5001//'] });
    const [scan] = await svc.scanArticles('t1', ['a1']);
    expect(prisma.lawArticle.findMany.mock.calls[0][0].where.OR).toEqual([{ lawId: 'labor' }]);
    expect(scan.created.map((l) => l.lawArticleId)).toEqual(['labor:1//', 'labor:5001//']);
  });

  it('그보다 적으면 인용한 번호만 읽는다', async () => {
    const { svc, prisma } = setup({ a1: cite(3) }, { lawArticles: ['1//'] });
    await svc.scanArticles('t1', ['a1']);
    expect(prisma.lawArticle.findMany.mock.calls[0][0].where.OR).toEqual([{ lawId: 'labor', nodeKey: { in: ['1//', '2//', '3//'] } }]);
  });
});
