import { Module } from '@nestjs/common';
import { RegulationParseController } from './regulation-parse.controller';
import { RegulationParseService } from './regulation-parse.service';
import { ReparseController } from './reparse.controller';
import { ReparseService } from './reparse.service';
import { ReparseBundleService } from './reparse-bundle.service';
import { VersionsModule } from '../versions/versions.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PoliciesModule } from '../policies/policies.module';
import { LawGoKrModule } from '../lawgokr/lawgokr.module';
import { AuditModule } from '../audit/audit.module';
import { VariablesModule } from '../variables/variables.module';
import { LawLinksModule } from '../law-links/law-links.module';

@Module({
  // LawLinksModule — 가져오기 확정 뒤 법령 인용 찾기(T-166). 그 모듈은 이 모듈을 가져오지 않는다(순환 없음)
  imports: [PoliciesModule, LawGoKrModule, AuditModule, VariablesModule, VersionsModule, NotificationsModule, LawLinksModule],
  controllers: [RegulationParseController, ReparseController],
  providers: [RegulationParseService, ReparseService, ReparseBundleService],
})
export class RegulationParseModule {}
