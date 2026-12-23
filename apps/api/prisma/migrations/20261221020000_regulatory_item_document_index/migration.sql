-- 입법 동향 검토 항목을 문서 id 로만 찾는 색인 (T-242, SRS LAW-33·NOTIFY-4).
-- 맞추기는 단계가 바뀐 문서를 이미 담아 둔 회사를 문서 id 묶음으로 찾는데(regulatory-match-pending), 있던 고유 색인은
-- (회사 id, 문서 id) 순서라 문서 id 만으로는 쓰지 못한다. 색인 하나만 더한다 — 자료는 바뀌지 않는다.
CREATE INDEX "regulatory_review_items_document_id_idx" ON "regulatory_review_items"("document_id");
