// T-207 ⑤ 실측 — api 로그의 '질문 기록 <id> — 넘어간 시도: …' 줄(apps/api/src/ask/ask-failure.ts logTried)을 기록 id 로
// 모으고 모델별로 센다. 무료 제공사는 칸을 못 채운 답을 다음 모델로 다시 받아 화면 모양은 늘 같으므로, 모델이 모양을
// 지켰는지는 이 줄로만 안다. 네트워크·파일을 건드리지 않는 순수 함수다. 로그는 운영 서버에서 받는다(런북 7-9-1 9번).

const LINE = /질문 기록 ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) — 넘어간 시도: (.+?)\s*$/;
/** Nest 로그의 색 코드(ESC[..m) — NO_COLOR 를 주지 않으면 docker 로그에도 붙는다 */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/**
 * 로그 글 → 기록 id 별 넘어간 시도 목록(같은 id 가 두 번이면 뒤 줄, '없음'이면 빈 목록). 서버는 기록마다 한 줄을 남긴다 —
 * 줄이 없는 기록은 받은 로그가 그 시각을 덮지 못한 것이다. 색 코드와 compose 의 '컨테이너 |' 머리는 상관없다
 */
export function triedByRecord(text) {
  const out = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = LINE.exec(line.replace(ANSI, ''));
    if (m) out.set(m[1], m[2] === '없음' ? [] : m[2].split(', ').map((s) => s.trim()).filter(Boolean));
  }
  return out;
}

/**
 * 넘어간 시도 하나('단계 모델 까닭') — 까닭을 형식(형식 미달·JSON 아님·길이 제한)·한도·시간·허용 밖·그 밖으로 가른다.
 * 단계의 시간 상한('answer 시간 상한')은 모델이 없다
 */
export function triedKind(entry) {
  const m = /^(select|answer) (\S+) (.+)$/.exec(String(entry ?? ''));
  if (!m) return { step: '', model: '-', kind: 'other', reason: String(entry ?? '') };
  const [, step, model, reason] = m;
  if (model === '시간' && reason === '상한') return { step, model: '-', kind: 'time', reason: '시간 상한' };
  const kind = /형식 미달|JSON 아님|길이 제한/.test(reason)
    ? 'format'
    : /한도/.test(reason)
      ? 'limit'
      : /시간 초과/.test(reason)
        ? 'time'
        : /허용 밖/.test(reason)
          ? 'offlist'
          : 'other';
  return { step, model, kind, reason };
}

/**
 * api 로그를 실행 결과에 맞춘다 — 기록 id 가 있는 행은 logged(그 id 의 줄이 있는가)와 tried(넘어간 시도, 줄이 없으면 null),
 * 기록 id 가 없는 행은 logged·tried 가 null. missing 은 줄을 찾지 못한 기록 수 — 줄이 없는 것을 '첫 모델이 받았다'로 세지 않는다.
 * 이 실행의 기록 id 가 아닌 줄은 unmatched 로 따로 돌려준다. 받은 rows 는 고치지 않고 새 행을 돌려준다
 */
export function mergeTried(rows, text) {
  const byId = triedByRecord(text);
  const ids = new Set(rows.map((r) => r.recordId).filter(Boolean));
  const merged = rows.map((r) =>
    r.recordId ? { ...r, logged: byId.has(r.recordId), tried: byId.get(r.recordId) ?? null } : { ...r, logged: null, tried: null },
  );
  return {
    rows: merged,
    missing: merged.filter((r) => r.logged === false).length,
    unmatched: [...byId.entries()].filter(([id]) => !ids.has(id)).map(([, tried]) => tried),
  };
}

/**
 * 단계·모델별 넘어간 시도 수 — 조 고르기(select)와 답하기(answer)를 나눈다(답 모양은 답하기 단계의 형식 미달로 본다).
 * 형식 미달이 많은 순
 */
export function modelTally(rows) {
  const by = new Map();
  for (const r of rows) {
    for (const e of r.tried ?? []) {
      const t = triedKind(e);
      const key = `${t.step}\u0000${t.model}`;
      const c = by.get(key) ?? { step: t.step || '-', model: t.model, format: 0, limit: 0, time: 0, offlist: 0, other: 0 };
      c[t.kind] += 1;
      by.set(key, c);
    }
  }
  return [...by.values()].sort((a, b) => b.format - a.format || a.step.localeCompare(b.step) || a.model.localeCompare(b.model));
}

/** 단계·모델별 표(마크다운) */
export function modelTable(tally) {
  const head = '| 단계 | 모델 | 형식 미달 | 한도 | 시간 | 허용 밖 제공사 | 그 밖 |';
  const lines = tally.map((t) => `| ${t.step} | ${t.model} | ${t.format} | ${t.limit} | ${t.time} | ${t.offlist} | ${t.other} |`);
  return [head, `|${'---|'.repeat(7)}`, ...lines].join('\n');
}
