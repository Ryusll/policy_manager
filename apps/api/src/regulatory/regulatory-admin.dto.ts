import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { REGULATORY_SOURCES, type RegulatorySourceCode } from './regulatory.types';

/** 입법 동향 수집의 통합 관리자 요청 (T-241) */
export class RunRegulatoryIngestDto {
  @ApiPropertyOptional({ description: '이 원천만 수집한다 — 주지 않으면 모든 원천', enum: REGULATORY_SOURCES })
  @IsOptional()
  @IsIn(REGULATORY_SOURCES)
  source?: RegulatorySourceCode;
}

export class RegulatoryRunsQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
