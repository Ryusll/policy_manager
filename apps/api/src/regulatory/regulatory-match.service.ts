import { Injectable } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import type { RegulatoryMatchResult } from './regulatory.types';

/**
 * 입법 동향 회사별 맞추기 (T-242, SRS LAW-33·NOTIFY-4) — 아직 맞추지 않은 변경 기록(`matchedAt` 이 빈 것)을
 * 회사마다 연결·언급한 법령과 관심 키워드에 맞춰 검토 항목을 만들고, 회사마다 알림 한 건으로 묶어 보낸다.
 *
 * 검토 항목은 알림과 목록일 뿐이다 — 규정을 바꾸거나 개정 후보를 만들지 않는다(ADR-0030).
 */
@Injectable()
export class RegulatoryMatchService {
  constructor(private readonly prisma: PrismaService) {}

  /** 수집 끝에 부른다 — 한 회사가 실패해도 다른 회사는 진행하고, 실패한 변경 기록은 다음 실행이 다시 본다 */
  async processPendingEvents(): Promise<RegulatoryMatchResult> {
    // T-242 가 채운다 — 그 전에는 아무것도 맞추지 않는다(수집 쪽 시험이 이 호출로 실패하지 않게)
    return { events: 0, tenants: 0, items: 0, notified: 0, failed: 0 };
  }

  /** 키워드를 더한 직후 — 최근 문서에 그 키워드를 맞춰 검토 항목을 만든다(알림 없음) */
  async backfillKeyword(_tenantId: string, _keywordId: string): Promise<{ matched: number }> {
    throw new Error('T-242 구현 전');
  }
}
