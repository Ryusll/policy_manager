import { BadRequestException, Body, Controller, Get, HttpCode, Post, Query, Request } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request as HttpRequest } from 'express';
import { PlatformRoles } from '../common/guards/decorators';
import { RegulatoryRunsQueryDto, RunRegulatoryIngestDto } from './regulatory-admin.dto';
import { RegulatoryIngestService } from './regulatory-ingest.service';

/**
 * 본문이 JSON 객체(또는 폼)가 아니면 400 이다. 검증 파이프는 배열 본문(`[]`)을 "원천을 주지 않았다"로 읽고, 본문 해석기는 모르는 형식
 * (`text/plain`)의 본문을 빈 객체로 둔다 — 그대로 두면 한 원천만 청하려던 요청이 모든 원천을 수집한다. 본문이 없는 요청은 모든 원천이다
 */
function assertObjectBody(req: Pick<HttpRequest, 'body' | 'headers' | 'is'>): void {
  const body: unknown = req.body;
  // `is` 는 본문이 없으면 null, 본문이 있는데 형식이 다르면 false 다. 길이 0 으로 온 요청은 본문이 없는 것이다
  const unread = req.headers['content-length'] !== '0' && req.is(['json', 'urlencoded']) === false;
  if (unread || Array.isArray(body) || (body != null && typeof body !== 'object')) {
    throw new BadRequestException('요청 본문은 JSON 객체여야 합니다.');
  }
}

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
  @ApiOperation({ summary: '입법 동향 지금 수집 — source 를 주면 그 원천만. 이미 진행 중이면 409' })
  run(@Request() req: HttpRequest & { user: { id: string } }, @Body() dto: RunRegulatoryIngestDto) {
    assertObjectBody(req);
    return this.ingest.run({ trigger: 'manual', sources: dto.source ? [dto.source] : undefined, triggeredBy: req.user.id });
  }

  @Get('status')
  @ApiOperation({ summary: '원천별 상태 — 설정 여부, 마지막 성공, 36시간 경고, 문서 수' })
  async status() {
    return { sources: await this.ingest.status() };
  }

  @Get('runs')
  @ApiOperation({ summary: '수집 실행 이력 (최근 순)' })
  async runs(@Query() query: RegulatoryRunsQueryDto) {
    return { runs: await this.ingest.listRuns(query.limit) };
  }
}
