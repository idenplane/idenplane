import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { getAllRealms } from '../api/realms';
import {
  getLoginEvents,
  getAdminEvents,
  type LoginEvent,
  type AdminEvent,
} from '../api/events';
import { getRealmStats, getHealthStatus, type RealmStats } from '../api/stats';
import { Card, Badge, EmptyState, Icons, QueryState } from '../components/ui';
import FailedLoginHeatmap from '../components/dashboard/FailedLoginHeatmap';
import LockedUsersPanel from '../components/dashboard/LockedUsersPanel';
import BlockedIpsPanel from '../components/dashboard/BlockedIpsPanel';
import { CanWrite, SuperAdminOnly } from '../components/PermissionGate';
import { useFormat, useT } from '../i18n';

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
    <Card padding="sm">
      <div className="flex items-start gap-4">
        <div
          className={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg ${colorClass}`}
        >
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12.5px] font-medium text-muted">
            {label}
          </p>
          <p className="text-[26px] font-bold leading-tight tracking-[-0.02em] text-fg">
            {value}
          </p>
          {sublabel && <p className="mt-0.5 text-xs text-subtle">{sublabel}</p>}
        </div>
      </div>
    </Card>
  );
}

// ─── Quick-action Button ──────────────────────────────────────────────────────

interface QuickActionProps {
  label: string;
  description: string;
  onClick: () => void;
  icon: React.ReactNode;
}

function QuickAction({ label, description, onClick, icon }: QuickActionProps) {
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-xl border border-line bg-surface p-4 text-start shadow-soft transition-all duration-150 hover:-translate-y-px hover:border-accent/40 hover:shadow-lift focus-visible:outline-none focus-visible:shadow-[var(--shadow-focus)]"
    >
      <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
        {icon}
      </div>
      <div>
        <p className="text-sm font-semibold text-fg">{label}</p>
        <p className="text-xs text-muted">{description}</p>
      </div>
    </button>
  );
}

// ─── Health Badge ─────────────────────────────────────────────────────────────

function HealthBadge({ status }: { status: string }) {
  const { t } = useT('dashboard');
  const isUp = status === 'ok';
  return (
    <Badge variant={isUp ? 'success' : 'danger'} dot>
      {isUp ? t('health.healthy') : t('health.degraded')}
    </Badge>
  );
}

// ─── Event type badge ─────────────────────────────────────────────────────────

const ERROR_SUFFIX = ['_ERROR', '_FAILURE'];

function isErrorType(type: string) {
  return ERROR_SUFFIX.some((s) => type.endsWith(s));
}

function EventTypeBadge({ type }: { type: string }) {
  return (
    <Badge variant={isErrorType(type) ? 'danger' : 'success'} mono>
      {type}
    </Badge>
  );
}

// ─── Per-realm stats section ──────────────────────────────────────────────────

function RealmStatsSection({ realmName }: { realmName: string }) {
  const navigate = useNavigate();
  const { t, rich } = useT('dashboard');
  const format = useFormat();

  const statsQuery = useQuery<RealmStats>({
    meta: { feedback: 'local' },
    queryKey: ['realmStats', realmName],
    queryFn: () => getRealmStats(realmName),
    staleTime: 60_000,
  });

  const loginQuery = useQuery<LoginEvent[]>({
    meta: { feedback: 'local' },
    queryKey: ['dashboardLoginEvents', realmName],
    queryFn: () => getLoginEvents(realmName, { max: 20 }),
    refetchInterval: 60_000,
    staleTime: 60_000,
  });

  const adminQuery = useQuery<AdminEvent[]>({
    meta: { feedback: 'local' },
    queryKey: ['dashboardAdminEvents', realmName],
    queryFn: () => getAdminEvents(realmName, { max: 20 }),
    refetchInterval: 60_000,
    staleTime: 60_000,
  });

  const stats = statsQuery.data;
  // Keep the other source visible when one of the two feeds is refused.
  const loginEvents = loginQuery.isSuccess ? loginQuery.data : undefined;
  const adminEvents = adminQuery.isSuccess ? adminQuery.data : undefined;
  const recentEvents = useMemo(
    () =>
      [
        ...(loginEvents ?? []).map((e) => ({
          id: e.id,
          kind: 'login' as const,
          type: e.type,
          detail: e.userId
            ? t('events.user', { id: e.userId })
            : e.clientId
              ? t('events.client', { id: e.clientId })
              : '—',
          ip: e.ipAddress,
          error: e.error,
          createdAt: e.createdAt,
        })),
        ...(adminEvents ?? []).map((e) => ({
          id: e.id,
          kind: 'admin' as const,
          type: `${e.operationType} ${e.resourceType}`,
          detail: e.resourcePath,
          ip: e.ipAddress,
          error: null,
          createdAt: e.createdAt,
        })),
      ]
        .sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        )
        .slice(0, 20),
    [loginEvents, adminEvents, t],
  );

  const totalRate =
    (stats?.loginSuccessCount ?? 0) + (stats?.loginFailureCount ?? 0);
  const successRate =
    totalRate > 0
      ? Math.round(((stats?.loginSuccessCount ?? 0) / totalRate) * 100)
      : null;

  return (
    <div className="mt-8 space-y-6">
      {/* Stats cards */}
      <div>
        <h2 className="mb-3 text-base font-semibold text-fg">
          {rich('stats.title', {
            realm: (
              <button
                className="text-accent hover:underline"
                onClick={() => navigate(`/console/realms/${realmName}`)}
              >
                {realmName}
              </button>
            ),
          })}
        </h2>
        <QueryState
          query={statsQuery}
          loading={t('loading')}
          failed={t('stats.loadFailed')}
        >
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <StatCard
              label={t('stats.activeUsers24h')}
              value={format.number(stats?.activeUsers24h ?? 0)}
              sublabel={t('stats.activeUsers24hHint')}
              colorClass="bg-accent-soft"
              icon={<Icons.Users className="h-5 w-5 text-accent" />}
            />
            <StatCard
              label={t('stats.activeUsers7d')}
              value={format.number(stats?.activeUsers7d ?? 0)}
              sublabel={t('stats.activeUsers7dHint')}
              colorClass="bg-info-soft"
              icon={<Icons.Groups className="h-5 w-5 text-info" />}
            />
            <StatCard
              label={t('stats.activeUsers30d')}
              value={format.number(stats?.activeUsers30d ?? 0)}
              sublabel={t('stats.activeUsers30dHint')}
              colorClass="bg-purple-100"
              icon={<Icons.Activity className="h-5 w-5 text-purple-600" />}
            />
            <StatCard
              label={t('stats.loginSuccesses')}
              value={format.number(stats?.loginSuccessCount ?? 0)}
              sublabel={
                successRate !== null
                  ? t('stats.successRate', { rate: successRate })
                  : undefined
              }
              colorClass="bg-success-soft"
              icon={<Icons.CheckCircle className="h-5 w-5 text-success" />}
            />
            <StatCard
              label={t('stats.loginFailures')}
              value={format.number(stats?.loginFailureCount ?? 0)}
              sublabel={
                successRate !== null
                  ? t('stats.failureRate', { rate: 100 - successRate })
                  : undefined
              }
              colorClass="bg-danger-soft"
              icon={<Icons.XCircle className="h-5 w-5 text-danger" />}
            />
            <StatCard
              label={t('stats.activeSessions')}
              value={format.number(stats?.activeSessionCount ?? 0)}
              sublabel={t('stats.activeSessionsHint')}
              colorClass="bg-warning-soft"
              icon={<Icons.Sessions className="h-5 w-5 text-warning" />}
            />
          </div>
        </QueryState>
      </div>

      {/* Failed-login heatmap */}
      <FailedLoginHeatmap realmName={realmName} />

      {/* Currently locked-out accounts */}
      <LockedUsersPanel realmName={realmName} />

      {/* IP addresses blocked by the per-IP lockout */}
      <BlockedIpsPanel realmName={realmName} />

      {/* Recent events feed */}
      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold text-fg">
            {t('events.title')}
          </h2>
          <span
            className="text-xs text-subtle"
            aria-live="polite"
            aria-atomic="true"
          >
            {t('events.autoRefresh')}
          </span>
        </div>
        <QueryState
          query={loginQuery}
          loading={t('events.loginLoading')}
          failed={t('events.loginFailed')}
        />
        <QueryState
          query={adminQuery}
          loading={t('events.adminLoading')}
          failed={t('events.adminFailed')}
          empty={
            !!loginEvents &&
            recentEvents.length === 0 && (
              <EmptyState title={t('events.empty')} />
            )
          }
        />
        {recentEvents.length > 0 && (
          <Card padding="none" className="overflow-hidden">
            <div className="overflow-x-auto">
              <table
                className="min-w-full text-sm"
                aria-label={t('events.tableLabel')}
              >
                <thead>
                  <tr className="border-b border-line bg-sunken">
                    <th
                      scope="col"
                      className="px-4 py-3 text-start font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-subtle"
                    >
                      {t('events.time')}
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-3 text-start font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-subtle"
                    >
                      {t('events.type')}
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-3 text-start font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-subtle"
                    >
                      {t('events.detail')}
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-3 text-start font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-subtle"
                    >
                      {t('events.ip')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {recentEvents.map((ev, i) => (
                    <tr
                      key={`${ev.kind}-${ev.id}`}
                      className={`hover:bg-hover ${i === recentEvents.length - 1 ? '' : 'border-b border-divider'}`}
                    >
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11.5px] text-muted">
                        {format.dateTime(ev.createdAt)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5">
                        <EventTypeBadge type={ev.type} />
                      </td>
                      <td className="max-w-xs truncate px-4 py-2.5 text-fg">
                        <bdi>{ev.detail}</bdi>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11.5px] text-subtle">
                        {ev.ip ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="border-t border-line px-4 py-2 text-xs text-subtle">
              {t('events.showing', { count: recentEvents.length })}
            </div>
          </Card>
        )}
      </div>

      {/* Quick actions */}
      <div>
        <h2 className="mb-3 text-base font-semibold text-fg">
          {t('quickActions.title')}
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <CanWrite realm={realmName}>
            <QuickAction
              label={t('quickActions.createUser')}
              description={t('quickActions.createUserHint', {
                realm: realmName,
              })}
              onClick={() =>
                navigate(`/console/realms/${realmName}/users/create`)
              }
              icon={<Icons.User className="h-5 w-5" />}
            />
            <QuickAction
              label={t('quickActions.createClient')}
              description={t('quickActions.createClientHint', {
                realm: realmName,
              })}
              onClick={() =>
                navigate(`/console/realms/${realmName}/clients/new`)
              }
              icon={<Icons.Clients className="h-5 w-5" />}
            />
          </CanWrite>
          <QuickAction
            label={t('quickActions.viewLogs')}
            description={t('quickActions.viewLogsHint')}
            onClick={() => navigate(`/console/realms/${realmName}/events`)}
            icon={<Icons.Events className="h-5 w-5" />}
          />
        </div>
      </div>
    </div>
  );
}

// ─── Main Dashboard Page ──────────────────────────────────────────────────────

export default function DashboardPage() {
  const navigate = useNavigate();
  const { t } = useT('dashboard');
  const format = useFormat();

  const realmsQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['realms'],
    queryFn: getAllRealms,
  });

  const healthQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['health'],
    queryFn: getHealthStatus,
    refetchInterval: 120_000,
    staleTime: 60_000,
    retry: false,
  });

  const realms = realmsQuery.data;
  const health = healthQuery.data;
  const enabledCount = realms?.filter((r) => r.enabled).length ?? 0;
  const disabledCount = (realms?.length ?? 0) - enabledCount;

  // Show per-realm stats for the first realm (if any)
  const firstRealm = realms?.[0]?.name;

  return (
    <div>
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-[-0.02em] text-fg">
            {t('title')}
          </h1>
          <p className="mt-1 text-sm text-muted">{t('subtitle')}</p>
        </div>

        {/* System health */}
        <div className="flex items-center gap-2 rounded-xl border border-line bg-surface px-4 py-2 shadow-soft">
          <span className="text-sm font-medium text-fg">
            {t('health.system')}
          </span>
          <QueryState
            query={healthQuery}
            loading={t('health.checking')}
            failed={t('health.failed')}
          >
            {health && <HealthBadge status={health.status} />}
          </QueryState>
        </div>
      </div>

      <QueryState
        query={realmsQuery}
        loading={t('loading')}
        failed={t('realms.failed')}
        empty={
          realms?.length === 0 && (
            <EmptyState
              title={t('realms.empty')}
              action={
                <SuperAdminOnly>
                  <button
                    onClick={() => navigate('/console/realms/create')}
                    className="mt-3 text-sm font-medium text-accent hover:underline"
                  >
                    {t('realms.createFirst')}
                  </button>
                </SuperAdminOnly>
              }
            />
          )
        }
      >
        {/* Top stats row — realm summary */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <StatCard
            label={t('realms.total')}
            value={format.number(realms?.length ?? 0)}
            colorClass="bg-accent-soft"
            icon={<Icons.Realms className="h-5 w-5 text-accent" />}
          />
          <StatCard
            label={t('realms.enabled')}
            value={format.number(enabledCount)}
            colorClass="bg-success-soft"
            icon={<Icons.CheckCircle className="h-5 w-5 text-success" />}
          />
          <StatCard
            label={t('realms.disabled')}
            value={format.number(disabledCount)}
            colorClass="bg-sunken"
            icon={<Icons.XCircle className="h-5 w-5 text-muted" />}
          />
        </div>

        {/* Per-realm section — shown when at least one realm exists */}
        {firstRealm && <RealmStatsSection realmName={firstRealm} />}

        {/* Realm quick-access list */}
        <div className="mt-8">
          <h2 className="mb-4 text-lg font-semibold text-fg">
            {t('realms.all')}
          </h2>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {realms?.map((realm) => (
              <button
                key={realm.id}
                onClick={() => navigate(`/console/realms/${realm.name}`)}
                className="rounded-xl border border-line bg-surface p-5 text-start shadow-soft transition-all duration-150 hover:-translate-y-px hover:shadow-lift focus-visible:outline-none focus-visible:shadow-[var(--shadow-focus)]"
              >
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-fg">
                    {realm.displayName || realm.name}
                  </h3>
                  <Badge variant={realm.enabled ? 'success' : 'neutral'}>
                    {realm.enabled
                      ? t('common:status.enabled')
                      : t('common:status.disabled')}
                  </Badge>
                </div>
                <p className="mt-1 font-mono text-sm text-muted">
                  {realm.name}
                </p>
              </button>
            ))}
          </div>
        </div>
      </QueryState>
    </div>
  );
}
