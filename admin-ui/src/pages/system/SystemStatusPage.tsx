import { useQuery } from '@tanstack/react-query';
import { getHealthStatus, type HealthStatus } from '../../api/stats';
import { SuperAdminOnly } from '../../components/PermissionGate';
import { useNotify } from '../../hooks/useNotify';
import InstanceUsagePanel from './InstanceUsagePanel';
import {
  Card,
  Badge,
  Button,
  EmptyState,
  Icons,
  QueryState,
} from '../../components/ui';
import { useFormat, useT, type TranslationKey } from '../../i18n';

/** The server's health indicators (src/health), by the key /health reports them under. */
const COMPONENT_NAME_KEYS: Record<string, TranslationKey<'system'>> = {
  database: 'component.name.database',
  redis: 'component.name.redis',
  memory_heap: 'component.name.memoryHeap',
};

// ─── Component status row ─────────────────────────────────────────────────────

interface ComponentRowProps {
  name: string;
  status: string;
  message?: string;
}

function ComponentRow({ name, status, message }: ComponentRowProps) {
  const { t } = useT('system');
  const isUp = status === 'up' || status === 'ok';
  return (
    <div className="flex items-center justify-between px-6 py-4">
      <div className="min-w-0">
        <span className="text-sm font-medium capitalize text-fg">
          {Object.hasOwn(COMPONENT_NAME_KEYS, name)
            ? t(COMPONENT_NAME_KEYS[name])
            : name.replace(/_/g, ' ')}
        </span>
        {message && (
          <p className="mt-0.5 truncate text-xs text-muted">{message}</p>
        )}
      </div>
      <Badge variant={isUp ? 'success' : 'danger'} dot>
        {status === 'up'
          ? t('component.up')
          : status === 'down'
            ? t('component.down')
            : status}
      </Badge>
    </div>
  );
}

// ─── Overall status banner ────────────────────────────────────────────────────

function OverallStatusBanner({ health }: { health: HealthStatus }) {
  const { t } = useT('system');
  const isHealthy = health.status === 'ok';
  return (
    <Card
      padding="sm"
      className={
        isHealthy
          ? 'border-success-soft bg-success-soft'
          : 'border-danger-soft bg-danger-soft'
      }
    >
      <div className="flex items-center gap-3">
        <div
          className={`h-3 w-3 rounded-full ${isHealthy ? 'bg-success' : 'bg-danger'}`}
        />
        <Icons.Server
          className={`h-5 w-5 ${isHealthy ? 'text-success-fg' : 'text-danger-fg'}`}
        />
        <h2
          className={`text-base font-semibold ${isHealthy ? 'text-success-fg' : 'text-danger-fg'}`}
        >
          {isHealthy ? t('overall.healthy') : t('overall.degraded')}
        </h2>
      </div>
    </Card>
  );
}

// ─── Component details panel ──────────────────────────────────────────────────

function ComponentDetails({ health }: { health: HealthStatus }) {
  const { t } = useT('system');
  // Terminus merges healthy indicators into `info` and unhealthy ones into `error`.
  // We want to show all of them together.
  const components: Record<string, { status: string; message?: string }> = {
    ...(health.info ?? {}),
    ...(health.error ?? {}),
  };

  const entries = Object.entries(components);
  if (entries.length === 0) return <EmptyState title={t('components.empty')} />;

  return (
    <Card padding="none" className="overflow-hidden">
      <div className="border-b border-line px-6 py-4">
        <h3 className="text-sm font-semibold text-fg">
          {t('components.title')}
        </h3>
      </div>
      <div className="divide-y divide-line">
        {entries.map(([name, detail]) => (
          <ComponentRow
            key={name}
            name={name}
            status={detail.status}
            message={detail.message}
          />
        ))}
      </div>
    </Card>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function SystemStatusPage() {
  const { t } = useT('system');
  const format = useFormat();
  const notify = useNotify();
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['system-health'],
    queryFn: getHealthStatus,
    refetchInterval: 30_000,
    retry: false,
  });
  const { data: health, dataUpdatedAt } = query;
  async function refresh() {
    const result = await query.refetch({ cancelRefetch: false });
    if (result.isSuccess) notify('success', ['system', 'refreshed']);
  }

  return (
    <div>
      {/* Page header */}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-[-0.02em] text-fg">
            {t('title')}
          </h1>
          <p className="mt-1 text-sm text-muted">{t('subtitle')}</p>
        </div>
        <Button
          variant="secondary"
          loading={query.isFetching}
          icon={Icons.Refresh}
          onClick={refresh}
        >
          {t('common:actions.refresh')}
        </Button>
      </div>
      <QueryState
        query={query}
        loading={t('checking')}
        failed={t('unreachable')}
      >
        {health && (
          <div className="space-y-6">
            <OverallStatusBanner health={health} />
            <ComponentDetails health={health} />

            {dataUpdatedAt > 0 && (
              <p className="text-end text-xs text-subtle" aria-live="polite">
                {t('lastChecked', { time: format.time(dataUpdatedAt) })}
                &nbsp;&middot;&nbsp;{t('autoRefresh')}
              </p>
            )}
          </div>
        )}
      </QueryState>
      <SuperAdminOnly>
        <InstanceUsagePanel />
      </SuperAdminOnly>
    </div>
  );
}
