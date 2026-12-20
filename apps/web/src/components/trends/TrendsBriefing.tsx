import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { useI18n } from '../../i18n/useI18n';
import type { DocumentPreset, RegulatorySummary } from '../../api/regulatory';
import { briefingCells, formatCount } from '../../lib/regulatoryView';

/** 칸 왼쪽 띠의 색 — 배지와 같은 뜻(법률안 amber, 국회 통과 sky, 공포 emerald), 시행 예정은 강조색 */
const CELL_COLOR: Record<DocumentPreset, string> = {
  newBills: 'border-l-amber-400',
  plenaryPassed: 'border-l-sky-400',
  promulgated: 'border-l-emerald-500',
  upcoming: 'border-l-gold-500',
};

/**
 * 최근 7일 요약 네 칸(T-243, SRS LAW-34) — 새 법률안 / 국회 통과 / 공포 / 30일 안 시행. 누르면 '전체 동향' 탭이 서버의
 * 요약과 같은 조건(preset)으로 걸려 숫자와 목록 건수가 맞는다. 그 숫자를 내는 원천이 아직 수집 전이면 0 대신 줄표와
 * '수집 전'을 보인다 — 0 은 '소식 없음'으로 읽힌다
 */
export default function TrendsBriefing({ summary }: { summary: Pick<RegulatorySummary, 'briefing' | 'sources'> }) {
  const { t } = useI18n();
  return (
    <section aria-labelledby="trends-briefing-title" data-testid="trends-briefing">
      <h2 id="trends-briefing-title" className="text-sm font-semibold text-gray-800 mb-2">
        {t('regulatory.briefing.title', { days: summary.briefing.days })}
      </h2>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {briefingCells(summary).map((c) => {
          const label = t(c.labelKey);
          const value = c.value === null ? t('regulatory.briefing.notCollected') : formatCount(c.value);
          return (
            <Link
              key={c.preset}
              to={c.to}
              aria-label={t('regulatory.briefing.open', { label, value })}
              className={clsx('stat-card block hover:bg-navy-50/60 transition-colors', CELL_COLOR[c.preset])}
              data-testid={`trends-briefing-${c.preset}`}
            >
              <div className="text-xs text-gray-500">{label}</div>
              <div className="text-2xl font-bold text-gray-900 tabular-nums mt-0.5">{c.value === null ? '—' : value}</div>
              <div className="text-[11px] text-gray-500 mt-0.5">{c.value === null ? value : t(c.subKey)}</div>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
