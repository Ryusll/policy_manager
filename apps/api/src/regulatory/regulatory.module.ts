import { Module } from '@nestjs/common';
import { LawGoKrModule } from '../lawgokr/lawgokr.module';
import { RegulatoryAdminController } from './regulatory-admin.controller';
import { RegulatoryController } from './regulatory.controller';
import { RegulatoryIngestService } from './regulatory-ingest.service';
import { INGEST_PROVIDERS } from './regulatory-ingest.providers';
import { RegulatoryMatchAdminController } from './regulatory-match-admin.controller';
import { MATCH_PROVIDERS } from './regulatory-match.providers';

/**
 * 입법 동향 (T-241~T-243, SRS LAW-31~34, ADR-0030) — 국회 법률안과 법제처 공포 법령을 모으고(공용 자료),
 * 회사마다 관심 키워드와 검토 항목을 둔다. 법률안은 개정 후보의 재료가 아니다 — 법령 쪽 모듈(laws·amendments)을 부르지 않는다.
 */
@Module({
  imports: [LawGoKrModule],
  controllers: [RegulatoryAdminController, RegulatoryMatchAdminController, RegulatoryController],
  providers: [...INGEST_PROVIDERS, ...MATCH_PROVIDERS],
  exports: [RegulatoryIngestService],
})
export class RegulatoryModule {}
