import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Request } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { LawLinksService } from './law-links.service';
import { CreateLawLinkDto, SuggestLawLinksDto, UpdateLawLinkDto } from './law-links.dto';
import { BulkConfirmDto, SuggestedLinksQueryDto, SuggestPolicyDto } from './law-links-bulk.dto';
import { LawLinksBulkService } from './law-links-bulk.service';
import { LawLinksPolicyService } from './law-links-policy.service';
import { Roles } from '../common/guards/decorators';

/** 로그인한 사람 — 회사는 요청 본문이 아니라 여기서만 읽는다 */
type Authed = { user: { tenantId: string; id: string } };

/**
 * 법령 관계 정보 (T-101). 전량 admin·editor — 개정 후보 생성(T-105 이후)의 입력이 되는
 * 데이터라 편집 권한이 있는 사람만 만들고 확정한다. viewer 에게는 열지 않는다.
 */
@ApiTags('law-links')
@ApiBearerAuth()
@Controller('law-links')
@Roles('admin', 'editor')
export class LawLinksController {
  constructor(
    private readonly service: LawLinksService,
    // 규정 단위 찾기와 한꺼번에 확정(T-166)
    private readonly policyFinder: LawLinksPolicyService,
    private readonly bulk: LawLinksBulkService,
  ) {}

  @Get()
  @ApiOperation({ summary: '법령 관계 조회 — articleId 또는 lawArticleId 중 하나 필수' })
  @ApiQuery({ name: 'articleId', required: false })
  @ApiQuery({ name: 'lawArticleId', required: false })
  list(@Request() req: any, @Query('articleId') articleId?: string, @Query('lawArticleId') lawArticleId?: string) {
    const tenantId = req.user.tenantId;
    if (articleId && lawArticleId) {
      throw new BadRequestException('articleId 와 lawArticleId 는 동시에 줄 수 없습니다.');
    }
    if (articleId) return this.service.byArticle(tenantId, articleId);
    if (lawArticleId) return this.service.byLawArticle(tenantId, lawArticleId);
    throw new BadRequestException('articleId 또는 lawArticleId 중 하나가 필요합니다.');
  }

  @Post()
  @ApiOperation({ summary: '연결 생성 (수동) — 바로 확정 상태로 저장된다' })
  create(@Request() req: any, @Body() dto: CreateLawLinkDto) {
    return this.service.create(req.user.tenantId, req.user.id, dto);
  }

  @Post('suggest')
  @ApiOperation({ summary: '본문 인용 패턴으로 자동 추천 (suggested 상태로 생성)' })
  suggest(@Request() req: any, @Body() dto: SuggestLawLinksDto) {
    return this.service.suggest(req.user.tenantId, dto.articleId);
  }

  @Post('suggest-policy')
  @ApiOperation({ summary: '규정 전체에서 법령 인용 찾기 — 조문마다 추천 연결을 만들고 그 규정의 확정 전 추천을 한 목록으로 준다' })
  suggestPolicy(@Request() req: Authed, @Body() dto: SuggestPolicyDto) {
    return this.policyFinder.suggestPolicy(req.user.tenantId, dto.policyId);
  }

  @Get('suggested')
  @ApiOperation({ summary: '규정의 확정 전 추천 연결 목록 — 다시 훑지 않는다' })
  suggested(@Request() req: Authed, @Query() query: SuggestedLinksQueryDto) {
    return this.policyFinder.suggested(req.user.tenantId, query.policyId);
  }

  // 미리 보기는 아무것도 쓰지 않고, 확정은 새 자원을 만들지 않는다 — 201 이 아니라 200
  @Post('confirm-bulk/preview')
  @HttpCode(200)
  @ApiOperation({ summary: '한꺼번에 확정 미리 보기 — 확정될 수, 건너뛸 수와 까닭, 생길 개정 후보 수. 아무것도 쓰지 않는다' })
  previewBulkConfirm(@Request() req: Authed, @Body() dto: BulkConfirmDto) {
    return this.bulk.preview(req.user.tenantId, dto.linkIds);
  }

  @Post('confirm-bulk')
  @HttpCode(200)
  @ApiOperation({ summary: '추천 연결 한꺼번에 확정 — 명시 인용 추천만. 확정 뒤 개정 후보를 한 번에 만든다(알림 1건)' })
  confirmBulk(@Request() req: Authed, @Body() dto: BulkConfirmDto) {
    return this.bulk.confirm(req.user.tenantId, req.user.id, dto.linkIds);
  }

  @Patch(':id')
  @ApiOperation({ summary: '확정·반려·관계 유형 수정' })
  update(@Request() req: any, @Param('id') id: string, @Body() dto: UpdateLawLinkDto) {
    return this.service.update(req.user.tenantId, id, req.user.id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: '연결 삭제' })
  remove(@Request() req: any, @Param('id') id: string) {
    return this.service.remove(req.user.tenantId, id);
  }
}
