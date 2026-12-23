import { useQuery } from '@tanstack/react-query';
import { mergeUpcoming, recentlyRevised } from '../lib/policyRevisionFeed';
import { Link, useNavigate } from 'react-router-dom';
import { policiesApi } from '../api/policies';
import { useAuthStore } from '../stores/authStore';
import { FileText, FileUp, Search, Plus, ArrowRight } from 'lucide-react';
import { useMemo } from 'react';
import { useI18n } from '../i18n/useI18n';
import { PageHeader } from '../components/ui/PageHeader';
import { EmptyState } from '../components/ui/EmptyState';
import DashboardStatCards from '../components/dashboard/DashboardStatCards';
import LawAmendmentSection from '../components/dashboard/LawAmendmentSection';
import TrendsEntry from '../components/dashboard/TrendsEntry';
import DashboardAskEntry from '../components/DashboardAskEntry';

type UserRole = 'admin' | 'editor' | 'viewer';

function isUserRole(value: string): value is UserRole {
  return value === 'admin' || value === 'editor' || value === 'viewer';
}

function getPolicyMeta(policy: any) {
  const meta = policy?.metadata && typeof policy.metadata === 'object' ? policy.metadata : {};
  const department = typeof meta.department === 'string' ? meta.department.trim() : '';
  const category = typeof meta.category === 'string' ? meta.category.trim() : '';
  return { department, category };
}

export default function DashboardPage() {
  const { t, locale } = useI18n();
  const { user } = useAuthStore();
  const navigate = useNavigate();

  const roleLabel = useMemo(
    () => ({
      admin: t('role.admin'),
      editor: t('role.editor'),
      viewer: t('role.viewer'),
    }),
    [t, locale],
  );

  const { data: policies = [] } = useQuery({
    queryKey: ['policies'],
    queryFn: policiesApi.list,
  });

  // 승인된 미래 시행 조문 개정 — 예고에 함께(T-132 ⑤). 못 받아도 규정 시행일 예고는 그대로 보이되, 못 받은 것을 알린다(T-213 — 카드 수와 목록이 어긋나 보이지 않게)
  const { data: scheduledChanges = [], isError: scheduledFailed } = useQuery({
    queryKey: ['policies', 'scheduled-changes'],
    queryFn: () => policiesApi.scheduledChanges(20),
  });

  const recentPolicies = useMemo(() => {
    return [...policies]
      .sort((a: any, b: any) => {
        const ta = new Date(a.updatedAt || a.createdAt || 0).getTime();
        const tb = new Date(b.updatedAt || b.createdAt || 0).getTime();
        return tb - ta;
      })
      .slice(0, 6);
  }, [policies]);

  // 최근 개정 / 제·개정 예고 (T-78)
  const revised = useMemo(() => recentlyRevised(policies as any[], 5), [policies]);
  const upcoming = useMemo(() => mergeUpcoming(policies as any[], scheduledChanges, 5), [policies, scheduledChanges]);

  const canCreate = user?.role === 'admin' || user?.role === 'editor';

  return (
    <div className="page-shell">
      <PageHeader
        title={t('dashboard.bannerHeadline')}
        description={t('dashboard.welcomeLine', {
          name: user?.name || '',
          role: user?.role && isUserRole(user.role) ? roleLabel[user.role] : user?.role || '',
        })}
        actions={
          <button
            type="button"
            className="btn-secondary text-sm"
            onClick={() => navigate('/search')}
          >
            <Search size={15} />
            {t('dashboard.quickSearch')}
          </button>
        }
      />

      {/* 규정 질문 입구(T-217) — 켜져 있을 때만. 열람자는 대시보드에 오지 않고 메뉴로 묻는다 */}
      <DashboardAskEntry />

      {/* 지표 카드 넷과 늘 보이는 법령 개정 구역(T-213, SRS LAW-29·LAW-19) — 관리자·편집자만(열람자는 개정 후보·연결을 보지 않는다) */}
      {canCreate && <DashboardStatCards />}
      {canCreate && <LawAmendmentSection />}
      {/* 입법 동향 입구(T-243, SRS LAW-34) — 확인 전 검토 항목 수와 최근 7일 숫자. 조회가 실패하면 구역이 스스로 숨는다 */}
      {canCreate && <TrendsEntry />}

      {/* 관리자·편집자에게는 늘 그린다 — 지표 카드 '사내 시행 예정'이 가리키는 곳(#dashboard-scheduled)이 비어도 있어야 한다 */}
      {(canCreate || revised.length > 0 || upcoming.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
          <div className="section-card">
            <div className="section-card__head">
              <h2>{t('dashboard.revised.title')}</h2>
              <Link to="/policies" className="text-xs text-navy-200 hover:text-white inline-flex items-center gap-1">
                {t('dashboard.viewAll')} <ArrowRight size={12} />
              </Link>
            </div>
            {revised.length === 0 ? (
              <p className="px-4 py-6 text-sm text-gray-500">{t('dashboard.revised.empty')}</p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {revised.map((policy) => (
                  <li key={policy.id}>
                    <Link
                      to={'/policies/' + policy.id}
                      className="flex items-center gap-3 px-4 py-2.5 hover:bg-navy-50/80"
                    >
                      <span className="text-xs text-gray-500 tabular-nums shrink-0">{policy.dateKey}</span>
                      <span className="min-w-0 flex-1 truncate text-sm text-gray-900">{policy.title}</span>
                      <span className="text-[11px] text-gray-400 font-mono shrink-0">{policy.code}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* 지표 카드 '사내 시행 예정'이 이 구역으로 온다(id) */}
          <div className="section-card scroll-mt-4" id="dashboard-scheduled">
            <div className="section-card__head">
              <h2>{t('dashboard.upcoming.title')}</h2>
            </div>
            {scheduledFailed && (
              <p className="px-4 pt-3 text-xs text-red-700" role="alert">
                {t('dashboard.upcoming.loadFailed')}
              </p>
            )}
            {upcoming.length === 0 ? (
              // 조문 시행 예정을 못 받았으면 '없습니다'라고 단정하지 않는다(위 실패 안내만)
              scheduledFailed ? null : <p className="px-4 py-6 text-sm text-gray-500">{t('dashboard.upcoming.empty')}</p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {upcoming.map((item) => (
                  <li key={item.key}>
                    <Link
                      to={'/policies/' + item.policyId}
                      className="flex items-center gap-3 px-4 py-2.5 hover:bg-amber-50/60"
                      title={
                        item.firstArticle
                          ? item.articleCount > 1
                            ? t('dashboard.upcoming.firstMore', { first: item.firstArticle, n: item.articleCount - 1 })
                            : item.firstArticle
                          : undefined
                      }
                    >
                      <span className="text-[11px] rounded px-1.5 py-0.5 border border-amber-200 bg-amber-50 text-amber-800 shrink-0 tabular-nums">
                        {t('dashboard.upcoming.daysLeft', { n: item.daysLeft })}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm text-gray-900">
                        {item.title}
                        {item.articleCount > 0 && (
                          <span className="ml-1.5 text-xs text-gray-500">{t('dashboard.upcoming.amend', { n: item.articleCount })}</span>
                        )}
                        {item.repealCount > 0 && (
                          <span className="ml-1.5 text-xs text-red-700">{t('dashboard.upcoming.repeal', { n: item.repealCount })}</span>
                        )}
                      </span>
                      <span className="text-xs text-gray-500 tabular-nums shrink-0">{item.dateKey}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      <div className="section-card">
        <div className="section-card__head">
          <h2>{t('dashboard.continueWork')}</h2>
          <Link to="/policies" className="text-xs text-navy-200 hover:text-white inline-flex items-center gap-1">
            {t('dashboard.viewAll')} <ArrowRight size={12} />
          </Link>
        </div>
        {recentPolicies.length === 0 ? (
          <EmptyState
            icon={FileText}
            title={t('dashboard.empty')}
            description={t('policies.subtitle', { n: 0 })}
            action={
              canCreate ? (
                // 이미 쓰고 있는 규정을 옮겨 오는 경우가 대부분이라 PDF 가져오기를 앞에 둔다.
                // 손으로 옮겨 적으면 조·항을 하나씩 넣어야 한다(대표 피드백, 2026-10-07).
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link to="/policies/import" className="btn-primary text-sm">
                    <FileUp size={14} /> {t('dashboard.importPdf')}
                  </Link>
                  <Link to="/policies" className="btn-secondary text-sm">
                    <Plus size={14} /> {t('dashboard.addPolicy')}
                  </Link>
                </div>
              ) : undefined
            }
          />
        ) : (
          <ul className="divide-y divide-gray-100">
            {recentPolicies.map((policy: any) => {
              const meta = getPolicyMeta(policy);
              return (
                <li key={policy.id}>
                  <Link
                    to={'/policies/' + policy.id}
                    className="flex items-center gap-3 px-4 py-3 hover:bg-navy-50/80 transition-colors group"
                  >
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-navy-50 text-navy-700">
                      <FileText size={18} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-gray-900 group-hover:text-navy-800 truncate">
                        {policy.title}
                      </div>
                      <div className="text-xs text-gray-500 font-mono mt-0.5">{policy.code}</div>
                      {(meta.department || meta.category) && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {meta.department ? (
                            <span className="text-[10px] rounded bg-indigo-50 text-indigo-700 px-1.5 py-0.5 border border-indigo-100">
                              {meta.department}
                            </span>
                          ) : null}
                          {meta.category ? (
                            <span className="text-[10px] rounded bg-emerald-50 text-emerald-700 px-1.5 py-0.5 border border-emerald-100">
                              {meta.category}
                            </span>
                          ) : null}
                        </div>
                      )}
                    </div>
                    <span
                      className={`text-xs px-2 py-0.5 rounded-md border shrink-0 ${
                        policy.isActive
                          ? 'bg-blue-50 text-blue-700 border-blue-200'
                          : 'bg-gray-50 text-gray-500 border-gray-200'
                      }`}
                    >
                      {policy.isActive ? t('dashboard.active') : t('dashboard.inactive')}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
