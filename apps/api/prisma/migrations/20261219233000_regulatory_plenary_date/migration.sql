-- 입법 동향 문서에 본회의 의결일을 따로 둔다 (T-241·T-242, SRS LAW-34 의 최근 7일 요약).
-- stage_date 는 지금 단계의 날짜라, 법률안이 정부 이송·공포로 넘어가면 의결일이 사라진다.
ALTER TABLE "regulatory_documents" ADD COLUMN "plenary_date" DATE;
