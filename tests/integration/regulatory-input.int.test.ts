import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { todayDateOnly } from '../../apps/api/src/common/date-only';
import { documentCondition } from '../../apps/api/src/regulatory/regulatory-summary';
import { compareKey } from '../../apps/api/src/regulatory/regulatory-view';
import { api, createTenant, waitForApi } from './helpers';
import { sql } from './race';
import { RegulatorySeed, randomWord, reviewItemCount } from './regulatory-match-seed';

/**
 * 입법 동향 고객사 API 의 입력 경계와 제목 비교 키 (T-242) — 실제 API 와 실제 DB 로 본다.
 *
 * 막고 싶은 사고:
 * 1. 터무니없이 큰 쪽 번호, 널 문자, 짝 없는 서러게이트가 든 입력이 DB 오류로 번져 500 이 된다
 * 2. 보이지 않는 글자(폭 없는 공백·채움 문자)뿐인 키워드가 등록돼 30개 가운데 한 자리를 차지하고 빈 칩으로 보인다
 * 3. 제목 검색(DB 의 정규식)과 맞추기(서버의 `compareKey`)가 서로 다른 글자를 공백으로 봐서,
 *    같은 문서가 키워드로는 닿는데 검색으로는 나오지 않는다(줄 바꿈 없는 공백 U+00A0 등)
 */

type Tenant = Awaited<ReturnType<typeof createTenant>>;

/** 제목에 넣어 볼 공백 글자 — JS 의 `\s` 가 가리키는 것 가운데 고른 것. 앞의 다섯이 DB 와 갈렸던 글자다 */
const SPACES = [0x00a0, 0x2007, 0x202f, 0xfeff, 0x1680, 0x0020, 0x0009, 0x2003, 0x3000];
const hex = (n: number) => `U+${n.toString(16).toUpperCase().padStart(4, '0')}`;
/** SQL 글자 값 — 제어 문자·따옴표가 섞여도 되게 코드포인트로 이어 붙인다 */
const literal = (s: string) => Array.from(s, (c) => `chr(${c.codePointAt(0)})`).join(' || ');

describe('입법 동향 — 입력 경계와 제목 비교 키 (T-242)', () => {
  const seed = new RegulatorySeed();
  const W = randomWord();
  let a: Tenant;
  let plainDoc = '';
  let itemId = '';

  const tid = (t: Tenant) => t.user.tenantId as string;
  const get = (path: string) => api(path, { token: a.token });
  const addKeyword = (keyword: unknown) => api('/regulatory/keywords', { method: 'POST', token: a.token, json: { keyword } });
  const patch = (id: string, json: unknown) => api(`/regulatory/items/${id}`, { method: 'PATCH', token: a.token, json });
  const keywords = async () => ((await get('/regulatory/keywords')).body.keywords as Array<{ id: string; keyword: string }>).map((k) => k.keyword);
  const memo = async () => (await get('/regulatory/items?state=active&limit=100')).body.items.find((i: { id: string }) => i.id === itemId)?.memo;

  beforeAll(async () => {
    await waitForApi();
    a = await createTenant('reg-input');
    plainDoc = seed.bill({ title: `입력시험 ${seed.tag} 지원법 일부개정법률안`, proposed: -2 });
    for (const n of SPACES) seed.bill({ title: `띄어${W}가${String.fromCodePoint(n)}나 법률안 ${hex(n)}`, proposed: -3 });
    seed.flush();
    const added = await api('/regulatory/items', { method: 'POST', token: a.token, json: { documentId: plainDoc } });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    itemId = added.body.id as string;
  }, 180_000);

  afterAll(() => seed.cleanup());

  it('쪽 번호가 터무니없이 크면 400 — DB 오류(500)로 번지지 않는다', async () => {
    for (const path of ['/regulatory/items', `/regulatory/documents?q=${encodeURIComponent(seed.tag)}`]) {
      const join = path.includes('?') ? '&' : '?';
      for (const bad of ['page=99999999999999999999', 'page=100001', 'page=1e3', 'page=-1', 'limit=99999999999999999999']) {
        const res = await get(`${path}${join}${bad}`);
        expect(res.status, `${path} ${bad} → ${JSON.stringify(res.body)}`).toBe(400);
      }
      const far = await get(`${path}${join}page=100000&limit=100`);
      expect(far.status, `${path} page=100000 → ${JSON.stringify(far.body)}`).toBe(200);
      expect((far.body.items ?? far.body.documents) as unknown[], '끝을 넘은 쪽은 빈 목록이다').toEqual([]);
      expect(far.body.page).toBe(100000);
    }
  });

  it('널 문자·짝 없는 서러게이트가 든 검색어·키워드·메모는 400 — 아무것도 저장되지 않는다', async () => {
    const before = { keywords: await keywords(), memo: await memo() };

    for (const q of ['%00%EA%B0%80%EB%82%98', '%EA%B0%80%00']) {
      const res = await get(`/regulatory/documents?q=${q}`);
      expect(res.status, `q=${q} → ${JSON.stringify(res.body)}`).toBe(400);
    }
    for (const bad of ['가\u0000나다', '\u0000\u0000', '\ud800가나', '가나\udfff']) {
      const res = await addKeyword(bad);
      expect(res.status, `키워드 ${JSON.stringify(bad)} → ${JSON.stringify(res.body)}`).toBe(400);
    }
    for (const bad of ['a\u0000b', '\ud83d', '메모\udc00']) {
      const res = await patch(itemId, { memo: bad });
      expect(res.status, `메모 ${JSON.stringify(bad)} → ${JSON.stringify(res.body)}`).toBe(400);
      expect((await patch(itemId, { state: 'reviewing', memo: bad })).status, '상태와 함께 보내도').toBe(400);
    }
    expect({ keywords: await keywords(), memo: await memo() }).toEqual(before);
    expect((await get('/regulatory/items?state=active&limit=100')).body.items.find((i: { id: string }) => i.id === itemId).state, '거절된 요청이 상태도 바꾸지 않는다').toBe('open');
  });

  it('여러 줄 메모와 그림 글자는 그대로 저장한다 — 줄 바꿈·탭은 막지 않는다', async () => {
    const text = '첫 줄\n둘째 줄\t끝 👍 𠮷';
    const res = await patch(itemId, { memo: text });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.memo).toBe(text);
    expect(await memo()).toBe(text);
    // 검색어 앞뒤에 탭·줄 바꿈이 묻어 와도 찾는다(공백은 무시한다)
    const found = await get(`/regulatory/documents?q=${encodeURIComponent(`\t입력시험 ${seed.tag}\n`)}`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body.documents.map((d: { id: string }) => d.id)).toEqual([plainDoc]);
  });

  it('id 자리에 널 문자가 와도 없는 것과 같은 404 다', async () => {
    expect((await patch('%00', { memo: '널' })).status).toBe(404);
    expect((await patch(`${itemId}%00`, { memo: '널' })).status).toBe(404);
    expect((await api('/regulatory/keywords/%00', { method: 'DELETE', token: a.token })).status).toBe(404);
  });

  it('보이지 않는 글자뿐인 키워드는 400 — 글자 사이에 끼어 온 것은 떼고 등록한다', async () => {
    const before = await keywords();
    // 폭 없는 공백, 한글 채움 문자, 부드러운 하이픈·낱말 이음표, 제어 문자 — 떼고 나면 2자에 못 미친다
    for (const bad of ['\u200b\u200b', '\u3164\u3164', '\u115f\u1160', '\u00ad\u2060\u200d', '\u200b가\u200b', '\u0001\u0002\u007f', '\ufeff\ufeff\ufeff']) {
      const res = await addKeyword(bad);
      expect(res.status, `${JSON.stringify(bad)} → ${JSON.stringify(res.body)}`).toBe(400);
    }
    expect(await keywords()).toEqual(before);

    const pasted = await addKeyword(`\u200b중대\u200b재해\u00ad${W}\ufeff`);
    expect(pasted.status, JSON.stringify(pasted.body)).toBe(201);
    expect(pasted.body.keyword.keyword, '복사해 붙이다 묻어 온 폭 없는 글자는 뗀다').toBe(`중대재해${W}`);
    expect(await keywords()).toEqual([...before, `중대재해${W}`]);
    // 뗀 뒤의 글자로 견주므로 같은 키워드다
    expect((await addKeyword(`중대재해\u200b${W}`)).body).toMatchObject({ code: 'KEYWORD_DUPLICATE', statusCode: 409 });
  });

  it('제목 검색과 키워드 맞추기가 같은 글자를 공백으로 본다 — 줄 바꿈 없는 공백이 든 제목도 검색으로 나온다', async () => {
    const titleOf = (n: number) => `띄어${W}가${String.fromCodePoint(n)}나 법률안 ${hex(n)}`;
    const found = await get(`/regulatory/documents?q=${encodeURIComponent(`띄어${W}가나`)}&days=90&limit=100`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    const titles = (found.body.documents as Array<{ title: string }>).map((d) => d.title);
    expect(SPACES.filter((n) => !titles.includes(titleOf(n))).map(hex), '검색에서 빠진 제목의 공백 글자').toEqual([]);
    expect(found.body.total).toBe(SPACES.length);

    // 같은 낱말을 키워드로 더하면 같은 문서들에 닿는다(서버의 compareKey)
    const items = reviewItemCount(tid(a));
    const res = await addKeyword(`띄어${W}가나`);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.matched).toBe(SPACES.length);
    expect(reviewItemCount(tid(a))).toBe(items + SPACES.length);
  });

  describe('제목 비교 키 — DB 의 식과 서버의 compareKey 를 실제 DB 로 견준다', () => {
    // 목록 조건식이 DB 에 넘기는 정규식(값 자리의 셋째 — 기간 둘 다음)
    const pattern = documentCondition({ q: '가나' }, todayDateOnly()).values[2] as string;
    const titleKey = (value: string) => `lower(regexp_replace(normalize(${value}, NFC), ${literal(pattern)}, '', 'g'))`;
    const bmp = `generate_series(1, 65535) AS n WHERE n NOT BETWEEN 55296 AND 57343`; // 널 문자와 서러게이트 자리는 뺀다

    it('떼는 글자가 같다 — BMP 의 모든 글자', () => {
      expect(pattern).toMatch(/^\[[^]+\]$/);
      const inDb = sql(`SELECT coalesce(string_agg(n::text, ',' ORDER BY n), '') FROM ${bmp} AND ${titleKey('chr(n)')} = '';`).split(',').map(Number);
      const inJs: number[] = [];
      for (let n = 1; n <= 0xffff; n += 1) {
        if (n >= 0xd800 && n <= 0xdfff) continue;
        if (compareKey(String.fromCharCode(n)) === '') inJs.push(n);
      }
      expect(inDb.filter((n) => !inJs.includes(n)).map(hex), 'DB 만 떼는 글자').toEqual([]);
      expect(inJs.filter((n) => !inDb.includes(n)).map(hex), 'compareKey 만 떼는 글자').toEqual([]);
      for (const n of SPACES) expect(inJs, hex(n)).toContain(n);
    });

    it('소문자로 바꾼 결과가 같다 — 법령·법률안 제목에 나올 글자(라틴·그리스·키릴·한글·전각 영문)', () => {
      const ranges: Array<[number, number]> = [[0x21, 0x24f], [0x370, 0x3ff], [0x400, 0x4ff], [0x1100, 0x11ff], [0x3130, 0x318f], [0xac00, 0xd7a3], [0xff00, 0xffef]];
      const where = ranges.map(([from, to]) => `n BETWEEN ${from} AND ${to}`).join(' OR ');
      // 글자마다 DB 가 만든 키를 코드포인트 목록으로 받는다(글자 그대로 받으면 줄 바꿈·구분 글자와 섞인다)
      const rows = sql(`
        SELECT n || ':' || CASE WHEN k = '' THEN '' ELSE
          (SELECT string_agg(ascii(ch)::text, '.' ORDER BY i) FROM regexp_split_to_table(k, '') WITH ORDINALITY AS s(ch, i)) END
        FROM (SELECT n, ${titleKey('chr(n)')} AS k FROM generate_series(1, 65535) AS n WHERE ${where}) AS keys ORDER BY n;`).split('\n');
      expect(rows.length).toBe(ranges.reduce((sum, [from, to]) => sum + to - from + 1, 0));
      const differs: string[] = [];
      for (const row of rows) {
        const [n, inDb] = row.split(':');
        const inJs = Array.from(compareKey(String.fromCharCode(Number(n))), (c) => c.codePointAt(0)).join('.');
        if (inJs !== inDb) differs.push(hex(Number(n)));
      }
      // İ(U+0130)는 JS 가 두 글자(i + 위 점)로 바꾼다 — 한국 법령·법률안 제목에 나오지 않는 글자라 맞추지 않고 둔다
      expect(differs.filter((code) => code !== 'U+0130')).toEqual([]);
    });
  });
});
