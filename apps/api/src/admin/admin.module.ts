import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AuditModule } from '../audit/audit.module';
import { VariablesModule } from '../variables/variables.module';
import { LawLinksModule } from '../law-links/law-links.module';

@Module({
  // LawLinksModule — 일괄 가져오기가 규정을 만든 뒤 법령 인용 찾기를 돌린다(T-166)
  imports: [AuditModule, VariablesModule, LawLinksModule],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
