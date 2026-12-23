import { Module } from '@nestjs/common';
import { AmendmentsModule } from '../amendments/amendments.module';
import { LawFindService } from './law-find.service';
import { LawLinksBulkService } from './law-links-bulk.service';
import { LawLinksController } from './law-links.controller';
import { LawLinksPolicyService } from './law-links-policy.service';
import { LawLinksService } from './law-links.service';

/**
 * S7 법령 개정 연계 — 법령 관계 정보 (T-101). 연결을 확정하면 개정 후보를 만든다(T-149 — AmendmentCatchupService).
 * 본문에서 인용을 찾아 추천하는 일은 `LawFindService`(T-165) — 규정 전체 찾기(T-166, `LawLinksPolicyService`)도 이것을 부른다.
 * `LawLinksPolicyService` 를 export 하는 것은 가져오기(원문 확정 RegulationParseModule, 텍스트 PoliciesModule, 일괄 AdminModule)가 규정을
 * 만든 뒤 같은 찾기를 돌리기 위해서다
 */
@Module({
  imports: [AmendmentsModule],
  controllers: [LawLinksController],
  providers: [LawLinksService, LawFindService, LawLinksPolicyService, LawLinksBulkService],
  exports: [LawLinksService, LawFindService, LawLinksPolicyService],
})
export class LawLinksModule {}
