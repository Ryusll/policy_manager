import { describe, it, expect } from 'vitest';
import {
  checkKeyword,
  isDiscardedBill,
  keywordReasons,
  lawReasons,
  mergeReasons,
  newStageChangeAt,
  parseReasons,
  reasonsFor,
  suggestedActionFor,
  tenantKeyword,
  tenantLaw,
  toMatchDocument,
} from '../apps/api/src/regulatory/regulatory-match-rules';
import { compareKey } from '../apps/api/src/regulatory/regulatory-view';
import type { MatchReason } from '../apps/api/src/regulatory/regulatory.types';

/**
 * 입법 동향 회사별 맞추기의 규칙 (T-242, SRS LAW-33) — DB 없이 판정만 본다.
 *
 * 막고 싶은 사고:
 * 1. 표기가 다른 법령명('개인정보 보호법'·'개인정보보호법')을 다른 법령으로 보거나, 법률명을 못 뽑은 문서가 아무 법령에나 닿는다
 * 2. 기호뿐인 키워드(비교 키가 빈 문자열)가 모든 제목에 맞아 회사의 검토 목록이 문서 전체로 찬다
 * 3. 직접 담은 제정안이 '내용 확인'으로 나오거나, 법령 까닭이 있는데 '개정 검토'가 아니다
 * 4. 실패 뒤 다시 돌린 맞추기가 같은 단계 변경을 또 세어 알림이 두 번 간다
 * 5. 다시 맞출 때 이미 있는 까닭이 사라지거나 같은 까닭이 겹쳐 쌓인다
 * 6. 아직 표시도 알림도 하지 않은 단계 변경이, 그 사이 담당자가 항목을 고쳤다는 까닭으로 사라진다
 * 7. 보이지 않는 글자뿐인 키워드가 등록돼 30개 가운데 한 자리를 차지하고, 저장할 수 없는 글자가 500 으로 번진다
 */

/** 법률안 문서 — 수집이 저장하는 모양(법률명 키는 compareKey) */
const bill = (title: string, lawName: string | null, o: Partial<Parameters<typeof toMatchDocument>[0]> = {}) =>
  toMatchDocument({ docType: 'bill', title, lawNameKey: lawName === null ? null : compareKey(lawName), externalLawId: null, revisionType: '일부개정', stage: 'proposed', ...o });

/** 법제처 공포 법령 문서 */
const law = (title: string, externalLawId: string | null, o: Partial<Parameters<typeof toMatchDocument>[0]> = {}) =>
  toMatchDocument({ docType: 'law', title, lawNameKey: compareKey(title), externalLawId, revisionType: '일부개정', stage: 'promulgated', ...o });

const registered = (id: string, lawName: string, externalLawId: string | null, links = 1, mentions = 0) => tenantLaw({ id, lawName, externalLawId }, links, mentions);

describe('법령 까닭 (T-242)', () => {
  const privacy = registered('L1', '개인정보 보호법', '011357', 2, 1);
  const labor = registered('L2', '근로기준법', '001872');

  it('법률안은 제목에서 뽑은 법률명을 공백 무시로 견준다 — 까닭에 연결 수와 언급 조문 수를 싣는다', () => {
    const doc = bill('개인정보보호법 일부개정법률안(홍길동의원 등 10인)', '개인정보보호법');
    expect(lawReasons(doc, [labor, privacy])).toEqual([{ type: 'law', lawId: 'L1', lawName: '개인정보 보호법', links: 2, mentions: 1 }]);
  });

  it('가운뎃점 표기가 달라도 같은 법령이다', () => {
    const equal = registered('L3', '남녀고용평등과 일ㆍ가정 양립 지원에 관한 법률', null);
    const doc = bill('남녀고용평등과 일·가정 양립 지원에 관한 법률 일부개정법률안', '남녀고용평등과 일·가정 양립 지원에 관한 법률');
    expect(lawReasons(doc, [equal]).map((r) => r.type === 'law' && r.lawId)).toEqual(['L3']);
  });

  it('다른 법령의 법률안은 닿지 않는다 — 법령명이 다른 법령명에 들어 있어도(시행령·특별법) 같지 않으면 아니다', () => {
    expect(lawReasons(bill('근로기준법 시행령 일부개정령안', '근로기준법 시행령'), [labor])).toEqual([]);
    expect(lawReasons(bill('산업안전보건법 일부개정법률안', '산업안전보건법'), [labor, privacy])).toEqual([]);
  });

  it('법률명을 못 뽑은 법률안은 어느 법령에도 닿지 않는다 — 제명이 빈 등록 행과도 같다고 보지 않는다', () => {
    const blank = registered('L9', '', null);
    const symbols = registered('L8', '「」', null);
    expect(lawReasons(bill('제목을 알 수 없는 의안', null), [blank, symbols, labor])).toEqual([]);
    expect(lawReasons(bill('제목을 알 수 없는 의안', ''), [blank, symbols])).toEqual([]);
  });

  it('법제처 문서는 법령ID 로 견준다 — 제명이 바뀌어도 같은 법령이고, 제명이 같아도 법령ID 가 다르면 다른 법령이다', () => {
    expect(lawReasons(law('개인정보 보호에 관한 법률', '011357'), [privacy]).length).toBe(1);
    expect(lawReasons(law('개인정보 보호법', '999999'), [privacy])).toEqual([]);
  });

  it('등록 법령이나 문서에 법령ID 가 없으면 제명 키로 견준다(옛 등록 행)', () => {
    const old = registered('L4', '근로기준법', null);
    expect(lawReasons(law('근로기준법', '001872'), [old]).length).toBe(1);
    expect(lawReasons(law('근로 기준법', null), [labor]).length).toBe(1);
    expect(lawReasons(law('최저임금법', '001234'), [old])).toEqual([]);
  });

  it('법률안에는 법령ID 를 쓰지 않는다 — 법률안 행에 우연히 값이 있어도 제명으로만 견준다', () => {
    const doc = bill('최저임금법 일부개정법률안', '최저임금법', { externalLawId: '001872' });
    expect(doc.externalLawId).toBe('');
    expect(lawReasons(doc, [labor])).toEqual([]);
  });

  it('같은 제명의 등록 법령이 둘이면(법령원이 다른 행) 둘 다 까닭으로 남는다', () => {
    const twin = registered('L5', '근로기준법', null, 0, 3);
    expect(lawReasons(bill('근로기준법 일부개정법률안', '근로기준법'), [labor, twin]).map((r) => r.type === 'law' && [r.lawId, r.links, r.mentions])).toEqual([
      ['L2', 1, 0],
      ['L5', 0, 3],
    ]);
  });
});

describe('키워드 까닭 (T-242)', () => {
  const doc = bill('중대재해 처벌 등에 관한 법률 일부개정법률안(대안)', '중대재해 처벌 등에 관한 법률');

  it('제목에 키워드가 들어 있으면 닿는다 — 공백·기호·대소문자를 무시한다', () => {
    expect(keywordReasons(doc, [tenantKeyword('중대재해처벌')])).toEqual([{ type: 'keyword', keyword: '중대재해처벌' }]);
    expect(keywordReasons(doc, [tenantKeyword('중대 재해')])).toEqual([{ type: 'keyword', keyword: '중대 재해' }]);
    expect(keywordReasons(bill('AI 기본법안', null), [tenantKeyword('ai 기본법')])).toEqual([{ type: 'keyword', keyword: 'ai 기본법' }]);
    expect(keywordReasons(doc, [tenantKeyword('산업안전')])).toEqual([]);
  });

  it('비교 키가 2자에 못 미치는 키워드는 어떤 제목에도 맞지 않는다 — 빈 키는 includes 로 모든 제목에 맞는다', () => {
    const empties = [tenantKeyword('· ·'), tenantKeyword('( )'), tenantKeyword(''), tenantKeyword('법'), tenantKeyword('「법」')];
    expect(empties.map((k) => k.keywordKey)).toEqual(['', '', '', '법', '법']);
    expect(keywordReasons(doc, empties)).toEqual([]);
    expect(keywordReasons(bill('아무 제목', null), empties)).toEqual([]);
  });

  it('비교 키가 같은 키워드가 둘이면 까닭은 하나다', () => {
    expect(keywordReasons(doc, [tenantKeyword('중대재해'), tenantKeyword('중대 재해')])).toEqual([{ type: 'keyword', keyword: '중대재해' }]);
  });

  it('법령 까닭이 먼저, 키워드 까닭이 그다음이다', () => {
    const rules = { laws: [registered('L7', '중대재해 처벌 등에 관한 법률', null, 1, 0)], keywords: [tenantKeyword('처벌'), tenantKeyword('없는말')] };
    expect(reasonsFor(doc, rules)).toEqual([
      { type: 'law', lawId: 'L7', lawName: '중대재해 처벌 등에 관한 법률', links: 1, mentions: 0 },
      { type: 'keyword', keyword: '처벌' },
    ]);
    expect(reasonsFor(bill('전혀 다른 법률안', '전혀 다른 법'), rules)).toEqual([]);
  });
});

describe('제안하는 검토와 폐기 법률안 (T-242)', () => {
  const lawReason: MatchReason = { type: 'law', lawId: 'L1', lawName: '근로기준법', links: 1, mentions: 0 };
  const keyword: MatchReason = { type: 'keyword', keyword: '인공지능' };
  const manual: MatchReason = { type: 'manual' };

  it.each([
    ['법령 까닭이 있으면 개정 검토', [lawReason], '일부개정', 'amend'],
    ['법령 까닭이 있으면 제정이어도 개정 검토', [lawReason, keyword], '제정', 'amend'],
    ['키워드로 닿은 제정안은 제정 검토', [keyword], '제정', 'enact'],
    ['직접 담은 제정안도 제정 검토', [manual], '제정', 'enact'],
    ['제정 표기의 앞뒤 공백은 뗀다', [manual], ' 제정 ', 'enact'],
    ['키워드로 닿은 개정안은 내용 확인', [keyword], '일부개정', 'check'],
    ['직접 담은 폐지안은 내용 확인', [manual], '폐지', 'check'],
    ['종류를 모르면 내용 확인', [keyword], null, 'check'],
  ] as const)('%s', (_name, reasons, revisionType, expected) => {
    expect(suggestedActionFor([...reasons], revisionType)).toBe(expected);
  });

  it('폐기된 법률안만 새 항목에서 뺀다 — 법령 문서와 살아 있는 법률안은 아니다', () => {
    expect(isDiscardedBill({ docType: 'bill', stage: 'discarded' })).toBe(true);
    expect(isDiscardedBill({ docType: 'bill', stage: 'plenary_passed' })).toBe(false);
    expect(isDiscardedBill({ docType: 'law', stage: 'promulgated' })).toBe(false);
  });
});

describe('까닭 합치기 (T-242)', () => {
  const lawReason = (links: number): MatchReason => ({ type: 'law', lawId: 'L1', lawName: '근로기준법', links, mentions: 0 });

  it('새 까닭은 뒤에 붙고 이미 있는 까닭은 남는다', () => {
    const merged = mergeReasons([{ type: 'manual' }], [lawReason(1), { type: 'keyword', keyword: '연차' }]);
    expect(merged).toEqual({ reasons: [{ type: 'manual' }, lawReason(1), { type: 'keyword', keyword: '연차' }], changed: true });
  });

  it('같은 입력을 다시 합치면 바뀌지 않는다 — DB 가 키 순서를 바꿔 돌려줘도', () => {
    const first = mergeReasons([], [lawReason(2), { type: 'keyword', keyword: '연차' }]);
    // JSONB 는 키를 길이·사전순으로 돌려준다 — 저장했다 읽은 모양
    const stored = [{ links: 2, lawId: 'L1', type: 'law', lawName: '근로기준법', mentions: 0 }, { keyword: '연차', type: 'keyword' }];
    const again = mergeReasons(stored, [lawReason(2), { type: 'keyword', keyword: '연차' }]);
    expect(again.changed).toBe(false);
    expect(again.reasons).toEqual(first.reasons);
  });

  it('같은 법령의 까닭은 하나로 두고 새 값으로 바꾼다(연결 수가 달라졌을 때)', () => {
    const merged = mergeReasons([lawReason(1), { type: 'keyword', keyword: '연차' }], [lawReason(3)]);
    expect(merged).toEqual({ reasons: [lawReason(3), { type: 'keyword', keyword: '연차' }], changed: true });
  });

  it('표기만 다른 키워드와 직접 담음은 겹쳐 쌓이지 않는다', () => {
    const merged = mergeReasons([{ type: 'keyword', keyword: '중대재해' }, { type: 'manual' }], [{ type: 'keyword', keyword: '중대 재해' }, { type: 'manual' }]);
    expect(merged.reasons).toEqual([{ type: 'keyword', keyword: '중대 재해' }, { type: 'manual' }]);
  });

  it('까닭 없이 부르면(단계 변경만 볼 때) 그대로다', () => {
    expect(mergeReasons([lawReason(1)], [])).toEqual({ reasons: [lawReason(1)], changed: false });
  });

  it('모양이 어긋난 저장 값은 읽지 않는다', () => {
    expect(parseReasons('manual')).toEqual([]);
    expect(parseReasons(null)).toEqual([]);
    expect(parseReasons([{ type: 'law', lawId: 1 }, { type: 'keyword', keyword: '' }, { type: 'other' }, null, { type: 'manual', extra: 1 }])).toEqual([{ type: 'manual' }]);
    expect(parseReasons([{ type: 'law', lawId: 'L1', lawName: '법', links: '3', mentions: -1 }])).toEqual([{ type: 'law', lawId: 'L1', lawName: '법', links: 0, mentions: 0 }]);
  });
});

describe('단계 변경을 한 번만 센다 (T-242)', () => {
  const at = (s: string) => new Date(`2026-12-19T${s}Z`);
  const item = (o: { createdAt?: Date; stageChangedAt?: Date | null; stageSeenAt?: Date | null } = {}) => ({
    createdAt: at('01:00:00'),
    stageChangedAt: null,
    stageSeenAt: null,
    ...o,
  });

  it('항목을 만든 뒤 감지된 단계 변경을 찍는다 — 여럿이면 가장 늦은 때', () => {
    expect(newStageChangeAt(item(), [at('02:00:00')])).toEqual(at('02:00:00'));
    expect(newStageChangeAt(item(), [at('03:00:00'), at('02:00:00')])).toEqual(at('03:00:00'));
  });

  it('다시 돌리면 세지 않는다 — 이미 다룬 때를 넘지 못한 기록', () => {
    const marked = item({ stageChangedAt: at('02:00:00'), stageSeenAt: at('02:00:00') });
    expect(newStageChangeAt(marked, [at('02:00:00')])).toBeNull();
    expect(newStageChangeAt(marked, [at('01:30:00'), at('02:00:00')])).toBeNull();
    expect(newStageChangeAt(marked, [at('02:00:00'), at('04:00:00')])).toEqual(at('04:00:00'));
  });

  it('항목을 만들기 전에 감지된 기록은 만든 뒤의 변화가 아니다', () => {
    expect(newStageChangeAt(item(), [at('00:30:00')])).toBeNull();
    expect(newStageChangeAt(item(), [at('01:00:00')])).toBeNull();
  });

  it('담당자가 고쳐 표시를 지운 뒤에도 이미 다룬 기록은 다시 찍지 않는다 — 다룬 때는 지워지지 않는다', () => {
    const cleared = item({ stageChangedAt: null, stageSeenAt: at('02:00:00') });
    expect(newStageChangeAt(cleared, [at('02:00:00')])).toBeNull();
    expect(newStageChangeAt(cleared, [at('01:30:00'), at('02:00:00')])).toBeNull();
    expect(newStageChangeAt(cleared, [at('02:00:00'), at('06:00:00')])).toEqual(at('06:00:00'));
  });

  it('사람이 항목을 고친 때는 기준이 아니다 — 고치기 전에 감지됐어도 아직 다루지 않은 기록은 찍는다', () => {
    // 02:00 에 감지된 단계 변경을 맞추기가 아직 못 본 사이(그 회사의 맞추기가 실패해 다음 실행을 기다리는 사이) 05:00 에 메모를 고쳤다
    const edited = { ...item(), updatedAt: at('05:00:00') };
    expect(newStageChangeAt(edited, [at('02:00:00')])).toEqual(at('02:00:00'));
    expect(newStageChangeAt(edited, [at('02:00:00'), at('06:00:00')])).toEqual(at('06:00:00'));
  });

  it("'해당 없음'에서 되살린 때를 다룬 때로 적어 두면 그 전의 기록은 찍지 않는다 — 그 뒤의 변화는 찍는다", () => {
    const revived = item({ stageSeenAt: at('05:00:00') });
    expect(newStageChangeAt(revived, [at('02:00:00')])).toBeNull();
    expect(newStageChangeAt(revived, [at('05:00:00')])).toBeNull();
    expect(newStageChangeAt(revived, [at('02:00:00'), at('06:00:00')])).toEqual(at('06:00:00'));
  });

  it('표시는 있는데 다룬 때가 빈 행도 표시된 때를 넘지 못한 기록은 세지 않는다', () => {
    const marked = item({ stageChangedAt: at('02:00:00'), stageSeenAt: null });
    expect(newStageChangeAt(marked, [at('02:00:00')])).toBeNull();
    expect(newStageChangeAt(marked, [at('03:00:00')])).toEqual(at('03:00:00'));
  });

  it('단계 변경 기록이 없으면 찍지 않는다', () => {
    expect(newStageChangeAt(item(), [])).toBeNull();
  });
});

describe('관심 키워드 검증 (T-242)', () => {
  it('앞뒤 공백을 떼고 가운데 공백은 하나로 줄인다 — 비교 키는 공백·기호를 뺀 것', () => {
    expect(checkKeyword('  중대재해   처벌 ')).toEqual({ ok: true, keyword: '중대재해 처벌', keywordKey: '중대재해처벌' });
    expect(checkKeyword('AI 기본법')).toEqual({ ok: true, keyword: 'AI 기본법', keywordKey: 'ai기본법' });
  });

  it('2자와 30자는 받고 1자와 31자는 거부한다', () => {
    expect(checkKeyword('연차')).toMatchObject({ ok: true });
    expect(checkKeyword('가'.repeat(30))).toMatchObject({ ok: true });
    expect(checkKeyword('법')).toEqual({ ok: false, message: '관심 키워드는 2자 이상 30자 이하로 입력해 주세요.' });
    expect(checkKeyword('가'.repeat(31))).toEqual({ ok: false, message: '관심 키워드는 2자 이상 30자 이하로 입력해 주세요.' });
    expect(checkKeyword('   ')).toMatchObject({ ok: false });
  });

  it('기호뿐이거나 기호를 빼면 1자인 키워드는 거부한다 — 키가 비면 모든 제목에 맞는다', () => {
    for (const raw of ['· ·', '( )', '「」', '""', '··', '법·', '(가)']) {
      expect(checkKeyword(raw), raw).toEqual({ ok: false, message: '관심 키워드는 공백과 기호를 빼고 2자 이상이어야 합니다.' });
    }
  });

  it('글자가 아니면 거부한다', () => {
    for (const raw of [undefined, null, 12, ['연차'], {}]) {
      expect(checkKeyword(raw), JSON.stringify(raw) ?? '값 없음').toEqual({ ok: false, message: '관심 키워드를 입력해 주세요.' });
    }
  });

  it('풀어 쓴 자모(NFD)는 합친 글자로 저장한다 — 길이도 합친 글자로 센다', () => {
    const nfd = '연차'.normalize('NFD');
    expect(nfd.length).toBeGreaterThan(2);
    expect(checkKeyword(nfd)).toEqual({ ok: true, keyword: '연차', keywordKey: '연차' });
  });

  /** 시험 이름에 적을 코드 값 */
  const codes = (raw: string) => Array.from(raw, (c) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`).join(' ');

  it('보이지 않는 글자뿐이거나 떼고 나면 1자인 키워드는 거부한다 — 폭 없는 공백·한글 채움 문자·방향 표시·제어 문자', () => {
    const invisible = ['\u200b\u200b', '\u3164\u3164', '\u115f\u1160', '\u00ad\u2060\u200d', '\u200b가\u200b', '\u0001\u0002\u007f', '\ufeff\ufeff\ufeff', '\u2800\u2800', '\u202e\u202c\u200e', '\uffa0\uffa0'];
    for (const raw of invisible) expect(checkKeyword(raw), codes(raw)).toMatchObject({ ok: false });
    expect(checkKeyword('\u200b\u200b')).toEqual({ ok: false, message: '관심 키워드는 2자 이상 30자 이하로 입력해 주세요.' });
  });

  it('글자 사이에 끼어 온 보이지 않는 글자는 떼고 등록한다 — 저장값과 비교 키에 남지 않는다', () => {
    expect(checkKeyword('\u200b중대\u200b재해\u00ad처벌\ufeff')).toEqual({ ok: true, keyword: '중대재해처벌', keywordKey: '중대재해처벌' });
    // 탭·줄 바꿈은 제어 문자지만 공백이다 — 떼지 않고 빈칸 하나로 줄인다
    expect(checkKeyword('중대\u0009재해\u000a처벌')).toEqual({ ok: true, keyword: '중대 재해 처벌', keywordKey: '중대재해처벌' });
    // 길이는 뗀 뒤에 센다
    expect(checkKeyword(`${'가'.repeat(30)}\u200b\u200b`)).toMatchObject({ ok: true, keyword: '가'.repeat(30) });
    expect(checkKeyword(`${'가'.repeat(31)}\u200b`)).toMatchObject({ ok: false });
  });

  it('널 문자와 짝 없는 서러게이트는 떼지 않고 거부한다 — DB 에 저장할 수 없는 글자다', () => {
    for (const raw of ['가\u0000나다', '\u0000\u0000', '\ud800가나', '가나\udfff', '가\udc00\ud800나']) {
      expect(checkKeyword(raw), codes(raw)).toEqual({ ok: false, message: '관심 키워드에 쓸 수 없는 글자가 들어 있습니다.' });
    }
    // 짝이 맞는 서러게이트(확장 한자·이모지)는 한 글자다
    expect(checkKeyword('\ud840\udc00\ud840\udc01')).toMatchObject({ ok: true });
  });
});
