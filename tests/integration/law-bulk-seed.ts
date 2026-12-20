import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { api } from './helpers';
import { dropLaws, hangulName, quote } from './evidence-seed';
import { sql } from './race';

/**
 * T-166(규정 단위 찾기·한꺼번에 확정) 통합 시험이 함께 쓰는 자료 — 법령·변경 이벤트·규정을 DB 에 직접 심는다(법제처 없이 돈다).
 * 법령은 회사 공용이라 끝나면 지운다(`dropSeededLaws`) — 남으면 다른 시험의 인용 찾기 사전과 법령 동기화 순서에 끼어든다.
 */

/** 한국 날짜 — 서버의 "오늘"(todayDateOnly)이 한국 날짜다 */
export const day = (offset: number) => new Date(Date.now() + 9 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

export interface SeededLaw {
  id: string;
  sourceId: string;
  /** 숫자 없는 한글 이름 — 인용 찾기 사전이 본문에서 찾는다 */
  name: string;
  /** nodeKey('3//', '3/1/') → 법령조항 id */
  la: Record<string, string>;
}

/** 법령 하나 — 조 1..n 과 조마다 제1항 */
export function seedLaw(prefix: string, n: number): SeededLaw {
  const law: SeededLaw = { id: randomUUID(), sourceId: randomUUID(), name: hangulName(prefix), la: {} };
  const rows: string[] = [];
  for (let jo = 1; jo <= n; jo += 1) {
    for (const hang of [null, 1]) {
      const key = `${jo}/${hang ?? ''}/`;
      law.la[key] = randomUUID();
      const label = `제${jo}조${hang ? `제${hang}항` : ''}`;
      rows.push(`('${law.la[key]}', '${law.id}', '${key}', ${jo}, ${hang ?? 'NULL'}, NULL, '${label}', '${label} 본문', 'v1:${key}', ${rows.length + 1}, now())`);
    }
  }
  sql(`
    INSERT INTO law_sources (id, code, name, base_url, updated_at) VALUES ('${law.sourceId}', 'it-${law.sourceId.slice(0, 8)}', '통합테스트', 'http://example.test', now());
    INSERT INTO laws (id, source_id, external_id, external_law_id, law_name, effective_date, updated_at)
      VALUES ('${law.id}', '${law.sourceId}', '900166', '990166', ${quote(law.name)}, '${day(30)}', now());
    INSERT INTO law_articles (id, law_id, node_key, article_no, clause_no, item_no, label, content, version_key, sort_order, updated_at) VALUES
      ${rows.join(',\n      ')};
  `);
  return law;
}

/** 변경 이벤트 — [조항 nodeKey, 법령 시행일(오늘 + 며칠)]. 동기화가 이미 처리한 것으로 심는다(처리 시각 ≠ 감지 시각). 이벤트 id 를 돌려준다 */
export function seedEvents(law: SeededLaw, rows: [nodeKey: string, offsetDays: number][]): string[] {
  const ids = rows.map(() => randomUUID());
  const values = rows.map(
    ([key, offset], i) =>
      `('${ids[i]}', '${law.id}', '${law.la[key]}', '${key}', 'modified', '옛 문구', '새 문구', '${day(offset)}', 'poll', now() - interval '1 day', now())`,
  );
  sql(`INSERT INTO law_change_events (id, law_id, law_article_id, node_key, change_type, before_content, after_content, law_effective_date, received_via, detected_at, amendments_processed_at)
       VALUES ${values.join(',\n       ')};`);
  return ids;
}

/** 심은 법령과 거기 걸린 후보·연결·언급을 지운다 */
export function dropSeededLaws(laws: SeededLaw[]) {
  if (!laws.length) return;
  dropLaws(laws.map((l) => l.id));
  sql(`DELETE FROM law_sources WHERE id IN (${laws.map((l) => `'${l.sourceId}'`).join(',')});`);
}

export interface SeededPolicy {
  policyId: string;
  chapterId: string;
  /** 조 번호 순(제1조부터) */
  articleIds: string[];
}

/**
 * 규정 하나 — 조 1..n(제목 '조문N')과 조마다 시행 중인 판(2020-01-01 시행). 본문은 `contents` 순서대로다.
 * 화면을 거치지 않고 심는다 — 조문 수가 많은 시험(50개·301개)이 요청 수백 번을 보내지 않게
 */
export function seedPolicy(tenantId: string, code: string, title: string, contents: string[]): SeededPolicy {
  const p: SeededPolicy = { policyId: randomUUID(), chapterId: randomUUID(), articleIds: contents.map(() => randomUUID()) };
  const articles = p.articleIds.map((id, i) => `('${id}', '${p.chapterId}', ${i + 1}, '조문${i + 1}', now())`);
  const versions = p.articleIds.map((id, i) => `('${randomUUID()}', '${id}', 1, ${quote(contents[i])}, 'published', '2020-01-01', now())`);
  sql(`
    INSERT INTO policies (id, tenant_id, code, title, updated_at) VALUES ('${p.policyId}', '${tenantId}', ${quote(code)}, ${quote(title)}, now());
    INSERT INTO chapters (id, policy_id, number, title, suppress_header, updated_at) VALUES ('${p.chapterId}', '${p.policyId}', 1, '본문', true, now());
    INSERT INTO articles (id, chapter_id, number, title, updated_at) VALUES ${articles.join(', ')};
    INSERT INTO article_versions (id, article_id, version_num, content, status, effective_date, updated_at) VALUES ${versions.join(', ')};
  `);
  return p;
}

export interface LinkRow {
  id: string;
  article: string;
  la: string;
  state: string;
  method: string | null;
  src: string | null;
  detail: { rule?: string; via?: string; explicit?: boolean; negated?: boolean; carried?: boolean } | null;
  by: string | null;
  at: string | null;
  conf: number | null;
}

/** 회사의 연결을 DB 에서 그대로 — 조문·법령조항 순 */
export function linksOf(tenantId: string, articleIds: string[]): LinkRow[] {
  if (!articleIds.length) return [];
  return JSON.parse(
    sql(`SELECT coalesce(json_agg(json_build_object('id', id, 'article', article_id, 'la', law_article_id, 'state', confirm_state, 'method', confirm_method,
           'src', suggest_source, 'detail', suggest_detail, 'by', confirmed_by, 'at', confirmed_at, 'conf', confidence) ORDER BY article_id, law_article_id), '[]')
         FROM law_links WHERE tenant_id='${tenantId}' AND article_id IN (${articleIds.map((id) => `'${id}'`).join(',')});`),
  );
}

/** 회사의 개정 후보 — 조문 id 와 근거 기록의 연결 부분 */
export function candidatesOf(tenantId: string): { article: string; event: string; link: Record<string, any> }[] {
  return JSON.parse(
    sql(`SELECT coalesce(json_agg(json_build_object('article', article_id, 'event', change_event_id, 'link', rationale->'link') ORDER BY article_id, change_event_id), '[]')
         FROM amendment_candidates WHERE tenant_id='${tenantId}';`),
  );
}

/**
 * 다른 사람의 긴 트랜잭션 흉내 — psql 세션 하나가 `lockSql` 로 행을 잡고 `seconds` 초 머문다. 기다리지 않고 돌려준다
 * (`race.ts` 의 `sql` 은 끝날 때까지 시험을 세운다). `holding` 은 그 세션이 행을 잡았을 때 — 세션이 알림(NOTICE)으로 알려 준다.
 * psql 을 새로 띄워 확인하면 한 번에 0.3~0.9초씩 잡은 시간을 써서, 장비가 바쁘면 뒤 요청이 기다림 한도를 채우기 전에 풀린다.
 * `held` 가 그렇게 새로 띄워 묻는 옛 길이다 — 잡은 시간이 넉넉한 시험은 이것으로 기다려도 된다. `done` 은 그 세션이 끝난 때
 */
export function holdRows(name: string, lockSql: string, seconds: number) {
  const app = `t166_${name}`;
  const child = spawn('docker', ['compose', 'exec', '-T', 'postgres', 'sh', '-c', 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -q -v ON_ERROR_STOP=1 -f -'], {
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let log = '';
  const done = new Promise<void>((resolve) => child.on('exit', () => resolve()));
  const holding = new Promise<void>((resolve, reject) => {
    child.stderr.on('data', (chunk: Buffer) => {
      log += String(chunk);
      if (log.includes(`${app}:held`)) resolve();
    });
    void done.then(() => reject(new Error(`${app} 세션이 행을 잡기 전에 끝났다 — ${log.trim().slice(-300)}`)));
  });
  // 잡기 전에 끝난 것은 `holding` 을 기다리는 쪽이 받는다 — 기다리는 곳이 없을 때 받는 곳 없는 거부가 되지 않게
  holding.catch(() => undefined);
  child.stdin.end(`BEGIN; SET LOCAL application_name = '${app}'; ${lockSql}; DO $held$ BEGIN RAISE NOTICE '${app}:held'; END $held$; SELECT pg_sleep(${seconds}); COMMIT;`);
  const held = () => Number(sql(`SELECT count(*) FROM pg_stat_activity WHERE application_name = '${app}' AND wait_event = 'PgSleep';`)) > 0;
  return { done, holding, held };
}

/** 이 사람이 받은 개정 후보 알림 */
export const lawNotes = async (token: string): Promise<{ title: string; body: string; link: string }[]> =>
  (await api('/notifications', { token })).body.filter((n: { kind: string }) => n.kind === 'law_amendment');
