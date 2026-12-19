import { RegulatoryItemsService } from './regulatory-items.service';
import { RegulatoryKeywordsService } from './regulatory-keywords.service';
import { RegulatoryMatchService } from './regulatory-match.service';
import { RegulatoryTrendsService } from './regulatory-trends.service';

/** 회사별 맞추기 쪽(T-242) 제공자 — 키워드·검토 항목 서비스를 더하면 여기에 적는다(모듈 파일은 고치지 않는다) */
export const MATCH_PROVIDERS = [RegulatoryMatchService, RegulatoryItemsService, RegulatoryKeywordsService, RegulatoryTrendsService];
