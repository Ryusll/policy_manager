-- 규정 질문 실측(T-207 ⑤, 읽기 전용) — 실측 시간대 질문 기록의 답한 모델과 결과. 실측 보고서(scripts/ask-eval)의 기록 id 와
-- 맞춰 본다. API 는 답한 모델을 내보내지 않는다(질문 기록의 model 칸에만 있다).
-- 질문·답 내용은 출력하지 않는다(회사 코드·기록 id·시각·모델·결과·실패 문구 앞부분·토큰 수만).
--
--   ORACLE_SSH=ubuntu@<서버주소> bash scripts/oracle/run-readonly-sql.sh scripts/oracle/sql/t207-ask-eval-models.sql \
--     since=<보고서 머리의 --since 값> until=<--until 값> tenant=<시연 회사 코드>
--
-- 변수를 주지 않으면 최근 하루·모든 회사다. 시각은 UTC(끝의 Z)로 준다.
\if :{?since}
\else
\set since ''
\endif
\if :{?until}
\else
\set until ''
\endif
\if :{?tenant}
\else
\set tenant ''
\endif

BEGIN TRANSACTION READ ONLY;

-- created_at 은 UTC 로 저장된다 — 접속의 시간대와 상관없이 UTC 끼리 견준다
SELECT t.slug                                   AS 회사_코드,
       l.id                                     AS 기록_id,
       l.created_at                             AS 시각_utc,
       l.model                                  AS 답한_모델,
       CASE WHEN l.answerable THEN 'answered'
            WHEN l.reason IS NOT NULL THEN l.reason
            WHEN l.failure IS NOT NULL THEN 'failed'
            ELSE '-' END                        AS 결과,
       left(split_part(l.failure, ' — ', 1), 60) AS 실패_앞부분,
       l.input_tokens                           AS 입력_토큰,
       l.output_tokens                          AS 출력_토큰
  FROM ai_qa_logs l
  JOIN tenants t ON t.id = l.tenant_id
 WHERE l.created_at >= coalesce(nullif(:'since', '')::timestamptz AT TIME ZONE 'UTC', (now() AT TIME ZONE 'UTC') - interval '1 day')
   AND l.created_at <= coalesce(nullif(:'until', '')::timestamptz AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')
   AND (:'tenant' = '' OR t.slug = :'tenant')
 ORDER BY l.created_at;

ROLLBACK;
