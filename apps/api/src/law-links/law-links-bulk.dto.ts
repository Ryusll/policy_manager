import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsUUID } from 'class-validator';
import { BULK_CONFIRM_MAX } from './law-link-bulk-rules';

/** 규정 단위 찾기·한꺼번에 확정(T-166)의 요청 — 회사는 요청에서 받지 않는다(`req.user.tenantId`) */

export class SuggestPolicyDto {
  @ApiProperty({ description: '인용을 찾을 규정 id' })
  @IsUUID(undefined, { message: 'policyId 는 규정 id 여야 합니다.' })
  policyId: string;
}

export class SuggestedLinksQueryDto {
  @ApiProperty({ description: '확정 전 추천을 볼 규정 id' })
  @IsUUID(undefined, { message: 'policyId 는 규정 id 여야 합니다.' })
  policyId: string;
}

export class BulkConfirmDto {
  @ApiProperty({ type: [String], description: `확정할 연결 id — 1~${BULK_CONFIRM_MAX}개. 명시 인용 추천만 확정되고 나머지는 건너뛴다` })
  @IsArray({ message: 'linkIds 는 연결 id 목록이어야 합니다.' })
  @ArrayMinSize(1, { message: '확정할 연결을 하나 이상 고르세요.' })
  @ArrayMaxSize(BULK_CONFIRM_MAX, { message: `한 번에 ${BULK_CONFIRM_MAX}건까지 확정할 수 있습니다.` })
  @IsUUID(undefined, { each: true, message: 'linkIds 에 연결 id 가 아닌 값이 있습니다.' })
  linkIds: string[];
}
