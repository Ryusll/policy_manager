-- T-165 법령 단위 언급(SRS LAW-25): 조 번호 없이 법령만 언급한 사내 조문('근로기준법에 준하여')을 회사·조문·법령 단위로 둔다.
-- 연결(law_links)이 아니다 — 개정 후보를 만들지 않고, 그 법령이 개정되면 '확인 필요' 알림(T-240, LAW-30)의 대상이 된다.
-- 자동 찾기가 만드는 파생 자료라 조문을 다시 훑으면 그 조문의 행을 새로 쓴다. 새 표만 더하므로 기존 자료는 바뀌지 않는다.
-- CreateTable
CREATE TABLE "law_mentions" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "article_id" TEXT NOT NULL,
    "law_id" TEXT NOT NULL,
    "evidence_text" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "law_mentions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "law_mentions_law_id_tenant_id_idx" ON "law_mentions"("law_id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "law_mentions_tenant_id_article_id_law_id_key" ON "law_mentions"("tenant_id", "article_id", "law_id");

-- AddForeignKey
ALTER TABLE "law_mentions" ADD CONSTRAINT "law_mentions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "law_mentions" ADD CONSTRAINT "law_mentions_article_id_fkey" FOREIGN KEY ("article_id") REFERENCES "articles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "law_mentions" ADD CONSTRAINT "law_mentions_law_id_fkey" FOREIGN KEY ("law_id") REFERENCES "laws"("id") ON DELETE CASCADE ON UPDATE CASCADE;
