import type { LawLink } from '@prisma/client';
import type { UnregisteredLaw } from './law-citation-unregistered';

/** 인용 찾기(`LawFindService`)가 주고받는 모양 — 서비스 파일이 길어 따로 둔다 */

/** 훑은 판 — current = 오늘 시행 중인 판, latest = 시행 중인 판이 없어 가장 최근 판(T-156) */
export interface ScannedVersion {
  id: string;
  versionNum: number;
  basis: 'current' | 'latest';
}

/** 조 번호 없이 법령만 언급한 곳(`law_mentions` 한 행) */
export interface LawMentionFound {
  lawId: string;
  lawName: string;
  evidenceText: string;
}

/** 조문 하나를 훑은 결과 — `POST /law-links/suggest` 의 응답 모양(계약 2절) */
export interface ArticleScan {
  /** 새로 만든 추천 연결 */
  created: LawLink[];
  /** 본문에서 찾은 조 단위 인용 수 — 이미 연결된 것, 등록되지 않은 법령의 것도 센다 */
  scanned: number;
  /** 판이 하나도 없으면 null */
  scannedVersion: ScannedVersion | null;
  /** 저장한 법령 단위 언급 */
  mentions: LawMentionFound[];
  unregistered: UnregisteredLaw[];
}

export interface ArticleScanOf extends ArticleScan {
  articleId: string;
  /** 이번에 근거를 채운 옛 추천 수와 실제로 쓴 언급 행 수(T-249 — 언급이 전과 같으면 0). 응답(계약 2절)에는 싣지 않는다 */
  filled: number;
  mentionsWritten: number;
}

export interface ScanOptions {
  /** 지워진 조문에서 404 — 조문 하나를 훑는 길 */
  strict?: boolean;
  /** 준 순서가 한 규정의 조문 순서다 — 앞 조문에서 정한 줄임말을 뒤 조문에 이어 준다(T-166, 규정 단위 찾기) */
  carry?: boolean;
  /**
   * 조문 하나를 훑고 저장을 마칠 때마다 — 조문마다 따로 저장하므로, 뒤 조문에서 멈춰 던져도 앞 조문에서 쓴 것은 이미 알렸다(T-249 일괄
   * 찾기가 다시 훑거나 실패한 규정의 쓴 수를 빠뜨리지 않게)
   */
  onScanned?: (scan: ArticleScanOf) => void;
}

/** 실제로 저장한 수 — 조문을 저장할 때마다 더한다(T-249 일괄 찾기가 규정마다 하나씩 넘긴다) */
export interface WriteTally {
  created: number;
  filled: number;
  mentionsWritten: number;
}
