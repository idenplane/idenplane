import { QueryState, Ltr } from '../../components/ui';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import {
  getConsentStatistics,
  type ConsentStatistics,
} from '../../api/consent';
import { useFormat, useT } from '../../i18n';

// ─── Stat Card ────────────────────────────────────────────────────────────────

interface StatCardProps {
  label: string;
  value: string;
  sublabel?: string;
  colorClass: string;
  icon: React.ReactNode;
}

function StatCard({ label, value, sublabel, colorClass, icon }: StatCardProps) {
  return (
    <div className="rounded-lg border border-line bg-surface p-5 shadow-sm">
      <div className="flex items-start gap-4">
        <div
          className={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg ${colorClass}`}
        >
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-subtle">{label}</p>
          <p className="text-2xl font-bold text-fg">{value}</p>
          {sublabel && <p className="mt-0.5 text-xs text-subtle">{sublabel}</p>}
        </div>
      </div>
    </div>
  );
}

// ─── Main Page ───────────────────────────────────────────────────────────────

export default function ConsentStatisticsPage() {
  const { t, rich } = useT('consent');
  const format = useFormat();
  const { name } = useParams<{ name: string }>();

  const statsQuery = useQuery<ConsentStatistics>({
    meta: { feedback: 'local' },
    queryKey: ['consentStatistics', name],
    queryFn: () => getConsentStatistics(name!),
    enabled: !!name,
    staleTime: 60_000,
  });
  const { data: stats } = statsQuery;

  return (
    <QueryState
      query={statsQuery}
      loading={t('stats.loading')}
      failed={t('stats.loadFailed')}
    >
      <div>
        {/* Header */}
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-fg">{t('stats.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('stats.subtitle', {
              realm: <Ltr className="font-medium">{name}</Ltr>,
            })}
          </p>
        </div>

        {/* Stats grid */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <StatCard
            label={t('stats.totalConsents')}
            value={format.number(stats?.totalConsents ?? 0)}
            colorClass="bg-accent-soft"
            icon={
              <svg
                className="h-5 w-5 text-accent"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
            }
          />
          <StatCard
            label={t('stats.users24h')}
            value={format.number(stats?.activeUsersWithConsents24h ?? 0)}
            sublabel={t('stats.users24hHint')}
            colorClass="bg-success-soft"
            icon={
              <svg
                className="h-5 w-5 text-success"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"
                />
              </svg>
            }
          />
          <StatCard
            label={t('stats.users7d')}
            value={format.number(stats?.activeUsersWithConsents7d ?? 0)}
            sublabel={t('stats.users7dHint')}
            colorClass="bg-info-soft"
            icon={
              <svg
                className="h-5 w-5 text-info"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"
                />
              </svg>
            }
          />
          <StatCard
            label={t('stats.users30d')}
            value={format.number(stats?.activeUsersWithConsents30d ?? 0)}
            sublabel={t('stats.users30dHint')}
            colorClass="bg-purple-100"
            icon={
              <svg
                className="h-5 w-5 text-purple-600"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"
                />
              </svg>
            }
          />
          <StatCard
            label={t('stats.actions24h')}
            value={format.number(stats?.consentActionsLast24h ?? 0)}
            sublabel={t('stats.actions24hHint')}
            colorClass="bg-teal-100"
            icon={
              <svg
                className="h-5 w-5 text-teal-600"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M13 10V3L4 14h7v7l9-11h-7z"
                />
              </svg>
            }
          />
          <StatCard
            label={t('stats.actions7d')}
            value={format.number(stats?.consentActionsLast7d ?? 0)}
            sublabel={t('stats.actions7dHint')}
            colorClass="bg-cyan-100"
            icon={
              <svg
                className="h-5 w-5 text-cyan-600"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M13 10V3L4 14h7v7l9-11h-7z"
                />
              </svg>
            }
          />
          <StatCard
            label={t('stats.actions30d')}
            value={format.number(stats?.consentActionsLast30d ?? 0)}
            sublabel={t('stats.actions30dHint')}
            colorClass="bg-sky-100"
            icon={
              <svg
                className="h-5 w-5 text-sky-600"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M13 10V3L4 14h7v7l9-11h-7z"
                />
              </svg>
            }
          />
          <StatCard
            label={t('stats.pendingDeletions')}
            value={format.number(stats?.pendingDeletions ?? 0)}
            sublabel={t('stats.pendingDeletionsHint')}
            colorClass="bg-warning-soft"
            icon={
              <svg
                className="h-5 w-5 text-warning"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                />
              </svg>
            }
          />
        </div>

        {/* Consents by Category */}
        <div className="mt-8">
          <h2 className="mb-3 text-base font-semibold text-fg">
            {t('stats.byCategory.title')}
          </h2>
          {stats?.consentsByCategory && stats.consentsByCategory.length > 0 ? (
            <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-line text-sm">
                  <thead className="bg-sunken">
                    <tr>
                      <th
                        scope="col"
                        className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                      >
                        {t('stats.byCategory.category')}
                      </th>
                      <th
                        scope="col"
                        className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                      >
                        {t('stats.byCategory.totalGrants')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {stats.consentsByCategory.map((cat) => (
                      <tr key={cat.categoryId} className="hover:bg-hover">
                        <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-fg">
                          {cat.categoryName}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                          {format.number(cat.totalGrants)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-line bg-surface p-6 text-center text-sm text-subtle">
              {t('stats.byCategory.empty')}
            </div>
          )}
        </div>
      </div>
    </QueryState>
  );
}
