import { Body, Controller, Get, HttpCode, Post, Query, Request } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlatformRoles } from '../common/guards/decorators';
import { RegulatoryIngestService } from './regulatory-ingest.service';
import { REGULATORY_SOURCES, type RegulatorySourceCode } from './regulatory.types';

/**
 * 입법 동향 수집 (T-241) — 플랫폼 관리자용. 수집 자료는 모든 회사가 함께 쓰는 데이터라 통합 관리자만 돌린다
 * (법령 동기화 `laws/law-sync.controller.ts` 와 같은 자리). 예약 실행은 서버 cron 의 CLI 다.
 */
@ApiTags('regulatory-admin')
@ApiBearerAuth()
@Controller('platform-admin/regulatory')
@PlatformRoles('global_admin')
export class RegulatoryAdminController {
  constructor(private readonly ingest: RegulatoryIngestService) {}

  @Post('run')
  @HttpCode(200)
  @ApiOperation({ summary: '입법 동향 지금 수집 — source 를 주면 그 원천만' })
  run(@Request() req: any, @Body() body: { source?: string }) {
    const source = REGULATORY_SOURCES.find((s) => s === body?.source) as RegulatorySourceCode | undefined;
    return this.ingest.run({ trigger: 'manual', sources: source ? [source] : undefined, triggeredBy: req.user.id });
  }

  @Get('status')
  @ApiOperation({ summary: '원천별 상태 — 설정 여부, 마지막 성공, 36시간 경고, 문서 수' })
  async status() {
    return { sources: await this.ingest.status() };
  }

  @Get('runs')
  @ApiOperation({ summary: '수집 실행 이력 (최근 순)' })
  async runs(@Query('limit') limit?: string) {
    return { runs: await this.ingest.listRuns(limit ? Number(limit) || undefined : undefined) };
  }
}
