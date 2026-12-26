import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  getNhiIdentities,
  getRotationStatusSummary,
  queryNhiAuditLogs,
} from '../../api/nhi';
import type { NhiIdentityType, NhiLifecycleStatus } from '../../types';
import { useFormat, useT } from '../../i18n';
import { EmptyState, Ltr, QueryState } from '../../components/ui';
import {
  identityTypeBadgeKeys,
  identityTypeLabelKeys,
  lifecycleStatusKeys,
} from './labels';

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

// ─── Type Distribution Bar ────────────────────────────────────────────────────

interface TypeDistributionProps {
  identities: Array<{ identityType: NhiIdentityType; name: string }>;
}

function TypeDistribution({ identities }: TypeDistributionProps) {
  const { t } = useT('nhi');
  const format = useFormat();
  const counts: Record<NhiIdentityType, number> = {
    IOT_DEVICE: 0,
    AI_AGENT: 0,
    SERVICE: 0,
    MACHINE_TO_MACHINE: 0,
  };

  identities.forEach((id) => {
    counts[id.identityType]++;
  });

  const total = identities.length || 1;
  const typeColors: Record<NhiIdentityType, string> = {
    IOT_DEVICE: 'bg-info',
    AI_AGENT: 'bg-purple-500',
    SERVICE: 'bg-warning',
    MACHINE_TO_MACHINE: 'bg-success',
  };

  return (
    <div className="space-y-3">
      {(Object.keys(counts) as NhiIdentityType[]).map((type) => {
        const percentage = Math.round((counts[type] / total) * 100);
        return (
          <div key={type}>
            <div className="mb-1 flex items-center justify-between text-sm">
              <span className="font-medium text-muted">
                {type === 'MACHINE_TO_MACHINE'
                  ? t('analytics.m2m')
                  : t(identityTypeLabelKeys[type])}
              </span>
              <span className="text-subtle">
                {t('analytics.countWithShare', {
                  value: format.number(counts[type]),
                  share: format.percent(percentage / 100),
                })}
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-sunken">
              <div
                className={`h-full ${typeColors[type]}`}
                style={{ width: `${percentage}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── Status Distribution ─────────────────────────────────────────────────────

interface StatusDistributionProps {
  identities: Array<{ lifecycleStatus: NhiLifecycleStatus }>;
}

function StatusDistribution({ identities }: StatusDistributionProps) {
  const { t } = useT('nhi');
  const format = useFormat();
  const counts: Record<NhiLifecycleStatus, number> = {
    PROVISIONING: 0,
    ACTIVE: 0,
    SUSPENDED: 0,
    DECOMMISSIONED: 0,
  };

  identities.forEach((id) => {
    counts[id.lifecycleStatus]++;
  });

  const statusColors: Record<NhiLifecycleStatus, string> = {
    PROVISIONING: 'bg-warning-soft text-warning-fg',
    ACTIVE: 'bg-success-soft text-success-fg',
    SUSPENDED: 'bg-warning-soft text-warning-fg',
    DECOMMISSIONED: 'bg-sunken text-muted',
  };

  return (
    <div className="flex flex-wrap gap-3">
      {(Object.keys(counts) as NhiLifecycleStatus[]).map((status) => (
        <span
          key={status}
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium ${statusColors[status]}`}
        >
          <span className="h-2 w-2 rounded-full bg-current" />
          {t('analytics.statusCount', {
            status: t(lifecycleStatusKeys[status]),
            value: format.number(counts[status]),
          })}
        </span>
      ))}
    </div>
  );
}

// ─── Simple Bar Chart ─────────────────────────────────────────────────────────

interface BarChartProps {
  data: Array<{ label: string; value: number; color: string }>;
  maxValue?: number;
}

function BarChart({ data, maxValue }: BarChartProps) {
  const format = useFormat();
  const max = maxValue ?? Math.max(...data.map((d) => d.value), 1);

  return (
    <div className="space-y-2">
      {data.map((item) => (
        <div key={item.label} className="flex items-center gap-3">
          <span className="w-32 truncate text-sm text-muted">{item.label}</span>
          <div className="flex-1">
            <div className="h-6 overflow-hidden rounded-full bg-sunken">
              <div
                className={`h-full ${item.color}`}
                style={{ width: `${Math.round((item.value / max) * 100)}%` }}
              />
            </div>
          </div>
          <span className="w-16 text-end text-sm font-medium text-fg">
            {format.number(item.value)}
          </span>
        </div>
      ))}
    </div>
  );
}

// ─── Rotation Status Card ─────────────────────────────────────────────────────

interface RotationStatusCardProps {
  total: number;
  requiring: number;
  due: number;
  overdue: number;
}

function RotationStatusCard({
  total,
  requiring,
  due,
  overdue,
}: RotationStatusCardProps) {
  const { t } = useT('nhi');
  const format = useFormat();
  const items = [
    {
      label: t('analytics.rotation.total'),
      value: total,
      color: 'bg-gray-500',
    },
    {
      label: t('analytics.rotation.requiring'),
      value: requiring,
      color: 'bg-warning',
    },
    { label: t('analytics.rotation.due'), value: due, color: 'bg-info' },
    {
      label: t('analytics.rotation.expired'),
      value: overdue,
      color: 'bg-danger',
    },
  ];

  return (
    <div className="space-y-3">
      {items.map((item) => (
        <div key={item.label} className="flex items-center justify-between">
          <span className="text-sm text-muted">{item.label}</span>
          <div className="flex items-center gap-2">
            <div className="h-2 w-20 overflow-hidden rounded-full bg-sunken">
              <div
                className={`h-full ${item.color}`}
                style={{
                  width: `${total > 0 ? Math.round((item.value / total) * 100) : 0}%`,
                }}
              />
            </div>
            <span className="w-12 text-end text-sm font-semibold text-fg">
              {format.number(item.value)}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Recent Activity Feed ────────────────────────────────────────────────────

interface ActivityItem {
  id: string;
  action: string;
  nhiIdentityId: string;
  success: boolean;
  ipAddress: string | null;
  createdAt: string;
}

interface ActivityFeedProps {
  activities: ActivityItem[];
}

function ActivityFeed({ activities }: ActivityFeedProps) {
  const { t } = useT('nhi');
  const format = useFormat();

  return (
    <div className="divide-y divide-line">
      {activities.slice(0, 20).map((activity) => (
        <div key={activity.id} className="flex items-start gap-3 py-3">
          <span
            className={`mt-1 h-2 w-2 flex-shrink-0 rounded-full ${
              activity.success ? 'bg-success' : 'bg-danger'
            }`}
          />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-fg">
              <Ltr>{activity.action}</Ltr>
            </p>
            <p className="text-xs text-subtle">
              {activity.ipAddress ? <Ltr>{activity.ipAddress}</Ltr> : '—'} ·{' '}
              {format.dateTime(activity.createdAt)}
            </p>
          </div>
          <span
            className={`flex-shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
              activity.success
                ? 'bg-success-soft text-success-fg'
                : 'bg-danger-soft text-danger-fg'
            }`}
          >
            {activity.success ? t('analytics.success') : t('analytics.failed')}
          </span>
        </div>
      ))}
    </div>
  );
}

// ─── Main Page Component ──────────────────────────────────────────────────────

export default function NhiAnalyticsPage() {
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const { t, rich } = useT('nhi');
  const format = useFormat();

  const [activityFilter, setActivityFilter] = useState<
    'all' | 'success' | 'failure'
  >('all');

  const identitiesQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['nhi-identities', name],
    queryFn: () => getNhiIdentities(name!),
    enabled: !!name,
  });

  const rotationQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['nhi-rotation-status', name],
    queryFn: () => getRotationStatusSummary(name!),
    enabled: !!name,
    retry: false,
  });

  const auditQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['nhi-audit-logs', name, activityFilter],
    queryFn: () =>
      queryNhiAuditLogs(name!, {
        max: 50,
        success:
          activityFilter === 'success'
            ? true
            : activityFilter === 'failure'
              ? false
              : undefined,
      }),
    enabled: !!name,
    refetchInterval: 60_000,
  });

  const identities = identitiesQuery.data;
  const policies = rotationQuery.data?.policies ?? [];
  const auditLogs = auditQuery.data;

  const totalIdentities = identities?.length ?? 0;

  const activeCount =
    identities?.filter((id) => id.lifecycleStatus === 'ACTIVE').length ?? 0;
  const suspendedCount =
    identities?.filter((id) => id.lifecycleStatus === 'SUSPENDED').length ?? 0;
  const decommissionedCount =
    identities?.filter((id) => id.lifecycleStatus === 'DECOMMISSIONED')
      .length ?? 0;

  const withCertificate =
    identities?.filter((id) => id.certificateFingerprint).length ?? 0;
  const enabledCount = identities?.filter((id) => id.enabled).length ?? 0;

  // Group by identity type for chart
  const typeCounts: Record<NhiIdentityType, number> = {
    IOT_DEVICE: 0,
    AI_AGENT: 0,
    SERVICE: 0,
    MACHINE_TO_MACHINE: 0,
  };
  identities?.forEach((id) => {
    typeCounts[id.identityType]++;
  });

  const typeChartData = (Object.keys(typeCounts) as NhiIdentityType[]).map(
    (type) => ({
      label:
        type === 'MACHINE_TO_MACHINE'
          ? t('analytics.m2m')
          : t(identityTypeBadgeKeys[type]),
      value: typeCounts[type],
      color:
        type === 'IOT_DEVICE'
          ? 'bg-info'
          : type === 'AI_AGENT'
            ? 'bg-purple-500'
            : type === 'SERVICE'
              ? 'bg-warning'
              : 'bg-success',
    }),
  );

  // Filter audit logs
  const filteredLogs = auditLogs ?? [];
  const successCount = filteredLogs.filter((log) => log.success).length;
  const failureCount = filteredLogs.length - successCount;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('analytics.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('analytics.subtitle', {
              realm: <span className="font-medium">{name}</span>,
            })}
          </p>
        </div>
        <button
          onClick={() => navigate(`/console/realms/${name}/nhi`)}
          className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
        >
          {t('analytics.viewAll')}
        </button>
      </div>

      <QueryState
        query={identitiesQuery}
        loading={t('analytics.loading')}
        failed={t('list.loadFailed')}
        empty={
          !totalIdentities && <EmptyState title={t('analytics.noIdentities')} />
        }
      >
        {/* Overview Stats */}
        <div>
          <h2 className="mb-3 text-base font-semibold text-fg">
            {t('analytics.overview')}
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label={t('analytics.totalIdentities')}
              value={format.number(totalIdentities)}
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
                    d="M9 3H5a2 2 0 00-2 2v4m6-6h10a2 2 0 012 2v4M9 3v18m0 0h10a2 2 0 002-2V9M9 21H5a2 2 0 01-2-2V9m0 0h18"
                  />
                </svg>
              }
            />
            <StatCard
              label={t('analytics.activeIdentities')}
              value={format.number(activeCount)}
              sublabel={t('analytics.activeHint', {
                suspended: format.number(suspendedCount),
                decommissioned: format.number(decommissionedCount),
              })}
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
                    d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
              }
            />
            <StatCard
              label={t('analytics.withCertificates')}
              value={format.number(withCertificate)}
              sublabel={t('analytics.ofTotal', {
                share: format.percent(
                  totalIdentities > 0
                    ? Math.round((withCertificate / totalIdentities) * 100) /
                        100
                    : 0,
                ),
              })}
              colorClass="bg-emerald-100"
              icon={
                <svg
                  className="h-5 w-5 text-emerald-600"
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
              label={t('analytics.enabled')}
              value={format.number(enabledCount)}
              sublabel={t('analytics.enabledRate', {
                share: format.percent(
                  totalIdentities > 0
                    ? Math.round((enabledCount / totalIdentities) * 100) / 100
                    : 0,
                ),
              })}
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
                    d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M9 19l3 3m0 0l3-3m-3 3V10"
                  />
                </svg>
              }
            />
          </div>
        </div>

        {/* Two column layout for charts */}
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Identity Type Distribution */}
          <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
            <h2 className="mb-4 text-base font-semibold text-fg">
              {t('analytics.typeDistribution')}
            </h2>
            <TypeDistribution identities={identities ?? []} />
          </div>

          {/* Status Distribution */}
          <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
            <h2 className="mb-4 text-base font-semibold text-fg">
              {t('analytics.statusDistribution')}
            </h2>
            <StatusDistribution identities={identities ?? []} />
          </div>
        </div>

        {/* Identity Type Breakdown Chart */}
        <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h2 className="mb-4 text-base font-semibold text-fg">
            {t('analytics.byType')}
          </h2>
          <BarChart data={typeChartData} />
        </div>
      </QueryState>
      <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="mb-4 text-base font-semibold text-fg">
          {t('analytics.rotationStatus')}
        </h2>
        <QueryState
          query={rotationQuery}
          loading={t('analytics.loading')}
          failed={t('analytics.rotationUnavailable')}
          empty={
            !policies.length && <EmptyState title={t('analytics.noPolicies')} />
          }
        >
          <div className="grid gap-6 lg:grid-cols-2">
            {policies.map((policy) => (
              <div key={policy.policyId}>
                <h3 className="mb-3 font-medium text-fg">
                  <bdi>{policy.policyName}</bdi>
                </h3>
                <RotationStatusCard
                  total={policy.totalCredentials}
                  requiring={policy.credentialsRequiringRotation}
                  due={policy.dueForRotation}
                  overdue={policy.mustRotate}
                />
              </div>
            ))}
          </div>
        </QueryState>
      </div>

      {/* Activity Summary */}
      <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-fg">
            {t('analytics.recentActivity')}
          </h2>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setActivityFilter('all')}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                activityFilter === 'all'
                  ? 'bg-accent-soft text-accent'
                  : 'bg-sunken text-muted hover:bg-active'
              }`}
            >
              {t('analytics.filterAll')}
            </button>
            <button
              onClick={() => setActivityFilter('success')}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                activityFilter === 'success'
                  ? 'bg-success-soft text-success-fg'
                  : 'bg-sunken text-muted hover:bg-active'
              }`}
            >
              {t('analytics.success')}
            </button>
            <button
              onClick={() => setActivityFilter('failure')}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                activityFilter === 'failure'
                  ? 'bg-danger-soft text-danger-fg'
                  : 'bg-sunken text-muted hover:bg-active'
              }`}
            >
              {t('analytics.failed')}
            </button>
          </div>
        </div>

        <QueryState
          query={auditQuery}
          loading={t('analytics.loading')}
          failed={t('analytics.activityFailed')}
          empty={
            !filteredLogs.length && (
              <EmptyState title={t('analytics.noActivity')} />
            )
          }
        >
          {/* Activity Stats */}
          <div className="mb-4 flex items-center gap-4">
            <div className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-full bg-success" />
              <span className="text-sm text-muted">
                {t('analytics.successCount', {
                  value: format.number(successCount),
                })}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-full bg-danger" />
              <span className="text-sm text-muted">
                {t('analytics.failedCount', {
                  value: format.number(failureCount),
                })}
              </span>
            </div>
            {filteredLogs.length > 0 && (
              <span className="text-sm text-subtle">
                {t('analytics.successRate', {
                  share: format.percent(
                    Math.round((successCount / filteredLogs.length) * 100) /
                      100,
                  ),
                })}
              </span>
            )}
          </div>

          <ActivityFeed activities={filteredLogs} />
        </QueryState>
      </div>
    </div>
  );
}
