-- 입법 동향 검토 항목에 '이미 다룬 단계 변경의 감지 시각'을 따로 둔다 (T-242, SRS LAW-33·NOTIFY-4).
-- stage_changed_at 은 화면 표시라 사용자가 항목을 고치면 지워진다. 같은 변경을 다시 세지 않는 기준까지 그 칸에 두면,
-- 아직 알리지 않은 단계 변경이 '그 사이 항목을 고쳤다'는 까닭으로 사라진다. 기준은 이 칸에 두고 고쳐도 지우지 않는다.
-- 칸 하나만 더한다 — 기존 자료의 다른 칸은 바뀌지 않는다.
ALTER TABLE "regulatory_review_items" ADD COLUMN "stage_seen_at" TIMESTAMP(3);

-- 이미 있는 행은 지금까지의 기준 시각(표시한 때와 사람이 마지막으로 고친 때 가운데 늦은 쪽)을 옮겨 둔다 —
-- 이 칸이 생기기 전에 이미 알린 변경을 다시 알리지 않게. 만든 뒤 손대지 않은 행은 비워 둔다(만든 때가 기준이다)
UPDATE "regulatory_review_items"
SET "stage_seen_at" = GREATEST("stage_changed_at", "updated_at")
WHERE "stage_changed_at" IS NOT NULL OR "updated_at" > "created_at";
