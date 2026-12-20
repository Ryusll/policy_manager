import { Controller } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../common/guards/decorators';

/**
 * 입법 동향 — 고객사 화면용 (T-242, SRS LAW-33·34). 관리자·편집자만 — 검토 항목은 개정 검토와 같은 사람이 본다.
 * 요약·검토 항목·전체 동향·관심 키워드 경로를 T-242 가 여기에 채운다. 모든 조회·수정에 tenantId 를 건다.
 */
@ApiTags('regulatory')
@ApiBearerAuth()
@Controller('regulatory')
@Roles('admin', 'editor')
export class RegulatoryController {}
