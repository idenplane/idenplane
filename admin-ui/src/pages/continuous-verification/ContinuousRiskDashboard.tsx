import { useParams, Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  getContinuousRiskDashboard,
  listSessionProfiles,
  type ContinuousRiskDashboard as DashboardData,
  type SessionRiskProfile,
} from '../../api/continuousVerification';
import { useT, useFormat } from '../../i18n';
import { EmptyState, Ltr, QueryState } from '../../components/ui';
import { RiskLevelBadge } from './RiskBadges';

// ─── Stat Card ────────────────────────────────────────────────────────────────

interface StatCardProps {
  label: string;
  value: number | string;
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

// ─── Distribution Bar ─────────────────────────────────────────────────────────

interface DistributionBarProps {
  distribution: { LOW: number; MEDIUM: number; HIGH: number; CRITICAL: number };
  total: number;
}

function DistributionBar({ distribution, total }: DistributionBarProps) {
  const { t } = useT('continuous-verification');
  const format = useFormat();
  const levels: Array<{
    key: keyof typeof distribution;
    label: string;
    color: string;
  }> = [
    { key: 'LOW', label: t('riskLevel.low'), color: 'bg-success' },
    { key: 'MEDIUM', label: t('riskLevel.medium'), color: 'bg-warning' },
    { key: 'HIGH', label: t('riskLevel.high'), color: 'bg-warning' },
    { key: 'CRITICAL', label: t('riskLevel.critical'), color: 'bg-danger' },
  ];

  if (total === 0) {
    return (
      <div className="flex h-6 w-full items-center rounded-full bg-sunken text-xs text-subtle">
        {t('distribution.noActiveSessions')}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex h-6 w-full overflow-hidden rounded-full">
        {levels.map(({ key, label, color }) => {
          const count = distribution[key];
          const pct = (count / total) * 100;
          return (
            <div
              key={key}
              className={color}
              style={{ width: `${pct}%` }}
              title={t('distribution.segmentTitle', {
                level: label,
                count: format.number(count),
                percent: format.percent(count / total, {
                  maximumFractionDigits: 1,
                }),
              })}
            />
          );
        })}
      </div>
      <div className="flex justify-between text-xs">
        {levels.map(({ key, label }) => {
          const count = distribution[key];
          const percent = format.percent(total > 0 ? count / total : 0, {
            maximumFractionDigits: 0,
          });
          return (
            <div key={key} className="flex items-center gap-1">
              <span className="font-medium text-muted">
                {format.number(count)}
              </span>
              <span className="text-subtle">
                {t('distribution.legend', { level: label, percent })}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Trend Row ────────────────────────────────────────────────────────────────

function TrendRow({
  trend,
}: {
  trend: { date: string; total: number; stepUp: number; terminate: number };
}) {
  const { t } = useT('continuous-verification');
  const format = useFormat();
  return (
    <div className="flex items-center justify-between border-b border-line py-2 text-sm">
      <span className="text-subtle">{format.date(trend.date)}</span>
      <div className="flex items-center gap-4">
        <span className="text-muted">
          {t('trend.events', { count: trend.total })}
        </span>
        {trend.stepUp > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-fg">
            {t('trend.stepUp', { count: trend.stepUp })}
          </span>
        )}
        {trend.terminate > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger-fg">
            {t('trend.terminated', { count: trend.terminate })}
          </span>
        )}
      </div>
    </div>
  );
}

// ─── High Risk Session Row ────────────────────────────────────────────────────

function HighRiskRow({
  profile,
  realmName,
}: {
  profile: SessionRiskProfile;
  realmName: string;
}) {
  const { t } = useT('continuous-verification');
  const format = useFormat();
  return (
    <tr className="hover:bg-hover">
      <td className="whitespace-nowrap px-4 py-3 text-sm">
        <Link
          to={`/console/realms/${realmName}/users/${profile.userId}`}
          className="font-medium text-accent hover:text-accent"
        >
          <Ltr>{profile.userId}</Ltr>
        </Link>
      </td>
      <td className="whitespace-nowrap px-4 py-3 text-sm text-subtle">
        <Ltr>{profile.sessionId.slice(0, 8)}...</Ltr>
      </td>
      <td className="whitespace-nowrap px-4 py-3 text-sm">
        <RiskLevelBadge level={profile.riskLevel} />
      </td>
      <td className="whitespace-nowrap px-4 py-3 text-sm">
        <span
          className={
            profile.riskScore >= 70 ? 'font-bold text-danger' : 'text-muted'
          }
        >
          {format.number(profile.riskScore, { maximumFractionDigits: 0 })}
        </span>
      </td>
      <td className="whitespace-nowrap px-4 py-3 text-sm">
        <span
          className={
            profile.trustScore <= 30 ? 'font-bold text-danger' : 'text-muted'
          }
        >
          {format.number(profile.trustScore, { maximumFractionDigits: 0 })}
        </span>
      </td>
      <td className="whitespace-nowrap px-4 py-3 text-sm">
        {profile.stepUpRequired ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-fg">
            {t('action.stepUp')}
          </span>
        ) : profile.terminateSession ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger-fg">
            {t('action.terminate')}
          </span>
        ) : (
          <span className="text-subtle">{t('highRisk.ok')}</span>
        )}
      </td>
      <td className="whitespace-nowrap px-4 py-3 text-sm text-subtle">
        {profile.lastEvaluatedAt
          ? format.dateTime(profile.lastEvaluatedAt)
          : '—'}
      </td>
      <td className="whitespace-nowrap px-4 py-3 text-end">
        <Link
          to={`/console/realms/${realmName}/risk-sessions/${profile.sessionId}`}
          className="text-sm font-medium text-accent hover:text-accent"
        >
          {t('highRisk.details')}
        </Link>
      </td>
    </tr>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function ContinuousRiskDashboard() {
  const { t, rich } = useT('continuous-verification');
  const format = useFormat();
  const { name: realmName } = useParams<{ name: string }>();
  const oneDecimal = { minimumFractionDigits: 1, maximumFractionDigits: 1 };

  const dashboardQuery = useQuery<DashboardData>({
    meta: { feedback: 'local' },
    queryKey: ['continuousRiskDashboard', realmName],
    queryFn: () => getContinuousRiskDashboard(realmName!),
    enabled: !!realmName,
    refetchInterval: 60_000,
  });

  const profilesQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['sessionRiskProfiles', realmName],
    queryFn: () => listSessionProfiles(realmName!, { max: 10 }),
    enabled: !!realmName,
    refetchInterval: 60_000,
  });

  const dashboard = dashboardQuery.data;
  const highRiskProfiles = profilesQuery.data?.items.filter(
    (p) =>
      p.riskLevel === 'HIGH' ||
      p.riskLevel === 'CRITICAL' ||
      p.stepUpRequired ||
      p.terminateSession,
  );

  const totalDistribution = dashboard
    ? dashboard.distribution.LOW +
      dashboard.distribution.MEDIUM +
      dashboard.distribution.HIGH +
      dashboard.distribution.CRITICAL
    : 0;

  const thClass =
    'px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('dashboard.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('dashboard.subtitle', {
              realm: <Ltr className="font-medium">{realmName}</Ltr>,
            })}
          </p>
        </div>
        <div className="flex gap-2">
          <Link
            to={`/console/realms/${realmName}/risk-policies`}
            className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('dashboard.riskPolicies')}
          </Link>
        </div>
      </div>

      <QueryState
        query={dashboardQuery}
        loading={t('dashboard.loading')}
        failed={t('dashboard.failed')}
      >
        {dashboard && (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                label={t('dashboard.activeSessions')}
                value={format.number(dashboard.activeSessions)}
                sublabel={t('dashboard.evaluatedTimes', {
                  count: dashboard.totalEvaluations,
                })}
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
                      d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
                    />
                  </svg>
                }
              />
              <StatCard
                label={t('dashboard.stepUpTriggered')}
                value={format.number(dashboard.stepUpTriggered)}
                sublabel={t('dashboard.stepUpTriggeredHint')}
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
                      d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"
                    />
                  </svg>
                }
              />
              <StatCard
                label={t('dashboard.sessionsTerminated')}
                value={format.number(dashboard.sessionsTerminated)}
                sublabel={t('dashboard.sessionsTerminatedHint')}
                colorClass="bg-danger-soft"
                icon={
                  <svg
                    className="h-5 w-5 text-danger"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"
                    />
                  </svg>
                }
              />
              <StatCard
                label={t('dashboard.avgRiskScore')}
                value={format.number(dashboard.avgRiskScore, oneDecimal)}
                sublabel={t('dashboard.avgTrust', {
                  score: format.number(dashboard.avgTrustScore, oneDecimal),
                })}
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
            </div>

            {/* Risk Distribution */}
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
                <h2 className="mb-4 text-base font-semibold text-fg">
                  {t('dashboard.riskDistribution')}
                </h2>
                <DistributionBar
                  distribution={dashboard.distribution}
                  total={totalDistribution}
                />
                <p className="mt-2 text-xs text-subtle">
                  {t('dashboard.period', {
                    from: format.date(dashboard.period.from),
                    to: format.date(dashboard.period.to),
                  })}
                </p>
              </div>

              {/* Trend */}
              <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
                <h2 className="mb-3 text-base font-semibold text-fg">
                  {t('dashboard.dailyTrend')}
                </h2>
                {dashboard.trend.length > 0 ? (
                  <div className="space-y-0">
                    {dashboard.trend.slice(-7).map((day) => (
                      <TrendRow key={day.date} trend={day} />
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-subtle">
                    {t('dashboard.noTrend')}
                  </p>
                )}
              </div>
            </div>
          </>
        )}
      </QueryState>
      {/* High Risk Sessions */}
      <div className="rounded-lg border border-line bg-surface shadow-sm">
        <div className="border-b border-line px-6 py-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-fg">
              {t('highRisk.title')}
            </h2>
          </div>
        </div>
        <QueryState
          query={profilesQuery}
          loading={t('highRisk.loading')}
          failed={t('highRisk.failed')}
          empty={
            !highRiskProfiles?.length && (
              <EmptyState title={t('highRisk.empty')} />
            )
          }
        >
          <p className="px-6 py-3 text-sm text-subtle">
            {t('highRisk.requiringAttention', {
              count: highRiskProfiles?.length ?? 0,
            })}
          </p>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-line text-sm">
              <thead className="bg-sunken">
                <tr>
                  <th scope="col" className={thClass}>
                    {t('highRisk.col.user')}
                  </th>
                  <th scope="col" className={thClass}>
                    {t('highRisk.col.session')}
                  </th>
                  <th scope="col" className={thClass}>
                    {t('col.riskLevel')}
                  </th>
                  <th scope="col" className={thClass}>
                    {t('col.riskScore')}
                  </th>
                  <th scope="col" className={thClass}>
                    {t('col.trustScore')}
                  </th>
                  <th scope="col" className={thClass}>
                    {t('highRisk.col.status')}
                  </th>
                  <th scope="col" className={thClass}>
                    {t('col.lastEvaluated')}
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle"
                  >
                    {t('col.actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {highRiskProfiles?.map((profile) => (
                  <HighRiskRow
                    key={profile.id}
                    profile={profile}
                    realmName={realmName!}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </QueryState>
        <div className="border-t border-line px-6 py-3 text-xs text-subtle">
          {t('dashboard.autoRefresh')}
        </div>
      </div>
    </div>
  );
}
