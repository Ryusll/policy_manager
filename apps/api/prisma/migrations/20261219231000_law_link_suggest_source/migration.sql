-- T-166 연결의 추천 출처와 확정 방식(SRS LAW-26). 비어도 되는 칸 셋을 더한다 — 표를 다시 쓰지 않는다.
-- AlterTable
ALTER TABLE "law_links" ADD COLUMN     "confirm_method" TEXT,
ADD COLUMN     "suggest_detail" JSONB,
ADD COLUMN     "suggest_source" TEXT;

-- 반영 전 행 채우기: 신뢰도는 자동 추천만 쓴다 — 있으면 글자 패턴이 만든 추천, 없으면 사람이 직접 만든 연결이다.
UPDATE "law_links" SET "suggest_source" = CASE WHEN "confidence" IS NOT NULL THEN 'pattern' ELSE 'person' END;

-- 반영 전에 확정된 연결은 모두 한 건씩 확정했다(한꺼번에 확정은 이 판부터). 추천·반려 상태는 비워 둔다.
UPDATE "law_links" SET "confirm_method" = 'single' WHERE "confirm_state" = 'confirmed';
