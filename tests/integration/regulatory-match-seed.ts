import { randomInt, randomUUID } from 'crypto';
import { todayDateOnly, toDateOnlyString } from '../../apps/api/src/common/date-only';
import { compareKey } from '../../apps/api/src/regulatory/regulatory-view';
import { sql } from './race';

/**
 * 입법 동향 회사별 맞추기 시험의 씨앗 (T-242) — 수집(T-241)이 저장하는 모양대로 문서·변경 기록을 SQL 로 심는다.
 *
 * 문서·변경 기록·등록 법령은 회사 공용이라 시험이 끝나면 지워야 한다(남으면 다른 시험의 맞추기·법령 동기화 순서가 바뀐다).
 * 문서는 `external_id` 접두사로, 법령은 이 씨앗의 법령원으로 찾아 지운다. 제목·법령명에는 실행마다 다른 꼬리표(`tag`)를 넣어
 * 다른 시험·실데이터와 겹치지 않게 한다. 쿼리는 모았다가 `flush()` 에서 한 번에 보낸다(psql 을 문서마다 띄우지 않는다).
 */

const DAY_MS = 86_400_000;
/** 오늘(한국 날짜)에서 n 일 뒤의 YYYY-MM-DD — 음수면 과거 */
export const dayFromToday = (n: number) => toDateOnlyString(new Date(todayDateOnly().getTime() + n * DAY_MS));

const text = (v: string | null | undefined) => (v == null ? 'NULL' : `'${v.replace(/'/g, "''")}'`);
const date = (n: number | null | undefined) => (n == null ? 'NULL' : `'${dayFromToday(n)}'`);
const token = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export interface BillSeed {
  title: string;
  /** 제목에서 뽑은 법률명 — null 이면 못 뽑은 문서 */
  lawName?: string | null;
  revisionType?: string | null;
  stage?: string;
  /** 날짜는 모두 '오늘에서 n 일'(음수면 과거) */
  proposed?: number | null;
  /** 지금 단계에 든 날 — 주지 않으면 제안일 */
  stageDay?: number | null;
  plenary?: number | null;
  promulgated?: number | null;
  result?: string | null;
}

export interface LawSeed {
  title: string;
  /** 법제처 법령ID */
  externalLawId?: string | null;
  revisionType?: string | null;
  promulgated?: number;
  effective?: number | null;
}

export class RegulatorySeed {
  readonly tag = token();
  /** 문서 `external_id` 의 접두사 — 정리할 때 이것으로 찾는다 */
  readonly prefix = `it-reg-${this.tag}-`;
  private readonly sourceId = randomUUID();
  private readonly pending: string[] = [];
  private seq = 0;

  constructor() {
    this.pending.push(
      `INSERT INTO law_sources (id, code, name, base_url, updated_at) VALUES ('${this.sourceId}', 'it-${this.sourceId.slice(0, 8)}', '통합테스트', 'http://example.test', now());`,
    );
  }

  /** 실제와 겹치지 않는 법령ID(9 로 시작) */
  lawIdNo(): string {
    return `9${randomInt(10_000_000, 99_999_999)}`;
  }

  /** 모아 둔 쿼리를 보낸다 */
  flush(): void {
    if (!this.pending.length) return;
    const batch = this.pending.splice(0).join('\n');
    sql(batch);
  }

  /** 국회 법률안 문서 */
  bill(o: BillSeed): string {
    const id = randomUUID();
    const stage = o.stage ?? 'proposed';
    const proposed = o.proposed === undefined ? -1 : o.proposed;
    const stageDay = o.stageDay === undefined ? proposed : o.stageDay;
    this.pending.push(`
      INSERT INTO regulatory_documents (id, source, external_id, doc_type, title, law_name, law_name_key, revision_type, stage, stage_date, result,
        bill_no, proposer_kind, proposer, committee, proposed_date, plenary_date, promulgated_date, fingerprint)
      VALUES ('${id}', 'assembly_bill', '${this.prefix}${(this.seq += 1)}', 'bill', ${text(o.title)}, ${text(o.lawName)},
        ${text(o.lawName == null ? null : compareKey(o.lawName))}, ${text(o.revisionType === undefined ? '일부개정' : o.revisionType)}, '${stage}', ${date(stageDay)},
        ${text(o.result)}, '22${randomInt(10_000, 99_999)}', '의원', '시험의원 등 10인', '시험위원회', ${date(proposed)}, ${date(o.plenary)}, ${date(o.promulgated)}, 'fp-${id.slice(0, 8)}');`);
    return id;
  }

  /** 법제처 공포 법령 문서 — 단계는 늘 공포, 지금 단계의 날은 공포일 */
  law(o: LawSeed): string {
    const id = randomUUID();
    const promulgated = o.promulgated ?? -1;
    this.pending.push(`
      INSERT INTO regulatory_documents (id, source, external_id, doc_type, title, law_name, law_name_key, external_law_id, revision_type, stage, stage_date,
        ministry, law_type, promulgation_no, promulgated_date, effective_date, fingerprint)
      VALUES ('${id}', 'moleg_law', '${this.prefix}${(this.seq += 1)}', 'law', ${text(o.title)}, ${text(o.title)}, ${text(compareKey(o.title))},
        ${text(o.externalLawId === undefined ? this.lawIdNo() : o.externalLawId)}, ${text(o.revisionType === undefined ? '일부개정' : o.revisionType)}, 'promulgated',
        ${date(promulgated)}, '시험부', '법률', '2${randomInt(1000, 9999)}', ${date(promulgated)}, ${date(o.effective === undefined ? 10 : o.effective)}, 'fp-${id.slice(0, 8)}');`);
    return id;
  }

  /** 처음 본 문서의 변경 기록 — 아직 맞추지 않은 것으로 심는다 */
  newEvent(documentId: string, stage = 'proposed'): void {
    this.pending.push(`INSERT INTO regulatory_change_events (id, document_id, kind, to_stage) VALUES ('${randomUUID()}', '${documentId}', 'new', '${stage}');`);
  }

  /** 단계가 바뀌었다 — 문서의 단계를 고치고 변경 기록을 남긴다(감지 시각은 지금). 기록 id 를 돌려준다 */
  stageChange(documentId: string, from: string, to: string, o: { plenary?: number } = {}): string {
    const id = randomUUID();
    this.pending.push(`
      UPDATE regulatory_documents SET stage = '${to}', stage_date = '${dayFromToday(0)}', last_changed_at = now()${o.plenary === undefined ? '' : `, plenary_date = ${date(o.plenary)}`}
        WHERE id = '${documentId}';
      INSERT INTO regulatory_change_events (id, document_id, kind, from_stage, to_stage) VALUES ('${id}', '${documentId}', 'stage', '${from}', '${to}');`);
    return id;
  }

  /** 등록 법령 하나와 그 조문 — 연결·언급의 대상 */
  registerLaw(lawName: string, externalLawId: string | null, articles = 1): { id: string; articles: string[] } {
    const id = randomUUID();
    const ids = Array.from({ length: articles }, () => randomUUID());
    this.pending.push(`
      INSERT INTO laws (id, source_id, external_id, external_law_id, law_name, effective_date, updated_at)
        VALUES ('${id}', '${this.sourceId}', 'r${(this.seq += 1)}-${this.tag}', ${text(externalLawId)}, ${text(lawName)}, '2020-01-01', now());
      INSERT INTO law_articles (id, law_id, node_key, article_no, clause_no, label, content, version_key, sort_order, updated_at) VALUES
        ${ids.map((a, i) => `('${a}', '${id}', '${i + 1}//', ${i + 1}, NULL, '제${i + 1}조', '제${i + 1}조 본문', 'v1:${i + 1}', ${i + 1}, now())`).join(',\n        ')};`);
    return { id, articles: ids };
  }

  /** 법령 관계 — 확정·추천·반려를 골라 심는다(자동 찾기를 거치지 않는다) */
  link(tenantId: string, lawArticleId: string, articleId: string, state: 'confirmed' | 'suggested' | 'rejected'): void {
    this.pending.push(`INSERT INTO law_links (id, tenant_id, law_article_id, article_id, relation_type, confirm_state, updated_at)
      VALUES ('${randomUUID()}', '${tenantId}', '${lawArticleId}', '${articleId}', 'citation', '${state}', now());`);
  }

  /** 법령 단위 언급 — 조 번호 없이 법령만 언급한 조문 */
  mention(tenantId: string, articleId: string, lawId: string): void {
    this.pending.push(`INSERT INTO law_mentions (id, tenant_id, article_id, law_id, evidence_text, updated_at)
      VALUES ('${randomUUID()}', '${tenantId}', '${articleId}', '${lawId}', '시험 문장', now());`);
  }

  /**
   * 법률안 여러 건과 그 '새 문서' 변경 기록을 한 번에 심는다 — 제목은 `<word> 대량 법률안 <n>`.
   * 변경 기록의 감지 시각은 모두 같다(한 시간 전): 맞추기가 감지 시각이 같은 기록을 id 순으로 이어 읽는지도 함께 본다
   */
  bulkBills(count: number, word: string): void {
    this.flush();
    sql(`
      INSERT INTO regulatory_documents (id, source, external_id, doc_type, title, revision_type, stage, stage_date, proposed_date, fingerprint)
      SELECT gen_random_uuid()::text, 'assembly_bill', '${this.prefix}bulk-' || n, 'bill', ${text(word)} || ' 대량 법률안 ' || n, '일부개정', 'proposed',
        '${dayFromToday(-1)}', '${dayFromToday(-1)}', 'fp-bulk-' || n
      FROM generate_series(1, ${count}) AS n;
      INSERT INTO regulatory_change_events (id, document_id, kind, to_stage, detected_at)
      SELECT gen_random_uuid()::text, id, 'new', 'proposed', now() - interval '60 minutes'
      FROM regulatory_documents WHERE external_id LIKE '${this.prefix}bulk-%';`);
  }

  /** 대량으로 심은 법률안 가운데 앞 `count` 건의 단계를 바꾸고 변경 기록을 남긴다 — 감지 시각은 `minutesAgo` 분 전(기본 지금) */
  bulkStageChange(count: number, from: string, to: string, minutesAgo = 0): void {
    const picked = `external_id LIKE '${this.prefix}bulk-%' AND substring(external_id from '[0-9]+$')::int <= ${count}`;
    sql(`
      UPDATE regulatory_documents SET stage = '${to}', stage_date = '${dayFromToday(0)}', last_changed_at = now() WHERE ${picked};
      INSERT INTO regulatory_change_events (id, document_id, kind, from_stage, to_stage, detected_at)
      SELECT gen_random_uuid()::text, id, 'stage', '${from}', '${to}', now() - interval '${minutesAgo} minutes' FROM regulatory_documents WHERE ${picked};`);
  }

  /** 이 씨앗 문서의 변경 기록을 다시 '맞추지 않음'으로 — 실패한 실행 뒤 다음 실행이 같은 기록을 다시 보는 상황 */
  resetMatched(): void {
    sql(`UPDATE regulatory_change_events SET matched_at = NULL WHERE document_id IN (SELECT id FROM regulatory_documents WHERE external_id LIKE '${this.prefix}%');`);
  }

  /** 이 씨앗 문서 가운데 아직 맞추지 않은 변경 기록 수 */
  unmatched(): number {
    this.flush();
    return Number(sql(`SELECT count(*) FROM regulatory_change_events WHERE matched_at IS NULL AND document_id IN (SELECT id FROM regulatory_documents WHERE external_id LIKE '${this.prefix}%');`));
  }

  /** 심은 것을 모두 지운다 — 문서(변경 기록·검토 항목이 함께 지워진다), 법령(조문·연결·언급이 함께 지워진다), 법령원 */
  cleanup(): void {
    this.pending.length = 0;
    // 검토 항목을 먼저 지운다 — 문서를 지우면 항목이 따라 지워지지만(FK), 문서마다 항목 표를 훑어 문서가 많으면 오래 걸린다
    sql(`
      DELETE FROM regulatory_review_items WHERE document_id IN (SELECT id FROM regulatory_documents WHERE external_id LIKE '${this.prefix}%');
      DELETE FROM regulatory_documents WHERE external_id LIKE '${this.prefix}%';
      DELETE FROM law_links WHERE law_article_id IN (SELECT id FROM law_articles WHERE law_id IN (SELECT id FROM laws WHERE source_id = '${this.sourceId}'));
      DELETE FROM laws WHERE source_id = '${this.sourceId}';
      DELETE FROM law_sources WHERE id = '${this.sourceId}';
    `);
  }
}

/** 회사의 입법 동향 알림 수 — 사용자 id 를 주면 그 사람 것만 */
export function trendNoticeCount(tenantId: string, userId?: string): number {
  return Number(
    sql(`SELECT count(*) FROM user_notifications WHERE tenant_id = '${tenantId}' AND kind = 'legislative_trend'${userId ? ` AND user_id = '${userId}'` : ''};`),
  );
}

/** 회사의 검토 항목 수 */
export function reviewItemCount(tenantId: string): number {
  return Number(sql(`SELECT count(*) FROM regulatory_review_items WHERE tenant_id = '${tenantId}';`));
}

/** 꼬리표와 겹치지 않는 낱말 — 키워드 시험의 제목에 쓴다 */
export const randomWord = token;

/** 회사의 가장 최근 입법 동향 알림(제목·본문) — 없으면 null */
export function latestTrendNotice(tenantId: string): { title: string; body: string } | null {
  const row = sql(
    `SELECT json_build_object('title', title, 'body', body) FROM user_notifications WHERE tenant_id = '${tenantId}' AND kind = 'legislative_trend' ORDER BY created_at DESC, id DESC LIMIT 1;`,
  );
  return row ? (JSON.parse(row) as { title: string; body: string }) : null;
}
