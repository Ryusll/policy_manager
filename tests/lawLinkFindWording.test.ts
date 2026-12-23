import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lawLinkFindMessages } from '../apps/web/src/i18n/messages.lawLinkFind';
import { messages } from '../apps/web/src/i18n/messages';
import { moreMenu } from '../apps/web/src/lib/policyToolMenus';
import { RELATION_TYPES, type ReasonId } from '../apps/web/src/lib/lawLinkFind';
import { RELATION_TYPE_LABEL } from '../apps/web/src/api/lawLinks';

/*
 * 법령 인용 찾기 화면의 문구와 여는 곳 (T-166, SRS LAW-26) — 문구 표(ko·en), 화면이 쓰는 키, 용어, 새 파일의 규칙(문구는 키로, 300줄 이하),
 * 규정 상세의 더보기 메뉴 항목과 창을 여는 줄, 창이 조회·요청을 거는 줄.
 */
const ROOT = join(__dirname, '..');
const WEB = 'apps/web/src';
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const ko = lawLinkFindMessages.ko;
const en = lawLinkFindMessages.en;

/** 이 작업이 새로 만든 화면 파일 — 문구 파일은 뺀다 */
const NEW_FILES = [
  `${WEB}/api/lawLinkFind.ts`,
  `${WEB}/lib/lawLinkFind.ts`,
  `${WEB}/lib/lawLinkBulk.ts`,
  `${WEB}/lib/lawLinkFindFlow.ts`,
  `${WEB}/lib/useDialogFocus.ts`,
  ...readdirSync(join(ROOT, WEB, 'components/law-links'))
    .sort()
    .map((name) => `${WEB}/components/law-links/${name}`),
];
/** 이 작업이 문구 키를 쓰는 곳 — 새 파일과, 키를 넣은 기존 파일 */
const USING_FILES = [...NEW_FILES, `${WEB}/components/LawLinksPanel.tsx`, `${WEB}/lib/policyToolMenus.ts`];
/** 주석을 뺀 코드 — 주석은 한국어로 쓴다 */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('법령 인용 찾기 문구 표 (T-166)', () => {
  it('ko·en 키가 짝이 맞고 빈 글이 없다', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ko).sort());
    expect(Object.keys(ko).length).toBeGreaterThan(100);
    for (const [k, v] of [...Object.entries(ko), ...Object.entries(en)]) expect(v.trim(), k).not.toBe('');
    for (const k of Object.keys(ko)) expect(k, k).toMatch(/^lawLinkFind\./);
  });

  it('채울 값({n} 등)이 두 언어에서 같다', () => {
    for (const k of Object.keys(ko)) expect(placeholders(en[k]), k).toEqual(placeholders(ko[k]));
  });

  it('messages.ts 가 펼쳐 넣고, 뒤에서 같은 키를 다시 정의해 덮지 않는다', () => {
    for (const [k, v] of Object.entries(ko)) expect((messages.ko as Record<string, string>)[k], k).toBe(v);
    for (const [k, v] of Object.entries(en)) expect((messages.en as Record<string, string>)[k], k).toBe(v);
  });

  it('화면이 쓰는 키는 모두 표에 있고, 표의 키는 모두 화면이 쓴다', () => {
    const used = new Set<string>();
    for (const file of USING_FILES) for (const m of src(file).matchAll(/'(lawLinkFind\.[A-Za-z0-9.]+)'/g)) used.add(m[1]);
    // 이름을 이어 붙여 만드는 키 — 까닭 배지(이름·풀이), 출처, 확정 방식, 관계 유형
    const reasons: ReasonId[] = ['explicit', 'abbr', 'alias', 'same', 'range', 'list', 'negated', 'review', 'unknown'];
    for (const id of reasons) used.add(`lawLinkFind.reason.${id}`).add(`lawLinkFind.reason.${id}Title`);
    for (const s of ['pattern', 'person', 'ai', 'unknown']) used.add(`lawLinkFind.source.${s}`);
    for (const m of ['single', 'bulk', 'unknown']) used.add(`lawLinkFind.method.${m}`);
    for (const type of RELATION_TYPES) used.add(`lawLinkFind.relation.${type}`);
    // 이어 붙이는 앞머리만 적힌 것은 키가 아니다
    const keys = [...used].filter((k) => !k.endsWith('.'));
    expect(keys.filter((k) => !(k in ko)).sort()).toEqual([]);
    expect(Object.keys(ko).filter((k) => !used.has(k)).sort()).toEqual([]);
  });

  it("미리 보기·확정 단추·안내의 글 — 요구(SRS LAW-26)가 정한 표현", () => {
    expect(ko['lawLinkFind.preview.candidates']).toBe('확정하면 개정 후보 {n}건이 생깁니다.');
    expect(ko['lawLinkFind.preview.noCandidates']).toBe('지금 생길 개정 후보는 없습니다.');
    expect(ko['lawLinkFind.bulk.button']).toBe('선택한 {n}건 확정');
    expect(ko['lawLinkFind.row.oneByOne']).toBe('하나씩 확인해 확정');
    expect(ko['lawLinkFind.mentions.policy']).toBe('법령 이름만 언급한 조문 {n}곳 — 그 법령이 개정되면 확인 알림을 받습니다.');
    expect(ko['lawLinkFind.open']).toBe('법령 인용 찾기');
    expect(ko['lawLinkFind.unregistered.register']).toBe('법령 등록');
  });

  it("제품 용어 — '연결'이라 하고 '매핑'·'자동 확정'·'실시간'을 쓰지 않는다. 사내 조문의 판은 '버전(vN)'으로 적는다", () => {
    for (const [k, v] of Object.entries(ko)) expect(v, k).not.toMatch(/매핑|자동\s*확정|실시간|리스크|위험/);
    for (const [k, v] of Object.entries(en)) expect(v, k).not.toMatch(/mapping|auto-?\s*confirm|real-?\s*time|\brisk/i);
    expect(ko['lawLinkFind.scanned.current']).toBe('시행 중인 버전(v{n})을 읽었습니다.');
    expect(ko['lawLinkFind.scanned.latest']).toBe('시행 중인 버전이 없어 가장 최근 버전(v{n})을 읽었습니다.');
    for (const k of Object.keys(ko).filter((key) => key.startsWith('lawLinkFind.scanned.'))) expect(ko[k], k).not.toMatch(/판\(|제\{n\}판/);
  });

  it('여는 곳의 풀이가 찾으면 확정까지 되는 것처럼 읽히지 않는다 — 확정은 사람이 골라서 한다(ADR-0021)', () => {
    for (const k of ['lawLinkFind.openHint', 'lawLinkFind.openFromPanelTitle']) {
      expect(ko[k], k).not.toMatch(/확정합니다/);
      expect(ko[k], k).toMatch(/골라서 한꺼번에 확정할 수 있습니다/);
      expect(en[k], k).toMatch(/choose/i);
      expect(en[k], k).not.toMatch(/and confirm/i);
    }
    expect(ko['lawLinkFind.desc']).toContain('추천을 확정해야 그 법령이 개정될 때 개정 후보가 생깁니다.');
  });

  it("읽는 본문을 '시행 중인 본문'이라고 못 박지 않는다 — 시행 중인 버전이 없는 조문은 가장 최근 버전을 읽는다", () => {
    for (const [k, v] of Object.entries(ko)) expect(v, k).not.toContain('시행 중인 본문');
    for (const [k, v] of Object.entries(en)) expect(v, k).not.toMatch(/text in force/i);
    expect(ko['lawLinkFind.empty.none']).toBe('조문 본문에서 법령 인용을 찾지 못했습니다.');
  });

  it('잘림 안내 — 일부만 보였다는 것과 나머지를 보는 길을 적고, 조문·추천 수를 숫자로 못 박지 않는다', () => {
    expect(ko['lawLinkFind.truncated']).toContain('일부만 보였습니다');
    expect(ko['lawLinkFind.truncated']).toContain('나머지가 이어서 보입니다');
    expect(ko['lawLinkFind.truncated']).toContain('자동 찾기');
    for (const text of [ko['lawLinkFind.truncated'], en['lawLinkFind.truncated']]) expect(text).not.toMatch(/\d/);
  });

  it('건너뛴 까닭 — 명시 인용만 골랐는데도 건너뛸 수 있는 경우(본문에서 인용이 사라짐)를 함께 적는다', () => {
    expect(ko['lawLinkFind.skip.notExplicit']).toBe('명시 인용이 아니거나 본문에서 인용이 사라짐 {n}건');
    expect(en['lawLinkFind.skip.notExplicit']).toMatch(/no longer cited/);
  });

  it('관계 유형 이름은 화면의 다른 곳(연결 추가 칸)과 같다', () => {
    for (const type of RELATION_TYPES) expect(ko[`lawLinkFind.relation.${type}`], type).toBe(RELATION_TYPE_LABEL[type]);
  });

  it('실패 문구에는 무엇을 하면 되는지를 적는다', () => {
    for (const k of ['lawLinkFind.scanFailed', 'lawLinkFind.preview.failed', 'lawLinkFind.confirmFailed', 'lawLinkFind.list.refreshFailed', 'lawLinkFind.article.failed', 'lawLinkFind.edit.failed']) {
      expect(ko[k], k).toMatch(/주세요|하세요/);
    }
    // 개정 후보를 만들지 못했을 때 — 어디서 무엇을 누르는지
    expect(ko['lawLinkFind.result.failed']).toContain('법령 화면');
    expect(ko['lawLinkFind.result.failed']).toContain("'개정 후보 만들기'");
  });
});

describe('새 화면 파일의 규칙 (T-166)', () => {
  it('문구를 코드에 직접 적지 않는다 — 주석 밖에 한글이 없다', () => {
    for (const file of NEW_FILES) {
      const lines = code(src(file))
        .split('\n')
        .filter((line) => /[가-힣]/.test(line));
      expect(lines, file).toEqual([]);
    }
  });

  it('파일마다 300줄 이하', () => {
    for (const file of [...NEW_FILES, `${WEB}/components/RegisterLawModal.tsx`]) {
      expect(src(file).split('\n').length, file).toBeLessThanOrEqual(300);
    }
  });

  it('부품 파일은 부품만 내보낸다 — 계산은 lib 에 둔다', () => {
    for (const file of NEW_FILES.filter((f) => f.endsWith('.tsx'))) {
      const exported = [...code(src(file)).matchAll(/^export (?:default )?(?:function|const) (\w+)/gm)].map((m) => m[1]);
      expect(exported.length, file).toBeGreaterThan(0);
      for (const name of exported) expect(name, file).toMatch(/^[A-Z]/);
    }
  });
});

describe('여는 곳 — 규정 상세의 더보기 메뉴와 조문 패널 (T-166)', () => {
  const t = (k: string, v?: Record<string, string | number>) => ((messages.ko as Record<string, string>)[k] ?? k).replace(/\{(\w+)\}/g, (_, n) => String(v?.[n] ?? `{${n}}`));
  const noop = () => undefined;
  const more = (role: string | null, canEdit: boolean, onLawFind: (() => void) | undefined = noop) =>
    moreMenu({ t, role, canEdit, policyId: 'P1', onReasons: noop, onCrossCompare: noop, onLawFind });

  it("관리자·편집자의 더보기 메뉴에 '법령 인용 찾기'가 있고, 누르면 넘겨받은 동작을 부른다", () => {
    for (const role of ['admin', 'editor']) {
      const items = more(role, true);
      expect(items.map((i) => i.key), role).toEqual(['reasons', 'crossCompare', 'lawFind', 'hierarchy', 'reimport']);
    }
    let opened = 0;
    const item = more('admin', true, () => {
      opened += 1;
    }).find((i) => i.key === 'lawFind');
    expect(item).toMatchObject({ kind: 'action', label: '법령 인용 찾기', hint: ko['lawLinkFind.openHint'] });
    if (item?.kind === 'action') item.onSelect();
    expect(opened).toBe(1);
  });

  it('열람자에게는 없다 — 편집 권한이 있다고 잘못 넘어와도, 역할을 모를 때도', () => {
    expect(more('viewer', false).map((i) => i.key)).not.toContain('lawFind');
    expect(more('viewer', true).map((i) => i.key)).not.toContain('lawFind');
    expect(more(null, true).map((i) => i.key)).not.toContain('lawFind');
    expect(more('admin', false).map((i) => i.key)).not.toContain('lawFind');
  });

  it('여는 동작을 넘기지 않은 화면에는 항목을 두지 않는다', () => {
    expect(moreMenu({ t, role: 'admin', canEdit: true, policyId: 'P1', onReasons: noop, onCrossCompare: noop }).map((i) => i.key)).not.toContain('lawFind');
  });

  it('규정 상세가 메뉴와 조문 패널 두 곳에서 창을 열고, 창은 관리자·편집자에게만 그린다', () => {
    const page = src(`${WEB}/pages/PolicyDetailPage.tsx`);
    expect(page).toContain("import PolicyLawFindModal from '../components/law-links/PolicyLawFindModal';");
    expect(page).toContain('onLawFind: () => setShowLawFind(true)');
    // 조문 패널을 그리는 두 곳 — 여는 길과, 창이 떠 있는지(패널에 남은 찾기 결과를 지운다)
    expect(page.split('onFindPolicy={() => setShowLawFind(true)} policyFindOpen={showLawFind} />')).toHaveLength(3);
    expect(page.split('<LawLinksPanel ')).toHaveLength(3);
    expect(page).toMatch(/\{showLawFind && canEdit && policy && \(\s*<PolicyLawFindModal\s+policyId=\{policy\.id\}/);
    // '조문 열기' — 창을 닫고 그 조문으로 간다
    expect(page).toMatch(/onOpenArticle=\{\(articleId\) => \{\s*setShowLawFind\(false\);\s*jumpToArticle\(articleId\);\s*\}\}/);
  });

  it('조문 패널의 연결 조회 키는 확정 뒤 무효화가 닿는 앞머리를 쓴다', () => {
    expect(src(`${WEB}/components/LawLinksPanel.tsx`)).toContain("const linksKey = ['law-links', 'by-article', articleId, currentVersionId];");
  });

  it('조문 패널의 찾기 결과는 그 조문을 보는 동안만 둔다 — 다른 조문으로 옮기거나 규정 전체 찾기 창이 뜨면 지운다(브라우저 확인으로 동작을 봤다)', () => {
    const panel = src(`${WEB}/components/LawLinksPanel.tsx`);
    expect(panel).toContain('const found = suggestMutation.variables === articleId ? suggestMutation : null;');
    expect(panel).toContain('useEffect(() => resetFound(), [articleId, policyFindOpen, resetFound]);');
    // 패널에서 법령을 등록하면 그 조문을 다시 찾는다. 등록 창은 누른 뒤에야 뜨므로 브라우저 없이는 눌러 볼 수 없다 —
    // 등록 창이 끝났다고 알리는 것(onRegistered)은 lawLinkFindPress 시험이, 이 두 줄이 그것을 다시 찾기에 잇는 것은 글자로 묶는다
    expect(panel).toContain('onRescan={() => suggestMutation.mutate(articleId)}');
    expect(src(`${WEB}/components/law-links/ArticleFindResult.tsx`)).toContain(
      '<RegisterLawModal initialQuery={registerName} onClose={() => setRegisterName(null)} onRegistered={onRescan} />',
    );
  });

  it('창은 조회·요청을 흐름이 정한 설정으로 걸고, 흐름이 준 것을 그린다 — 브라우저 없이는 잴 수 없는 줄만 글자로 묶는다', () => {
    // 설정과 흐름의 동작은 lawLinkFindQueries·lawLinkFindFlow 시험이 재고, 창의 단추가 실제로 내보내는 요청은 lawLinkFindPress 시험이 잰다.
    // 여기서는 창이 그 설정을 어느 훅에 거는지, 글쇠를 어디에 잇는지만 본다(바꿔 걸면 미리 보기 대신 확정이 나간다)
    const modal = code(src(`${WEB}/components/law-links/PolicyLawFindModal.tsx`));
    for (const line of [
      'const scan = useQuery(policyScanQuery(qc, policyId, openId));',
      'const list = useQuery(suggestedListQuery(policyId, scan.data !== undefined));',
      'const preview = useMutation(bulkPreviewMutation());',
      'const confirm = useMutation(bulkConfirmMutation(qc));',
      'const keyDown = useLatest(model.onKeyDown);',
      'const onKey = (e: KeyboardEvent) => keyDown.current(e);',
      "window.addEventListener('keydown', onKey);",
      '<PolicyLawFindView {...model.view}>',
      '{model.bulk && <BulkConfirmDialog {...model.bulk} />}',
      '{model.register && <RegisterLawModal {...model.register} />}',
    ]) {
      expect(modal.split(line), line).toHaveLength(2);
    }
    // 조회·요청을 창 안에서 따로 만들지 않는다 — 설정은 한 곳(lib/lawLinkFindFlow)에만 있다
    expect(modal).not.toMatch(/queryFn|mutationFn|lawLinkFindApi/);
    expect(modal.match(/useQuery\(|useMutation\(/g)).toHaveLength(4);
  });
});
