import { compileLawDictionary, type LawDictEntry } from '../apps/api/src/law-links/law-citation-dict';
import { findLawCitations } from '../apps/api/src/law-links/law-citation-find';
import { refNodeKey } from '../apps/api/src/law-links/law-citation-refs';
import { type LawArticleIndex, resolveCitations } from '../apps/api/src/law-links/law-citation-resolve';

/** 인용 찾기 단위 시험(T-165)이 함께 쓰는 사전과 도우미 */
export const LAWS: LawDictEntry[] = [
  { id: 'labor', lawName: '근로기준법' },
  { id: 'labor-decree', lawName: '근로기준법 시행령' },
  { id: 'commerce', lawName: '상법' },
  { id: 'civil', lawName: '민법' },
  { id: 'privacy', lawName: '개인정보 보호법' },
  { id: 'equal', lawName: '남녀고용평등과 일ㆍ가정 양립 지원에 관한 법률', shortTitle: '남녀고용평등법' },
  { id: 'medical', lawName: '의료법' },
];

const DICT = compileLawDictionary(LAWS);

/** 본문(과 메모)을 훑어 견주기 쉬운 모양으로 — 조 단위 인용은 '법령 id nodeKey', 미등록 법령은 '?이름 nodeKey' */
export function scan(text: string | (string | null)[], laws: LawDictEntry[] = LAWS) {
  const found = findLawCitations(Array.isArray(text) ? text : [text], laws === LAWS ? DICT : compileLawDictionary(laws));
  const lawOf = (g: (typeof found.groups)[number]) => (g.target.kind === 'registered' ? g.target.hits.map((h) => h.law.id).join('+') : `?${g.target.name}`);
  return {
    found,
    cites: found.groups.flatMap((g) => g.refs.map((r) => `${lawOf(g)} ${refNodeKey(r.ref)}`)),
    evidences: found.groups.flatMap((g) => g.refs.map((r) => r.evidenceText)),
    mentions: found.mentions.map((m) => `${m.law.id}: ${m.evidenceText}`),
    unregistered: found.unregistered,
  };
}

/** 법령마다 있는 조항 — 법령조항 id 는 '법령 id:nodeKey' */
export function articleIndex(keys: Record<string, string[]>): LawArticleIndex {
  return new Map(Object.entries(keys).map(([lawId, nodeKeys]) => [lawId, new Map(nodeKeys.map((k) => [k, `${lawId}:${k}`]))]));
}

/** 훑어서 법령조항에 이은 결과 — 법령조항 id 로 찾는다 */
export function resolved(text: string | (string | null)[], keys: Record<string, string[]>, laws: LawDictEntry[] = LAWS) {
  const { citations, scanned } = resolveCitations(scan(text, laws).found.groups, articleIndex(keys));
  return { citations, scanned, ids: citations.map((c) => c.lawArticleId), of: (id: string) => citations.find((c) => c.lawArticleId === id) };
}
