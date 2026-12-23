import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Request, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Roles } from '../common/guards/decorators';
import { RegulatoryItemsService } from './regulatory-items.service';
import { RegulatoryKeywordsService } from './regulatory-keywords.service';
import { RegulatoryTrendsService } from './regulatory-trends.service';
import { AddItemDto, AddKeywordDto, DocumentListQueryDto, ItemListQueryDto, UpdateItemDto } from './regulatory.dto';

type AuthedRequest = { user: { id: string; tenantId: string } };

/**
 * 입법 동향 — 고객사 화면용 (T-242, SRS LAW-33·34). 관리자·편집자만 — 검토 항목은 개정 검토와 같은 사람이 본다(열람자는 403).
 * 모든 조회·수정에 tenantId 를 건다: 문서와 수집 상태는 회사 공용이고, 검토 항목·관심 키워드는 그 회사 것만 읽고 쓴다
 * (다른 회사의 id 는 404).
 */
@ApiTags('regulatory')
@ApiBearerAuth()
@Controller('regulatory')
@Roles('admin', 'editor')
export class RegulatoryController {
  constructor(
    private readonly trends: RegulatoryTrendsService,
    private readonly items: RegulatoryItemsService,
    private readonly keywords: RegulatoryKeywordsService,
  ) {}

  @Get('summary')
  @ApiOperation({ summary: '최근 7일 요약, 원천별 수집 상태, 우리 회사 검토 항목 수·키워드 수' })
  summary(@Request() req: AuthedRequest) {
    return this.trends.summary(req.user.tenantId);
  }

  @Get('items')
  @ApiOperation({ summary: '우리 회사 검토 항목 — state 기본 active(확인 전·검토 중), 단계가 바뀐 항목 먼저' })
  listItems(@Request() req: AuthedRequest, @Query() query: ItemListQueryDto) {
    return this.items.list(req.user.tenantId, query);
  }

  @Patch('items/:id')
  @ApiOperation({ summary: '검토 항목의 상태·메모 고치기 — 고친 사람을 적고 단계 바뀜 표시를 지운다' })
  updateItem(@Request() req: AuthedRequest, @Param('id') id: string, @Body() dto: UpdateItemDto) {
    return this.items.update(req.user.tenantId, req.user.id, id, dto);
  }

  @Post('items')
  @ApiOperation({ summary: '문서를 검토 목록에 직접 담기 — 새로 담으면 201, 이미 있으면 그 항목 200' })
  async addItem(@Request() req: AuthedRequest, @Body() dto: AddItemDto, @Res({ passthrough: true }) res: Response) {
    const { item, created } = await this.items.add(req.user.tenantId, req.user.id, dto.documentId);
    res.status(created ? 201 : 200);
    return item;
  }

  @Get('documents')
  @ApiOperation({ summary: '전체 동향 — 종류·검색어·기간 또는 요약 숫자와 같은 preset 으로 거른다' })
  listDocuments(@Request() req: AuthedRequest, @Query() query: DocumentListQueryDto) {
    return this.trends.documents(req.user.tenantId, query);
  }

  @Get('keywords')
  @ApiOperation({ summary: '관심 키워드 목록(회사마다 30개까지)' })
  listKeywords(@Request() req: AuthedRequest) {
    return this.keywords.list(req.user.tenantId);
  }

  @Post('keywords')
  @ApiOperation({ summary: '관심 키워드 추가 — 최근 90일 문서에 바로 맞춰 검토 항목을 만든다(알림 없음)' })
  addKeyword(@Request() req: AuthedRequest, @Body() dto: AddKeywordDto) {
    return this.keywords.add(req.user.tenantId, req.user.id, dto.keyword);
  }

  @Delete('keywords/:id')
  @ApiOperation({ summary: '관심 키워드 삭제 — 이미 만든 검토 항목은 남는다' })
  removeKeyword(@Request() req: AuthedRequest, @Param('id') id: string) {
    return this.keywords.remove(req.user.tenantId, id);
  }
}
