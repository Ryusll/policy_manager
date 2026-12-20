import { Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlatformRoles } from '../common/guards/decorators';
import { RegulatoryMatchService } from './regulatory-match.service';

/**
 * 입법 동향 회사별 맞추기 다시 돌리기 (T-242) — 플랫폼 관리자용. 수집은 끝났는데 맞추기가 실패했을 때
 * 수집을 다시 하지 않고 남은 변경 기록만 맞춘다.
 */
@ApiTags('regulatory-admin')
@ApiBearerAuth()
@Controller('platform-admin/regulatory')
@PlatformRoles('global_admin')
export class RegulatoryMatchAdminController {
  constructor(private readonly match: RegulatoryMatchService) {}

  @Post('match')
  @HttpCode(200)
  @ApiOperation({ summary: '아직 맞추지 않은 변경 기록을 회사별로 맞춘다' })
  run() {
    return this.match.processPendingEvents();
  }
}
