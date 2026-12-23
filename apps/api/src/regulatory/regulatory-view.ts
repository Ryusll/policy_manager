import { toDateOnlyString } from '../common/date-only';
import {
  REGULATORY_SOURCE_INFO,
  type RegulatoryCertainty,
  type RegulatoryDocType,
  type RegulatoryDocumentDto,
  type RegulatorySourceCode,
  type RegulatoryStage,
} from './regulatory.types';

/**
 * 입법 동향 문서를 응답 모양으로 바꾸는 규칙(T-241·T-242, SRS LAW-32) — 법률안과 공포 법령을 가르는 판정이 이 파일 하나에 있다.
 * 목록·검토 항목·알림 문구가 모두 이것을 부른다.
 */

/** 저장된 문서 행에서 이 파일이 읽는 칸 */
export interface RegulatoryDocumentRow {
  id: string;
  source: string;
  externalId: string;
  docType: string;
  title: string;
  lawName: string | null;
  revisionType: string | null;
  stage: string;
  stageDate: Date | null;
  result: string | null;
  billNo: string | null;
  proposerKind: string | null;
  proposer: string | null;
  committee: string | null;
  ministry: string | null;
  lawType: string | null;
  promulgationNo: string | null;
  proposedDate: Date | null;
  plenaryDate: Date | null;
  promulgatedDate: Date | null;
  effectiveDate: Date | null;
  firstSeenAt: Date;
  lastChangedAt: Date | null;
}

/**
 * 원문으로 가는 공개 주소 — 문서 식별자로 조립한다. 원천이 준 링크는 쓰지 않는다:
 * 법제처 목록 응답의 상세 링크에는 인증값(OC)이 들어 있어 저장하지도 내보내지도 않는다
 */
export function officialUrl(source: RegulatorySourceCode, externalId: string): string {
  const id = encodeURIComponent(externalId);
  if (source === 'assembly_bill') return `https://likms.assembly.go.kr/bill/billDetail.do?billId=${id}`;
  return `https://www.law.go.kr/LSW/lsInfoP.do?lsiSeq=${id}`;
}

/**
 * 응답에 싣는 단계 — 법률안은 저장한 단계 그대로, 법령은 시행일로 계산한다.
 * 시행일이 오늘(한국 날짜, UTC 자정)보다 뒤이거나 시행일을 모르면 공포(시행 전), 아니면 시행 중
 */
export function stageOn(docType: RegulatoryDocType, stage: string, effectiveDate: Date | null, today: Date): RegulatoryStage {
  if (docType === 'bill') return stage as RegulatoryStage;
  return effectiveDate && effectiveDate.getTime() <= today.getTime() ? 'in_force' : 'promulgated';
}

/** 확정 정도 — 법령은 공포된 것이라 늘 확정, 법률안은 본회의를 통과해도 공포 전에는 확정이 아니다 */
export function certaintyOf(docType: RegulatoryDocType, stage: string): RegulatoryCertainty {
  if (docType === 'law') return 'enacted';
  if (stage === 'discarded') return 'dropped';
  if (stage === 'promulgated') return 'enacted';
  if (stage === 'plenary_passed' || stage === 'transferred') return 'passed';
  return 'proposal';
}

const dateOnly = (d: Date | null): string | null => (d ? toDateOnlyString(d) : null);

/** 문서 행 → 응답. `today` 는 한국 날짜의 UTC 자정(`todayDateOnly()`) */
export function toDocumentDto(row: RegulatoryDocumentRow, today: Date): RegulatoryDocumentDto {
  const source = row.source as RegulatorySourceCode;
  const docType = row.docType as RegulatoryDocType;
  return {
    id: row.id,
    source,
    sourceName: REGULATORY_SOURCE_INFO[source].name,
    docType,
    title: row.title,
    lawName: row.lawName,
    revisionType: row.revisionType,
    stage: stageOn(docType, row.stage, row.effectiveDate, today),
    stageDate: dateOnly(row.stageDate),
    certainty: certaintyOf(docType, row.stage),
    result: row.result,
    billNo: row.billNo,
    proposerKind: row.proposerKind,
    proposer: row.proposer,
    committee: row.committee,
    ministry: row.ministry,
    lawType: row.lawType,
    promulgationNo: row.promulgationNo,
    proposedDate: dateOnly(row.proposedDate),
    plenaryDate: dateOnly(row.plenaryDate),
    promulgatedDate: dateOnly(row.promulgatedDate),
    effectiveDate: dateOnly(row.effectiveDate),
    officialUrl: officialUrl(source, row.externalId),
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastChangedAt: row.lastChangedAt ? row.lastChangedAt.toISOString() : null,
  };
}

/**
 * 비교 키 — 공백·가운뎃점·따옴표·괄호 기호를 빼고 소문자로. 법률안 제목에서 뽑은 법률명과 등록 법령명,
 * 관심 키워드와 문서 제목을 맞출 때 같은 함수를 쓴다(표기가 '개인정보 보호법'·'개인정보보호법'으로 갈려도 같은 것으로 본다)
 */
export function compareKey(text: string | null | undefined): string {
  return (text ?? '')
    .normalize('NFC')
    .replace(/[\s·ㆍ・‧∙•「」『』"'“”‘’()（）[\]]/g, '')
    .toLowerCase();
}
