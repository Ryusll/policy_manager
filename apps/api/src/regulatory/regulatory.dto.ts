import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { DOCUMENT_PRESETS, DOCUMENT_WINDOW_DAYS, type DocumentPreset } from './regulatory-summary';
import { REVIEW_STATES, type RegulatoryDocType, type ReviewState } from './regulatory.types';

/** 입법 동향 고객사 API 의 요청 검증 (T-242) */

/** 검토 항목 목록의 상태 거르기 — `active` 는 처리할 것(확인 전·검토 중) */
export const ITEM_LIST_STATES = [...REVIEW_STATES, 'active'] as const;
export type ItemListState = (typeof ITEM_LIST_STATES)[number];

type Raw = { obj: Record<string, unknown>; key: string };

/**
 * 본문의 글자 칸은 받은 값 그대로 검증한다 — 암묵 변환(enableImplicitConversion)은 배열·객체를 글자로 바꿔
 * `['연차']` 나 `{}` 가 '연차'·'[object Object]' 로 저장된다
 */
const asSent = ({ obj, key }: Raw) => obj[key];

/** 쿼리스트링의 빈 값(`?state=`)은 주지 않은 것으로 본다 — 화면이 거르기를 비운 채 보내도 400 이 되지 않게 */
const blankAsMissing = ({ obj, key }: Raw) => (obj[key] === '' || obj[key] == null ? undefined : obj[key]);

/** 숫자 쿼리 — 원문을 직접 읽는다(암묵 변환은 빈 문자열을 0 으로 만든다). 숫자가 아니면 NaN 을 넘겨 검증에서 거른다 */
const numberOrMissing = ({ obj, key }: Raw) => {
  const raw = obj[key];
  if (raw === '' || raw == null) return undefined;
  return typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : typeof raw === 'number' ? raw : NaN;
};

/**
 * 쪽 번호의 상한 — 넘는 값은 400 이다. 상한이 없으면 `page=99999999999999999999` 같은 값이 건너뛸 줄 수(page × limit)를
 * DB 정수 범위 밖으로 밀어 500 이 된다. 한 쪽 100건으로도 천만 건까지 넘길 수 있는 값이다
 */
export const MAX_PAGE = 100_000;
const PAGE_MESSAGE = `page 는 1~${MAX_PAGE} 의 정수여야 합니다.`;

/**
 * 저장할 수 있는 글 — 널 문자와 짝 없는 서러게이트가 없다. 이런 글자가 쿼리에 실리면 DB 오류(500)로 끝난다.
 * 줄 바꿈·탭·이모지는 그대로 받는다(`regulatory-match-rules.ts` 의 `UNSTORABLE` 과 같은 글자 규칙)
 */
const STORABLE_TEXT = /^[^\0\p{Cs}]*$/u;

class PageQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE, default: 1 })
  @Transform(numberOrMissing)
  @IsOptional()
  @IsInt({ message: PAGE_MESSAGE })
  @Min(1, { message: PAGE_MESSAGE })
  @Max(MAX_PAGE, { message: PAGE_MESSAGE })
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @Transform(numberOrMissing)
  @IsOptional()
  @IsInt({ message: 'limit 는 1~100 의 정수여야 합니다.' })
  @Min(1, { message: 'limit 는 1~100 의 정수여야 합니다.' })
  @Max(100, { message: 'limit 는 1~100 의 정수여야 합니다.' })
  limit?: number;
}

export class ItemListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: ITEM_LIST_STATES, default: 'active', description: 'active = 확인 전·검토 중' })
  @Transform(blankAsMissing)
  @IsOptional()
  @IsIn(ITEM_LIST_STATES as unknown as string[], { message: '상태 거르기가 올바르지 않습니다.' })
  state?: ItemListState;
}

export class UpdateItemDto {
  @ApiPropertyOptional({ enum: REVIEW_STATES, description: 'open 확인 전 · reviewing 검토 중 · done 검토 완료 · dismissed 해당 없음' })
  @Transform(asSent)
  @IsOptional()
  @IsIn(REVIEW_STATES as unknown as string[], { message: '상태가 올바르지 않습니다.' })
  state?: ReviewState;

  @ApiPropertyOptional({ description: '메모(2,000자까지). 빈 문자열이나 null 이면 지운다', nullable: true })
  @Transform(asSent)
  @IsOptional()
  @IsString({ message: '메모는 글자여야 합니다.' })
  @MaxLength(2000, { message: '메모는 2,000자까지 쓸 수 있습니다.' })
  @Matches(STORABLE_TEXT, { message: '메모에 쓸 수 없는 글자가 들어 있습니다.' })
  memo?: string | null;
}

export class AddItemDto {
  @ApiProperty({ description: '검토 목록에 담을 입법 동향 문서 id' })
  @IsUUID(undefined, { message: 'documentId 는 입법 동향 문서 id 여야 합니다.' })
  documentId: string;
}

export class DocumentListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: ['bill', 'law'], description: 'bill 법률안 · law 법령. 없으면 둘 다' })
  @Transform(blankAsMissing)
  @IsOptional()
  @IsIn(['bill', 'law'], { message: 'type 은 bill 또는 law 여야 합니다.' })
  type?: RegulatoryDocType;

  @ApiPropertyOptional({ description: '제목 검색어 — 공백·기호를 무시하고 찾는다' })
  @Transform(blankAsMissing)
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: '검색어는 100자까지 쓸 수 있습니다.' })
  @Matches(STORABLE_TEXT, { message: '검색어에 쓸 수 없는 글자가 들어 있습니다.' })
  q?: string;

  @ApiPropertyOptional({ enum: DOCUMENT_WINDOW_DAYS, default: 30, description: '기준 날짜가 오늘을 포함한 최근 며칠 안인가' })
  @Transform(numberOrMissing)
  @IsOptional()
  @IsIn(DOCUMENT_WINDOW_DAYS as unknown as number[], { message: 'days 는 7, 30, 90 가운데 하나여야 합니다.' })
  days?: number;

  @ApiPropertyOptional({ enum: DOCUMENT_PRESETS, description: '요약 숫자와 같은 조건으로 거른다 — 주면 type·days 를 무시한다' })
  @Transform(blankAsMissing)
  @IsOptional()
  @IsIn(DOCUMENT_PRESETS as unknown as string[], { message: 'preset 이 올바르지 않습니다.' })
  preset?: DocumentPreset;
}

export class AddKeywordDto {
  @ApiProperty({ description: '관심 키워드(2~30자) — 제목에 이 낱말이 든 문서를 검토 항목으로 모은다' })
  @Transform(asSent)
  @IsString({ message: '관심 키워드를 입력해 주세요.' })
  // 길이·기호·쓸 수 없는 글자 판정은 서비스가 맞추기와 같은 규칙으로 한다(checkKeyword) — 여기서는 터무니없이 긴 입력만 막는다
  @MaxLength(200, { message: '관심 키워드는 30자 이하로 입력해 주세요.' })
  keyword: string;
}
