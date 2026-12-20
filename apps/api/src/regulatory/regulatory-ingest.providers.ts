import { AssemblyBillClient } from './assembly-bill.client';
import { RegulatoryIngestService } from './regulatory-ingest.service';

/**
 * 수집 쪽(T-241) 제공자 — 수집기·원천 클라이언트를 더하면 여기에 적는다(모듈 파일은 고치지 않는다).
 * 법제처 목록은 `LawGoKrModule` 의 `LawGoKrService` 가, 응답 캐시는 같은 모듈의 `LawGoKrCache` 가 맡는다
 */
export const INGEST_PROVIDERS = [RegulatoryIngestService, AssemblyBillClient];
