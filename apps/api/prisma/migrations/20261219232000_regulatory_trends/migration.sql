-- T-241·T-242 입법 동향(SRS LAW-31~33, ADR-0030): 국회 법률안과 법제처 공포 법령을 모으는 공용 표 셋
-- (regulatory_documents·regulatory_change_events·regulatory_ingestion_runs — tenant_id 없음)과
-- 회사별 표 둘(regulatory_watch_keywords·regulatory_review_items). 새 표만 더하므로 기존 자료는 바뀌지 않는다.
-- 법률안은 개정 후보의 재료가 아니다 — 법령 쪽 표(laws·law_change_events)와 관계를 두지 않는다.
-- CreateTable
CREATE TABLE "regulatory_documents" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "doc_type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "law_name" TEXT,
    "law_name_key" TEXT,
    "external_law_id" TEXT,
    "revision_type" TEXT,
    "stage" TEXT NOT NULL,
    "stage_date" DATE,
    "result" TEXT,
    "bill_no" TEXT,
    "proposer_kind" TEXT,
    "proposer" TEXT,
    "committee" TEXT,
    "ministry" TEXT,
    "law_type" TEXT,
    "promulgation_no" TEXT,
    "proposed_date" DATE,
    "promulgated_date" DATE,
    "effective_date" DATE,
    "fingerprint" TEXT NOT NULL,
    "payload" JSONB,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_changed_at" TIMESTAMP(3),

    CONSTRAINT "regulatory_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "regulatory_change_events" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "from_stage" TEXT,
    "to_stage" TEXT NOT NULL,
    "changes" JSONB,
    "detected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "run_id" TEXT,
    "matched_at" TIMESTAMP(3),

    CONSTRAINT "regulatory_change_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "regulatory_ingestion_runs" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "triggered_by" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "fetched_count" INTEGER NOT NULL DEFAULT 0,
    "new_count" INTEGER NOT NULL DEFAULT 0,
    "changed_count" INTEGER NOT NULL DEFAULT 0,
    "event_count" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "detail" JSONB,

    CONSTRAINT "regulatory_ingestion_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "regulatory_watch_keywords" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "keyword" TEXT NOT NULL,
    "keyword_key" TEXT NOT NULL,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "regulatory_watch_keywords_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "regulatory_review_items" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "match_reasons" JSONB NOT NULL,
    "suggested_action" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'open',
    "memo" TEXT,
    "updated_by" TEXT,
    "stage_changed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "regulatory_review_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "regulatory_documents_doc_type_proposed_date_idx" ON "regulatory_documents"("doc_type", "proposed_date");

-- CreateIndex
CREATE INDEX "regulatory_documents_doc_type_promulgated_date_idx" ON "regulatory_documents"("doc_type", "promulgated_date");

-- CreateIndex
CREATE INDEX "regulatory_documents_law_name_key_idx" ON "regulatory_documents"("law_name_key");

-- CreateIndex
CREATE INDEX "regulatory_documents_external_law_id_idx" ON "regulatory_documents"("external_law_id");

-- CreateIndex
CREATE INDEX "regulatory_documents_effective_date_idx" ON "regulatory_documents"("effective_date");

-- CreateIndex
CREATE UNIQUE INDEX "regulatory_documents_source_external_id_key" ON "regulatory_documents"("source", "external_id");

-- CreateIndex
CREATE INDEX "regulatory_change_events_document_id_detected_at_idx" ON "regulatory_change_events"("document_id", "detected_at");

-- CreateIndex
CREATE INDEX "regulatory_change_events_matched_at_idx" ON "regulatory_change_events"("matched_at");

-- CreateIndex
CREATE INDEX "regulatory_change_events_detected_at_idx" ON "regulatory_change_events"("detected_at");

-- CreateIndex
CREATE INDEX "regulatory_ingestion_runs_source_started_at_idx" ON "regulatory_ingestion_runs"("source", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "regulatory_watch_keywords_tenant_id_keyword_key_key" ON "regulatory_watch_keywords"("tenant_id", "keyword_key");

-- CreateIndex
CREATE INDEX "regulatory_review_items_tenant_id_state_created_at_idx" ON "regulatory_review_items"("tenant_id", "state", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "regulatory_review_items_tenant_id_document_id_key" ON "regulatory_review_items"("tenant_id", "document_id");

-- AddForeignKey
ALTER TABLE "regulatory_change_events" ADD CONSTRAINT "regulatory_change_events_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "regulatory_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_change_events" ADD CONSTRAINT "regulatory_change_events_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "regulatory_ingestion_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_watch_keywords" ADD CONSTRAINT "regulatory_watch_keywords_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_review_items" ADD CONSTRAINT "regulatory_review_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_review_items" ADD CONSTRAINT "regulatory_review_items_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "regulatory_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
