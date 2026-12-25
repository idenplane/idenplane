import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getUpgradeStatus,
  getUpgradeHistory,
  runPreValidation,
  runHealthCheck,
  checkRollbackCapability,
  executeRollback,
  type UpgradeAuditEntry,
  type PreUpgradeValidationResult,
  type UpgradeHealthResult,
  type RollbackCapability,
} from '../../api/upgrade';
import { useActionMutation } from '../../hooks/useActionMutation';
import {
  Alert,
  Button,
  EmptyState,
  Ltr,
  QueryState,
} from '../../components/ui';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useFormat, useT } from '../../i18n';
import StatusBadge from './UpgradeStatusBadge';

// ─── Check Result Row ──────────────────────────────────────────────────────────

function CheckRow({
  name,
  status,
  message,
}: {
  name: string;
  status: string;
  message: string;
}) {
  const isPass = status === 'pass';
  const isWarn = status === 'warn';

  const bgClass = isPass
    ? 'bg-success-soft border-green-100'
    : isWarn
      ? 'bg-warning-soft border-yellow-100'
      : 'bg-danger-soft border-red-100';

  const iconClass = isPass
    ? 'text-green-500'
    : isWarn
      ? 'text-yellow-500'
      : 'text-danger';

  return (
    <div className={`flex items-start gap-3 rounded-lg border p-3 ${bgClass}`}>
      <svg
        className={`mt-0.5 h-4 w-4 flex-shrink-0 ${iconClass}`}
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={2}
      >
        {isPass ? (
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
          />
        ) : isWarn ? (
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
          />
        ) : (
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z"
          />
        )}
      </svg>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-fg">{name}</p>
        <p className="mt-0.5 text-xs text-muted">{message}</p>
      </div>
    </div>
  );
}

// ─── Upgrade History Table ─────────────────────────────────────────────────────

function UpgradeHistoryTable({ entries }: { entries: UpgradeAuditEntry[] }) {
  const { t } = useT('upgrade');
  const format = useFormat();
  const formatDate = (date: Date | string | null) =>
    date ? format.dateTime(date) : '—';

  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
      <table
        className="min-w-full divide-y divide-line text-sm"
        aria-label={t('status.history.tableLabel')}
      >
        <thead className="bg-sunken">
          <tr>
            <th
              scope="col"
              className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
            >
              {t('status.history.started')}
            </th>
            <th
              scope="col"
              className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
            >
              {t('status.history.from')}
            </th>
            <th
              scope="col"
              className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
            >
              {t('status.history.to')}
            </th>
            <th
              scope="col"
              className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
            >
              {t('status.history.status')}
            </th>
            <th
              scope="col"
              className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
            >
              {t('status.history.completed')}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {entries.map((entry) => (
            <tr key={entry.id} className="hover:bg-hover">
              <td className="whitespace-nowrap px-4 py-2.5 text-muted">
                {formatDate(entry.startedAt)}
              </td>
              <td className="whitespace-nowrap px-4 py-2.5 font-mono text-muted">
                <Ltr>{entry.fromVersion}</Ltr>
              </td>
              <td className="whitespace-nowrap px-4 py-2.5 font-mono text-muted">
                <Ltr>{entry.toVersion}</Ltr>
              </td>
              <td className="whitespace-nowrap px-4 py-2.5">
                <StatusBadge status={entry.status} />
              </td>
              <td className="whitespace-nowrap px-4 py-2.5 text-subtle">
                {formatDate(entry.completedAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ─── Validation Section ────────────────────────────────────────────────────────

function ValidationSection() {
  const { t, rich } = useT('upgrade');
  const [hasRunChecks, setHasRunChecks] = useState(false);
  const [hasRunHealth, setHasRunHealth] = useState(false);

  const preQuery = useQuery<PreUpgradeValidationResult>({
    meta: { feedback: 'local' },
    queryKey: ['preValidation'],
    queryFn: runPreValidation,
    enabled: false,
  });

  const healthQuery = useQuery<UpgradeHealthResult>({
    meta: { feedback: 'local' },
    queryKey: ['upgradeHealth'],
    queryFn: runHealthCheck,
    enabled: false,
  });

  const preValidation = preQuery.data;
  const healthCheck = healthQuery.data;
  const handleRunChecks = async () => {
    setHasRunChecks(true);
    await preQuery.refetch();
    setHasRunHealth(true);
    await healthQuery.refetch();
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-base font-semibold text-fg">
            {t('status.validation.title')}
          </h3>
          <p className="text-sm text-subtle">
            {t('status.validation.subtitle')}
          </p>
        </div>
        <Button
          onClick={handleRunChecks}
          loading={preQuery.isFetching || healthQuery.isFetching}
        >
          {t('status.validation.run')}
        </Button>
      </div>

      {hasRunChecks && (
        <QueryState
          query={preQuery}
          loading={t('status.validation.running')}
          failed={t('start.preflight.failed')}
        >
          {preValidation && (
            <div className="space-y-3">
              <div className="rounded-lg border border-line bg-sunken p-4">
                <div className="flex gap-6">
                  <div>
                    <p className="text-xs font-medium text-subtle">
                      {t('status.validation.passed')}
                    </p>
                    <p className="text-lg font-bold text-success">
                      {preValidation.summary.passed}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-subtle">
                      {t('status.validation.warnings')}
                    </p>
                    <p className="text-lg font-bold text-warning">
                      {preValidation.summary.warnings}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-subtle">
                      {t('status.validation.failures')}
                    </p>
                    <p className="text-lg font-bold text-danger">
                      {preValidation.summary.failures}
                    </p>
                  </div>
                </div>
              </div>
              {preValidation.checks.map((check) => (
                <CheckRow
                  key={check.name}
                  name={check.name}
                  status={check.status}
                  message={check.message}
                />
              ))}
            </div>
          )}
        </QueryState>
      )}
      {hasRunHealth && (
        <QueryState
          query={healthQuery}
          loading={t('status.validation.running')}
          failed={t('common:errors.loadFailed')}
        >
          {healthCheck && (
            <div className="space-y-3">
              <div role="status" className="flex items-center gap-2">
                <h4 className="text-sm font-medium text-fg">
                  {t('status.validation.healthTitle')}
                </h4>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${
                    healthCheck.healthy
                      ? 'bg-success-soft text-success-fg'
                      : 'bg-danger-soft text-danger-fg'
                  }`}
                >
                  {healthCheck.healthy
                    ? t('status.validation.healthy')
                    : t('status.validation.unhealthy')}
                </span>
              </div>
              {healthCheck.version && (
                <p className="text-sm text-subtle">
                  {rich('status.validation.currentVersion', {
                    version: (
                      <span className="font-mono">{healthCheck.version}</span>
                    ),
                  })}
                </p>
              )}
              {healthCheck.checks.map((check) => (
                <CheckRow
                  key={check.name}
                  name={check.name}
                  status={check.status}
                  message={check.message}
                />
              ))}
            </div>
          )}
        </QueryState>
      )}
    </div>
  );
}

// ─── Rollback Section ─────────────────────────────────────────────────────────

function RollbackSection() {
  const queryClient = useQueryClient();
  const { t, rich } = useT('upgrade');
  const format = useFormat();

  const query = useQuery<RollbackCapability>({
    meta: { feedback: 'local' },
    queryKey: ['rollbackCapability'],
    queryFn: checkRollbackCapability,
  });

  const rollbackCap = query.data;
  const [target, setTarget] =
    useState<RollbackCapability['lastSuccessfulUpgrade']>();
  const rollbackMutation = useActionMutation({
    feedback: 'local',
    retry: false,
    mutationFn: (id: string) => executeRollback(id),
    onSuccess: () => {
      for (const key of [
        'upgradeStatus',
        'upgradeHistory',
        'migration-history',
        'rollbackCapability',
        'system-version',
      ]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  const canRollback =
    query.isSuccess &&
    rollbackCap?.canRollback &&
    rollbackCap.lastSuccessfulUpgrade;

  return (
    <>
      {rollbackMutation.data &&
        (rollbackMutation.data.success ? (
          <Alert variant="success" role="status">
            {t('status.rollback.done')}
          </Alert>
        ) : (
          <Alert title={t('status.rollback.failed')}>
            {rollbackMutation.data.error}
          </Alert>
        ))}
      <QueryState
        query={query}
        loading={t('status.loading')}
        failed={t('common:errors.loadFailed')}
        notFound={t('common:errors.notFound')}
      >
        <div className="rounded-lg border border-line bg-surface p-5">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="text-base font-semibold text-fg">
                {t('status.rollback.title')}
              </h3>
              <p className="mt-1 text-sm text-subtle">
                {canRollback && rollbackCap?.lastSuccessfulUpgrade
                  ? rich('status.rollback.restoreTo', {
                      version: (
                        <Ltr>
                          {rollbackCap.lastSuccessfulUpgrade.fromVersion}
                        </Ltr>
                      ),
                    })
                  : (rollbackCap?.reason ?? t('status.rollback.unavailable'))}
              </p>
              {canRollback && rollbackCap?.lastSuccessfulUpgrade && (
                <p className="mt-2 text-xs text-subtle">
                  {rich('status.rollback.lastSuccessful', {
                    versions: (
                      <Ltr>
                        {rollbackCap.lastSuccessfulUpgrade.fromVersion} →{' '}
                        {rollbackCap.lastSuccessfulUpgrade.toVersion}
                      </Ltr>
                    ),
                    date: format.dateTime(
                      rollbackCap.lastSuccessfulUpgrade.completedAt,
                    ),
                  })}
                </p>
              )}
            </div>
            {canRollback ? (
              <Button
                variant="danger"
                onClick={() => setTarget(rollbackCap.lastSuccessfulUpgrade)}
              >
                {t('status.rollback.initiate')}
              </Button>
            ) : (
              <span className="inline-flex items-center rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-subtle">
                {t('status.rollback.notAvailable')}
              </span>
            )}
          </div>
        </div>
        {target && (
          <ConfirmDialog
            isOpen
            title={t('status.rollback.confirm')}
            confirmText={t('status.rollback.confirm')}
            message={t('status.rollback.warning', {
              version: target.fromVersion,
            })}
            confirmDisabled={
              !canRollback ||
              target.id !== rollbackCap.lastSuccessfulUpgrade?.id
            }
            onConfirm={() => rollbackMutation.mutateAsync(target.id)}
            onClose={() => setTarget(undefined)}
          />
        )}
      </QueryState>
    </>
  );
}

// ─── Main Upgrade Status Page ─────────────────────────────────────────────────

export default function UpgradeStatusPage() {
  const navigate = useNavigate();
  const { t } = useT('upgrade');
  const format = useFormat();

  const statusQuery = useQuery<UpgradeAuditEntry | null>({
    meta: { feedback: 'local' },
    queryKey: ['upgradeStatus'],
    queryFn: getUpgradeStatus,
    refetchInterval: 30_000,
  });

  const historyQuery = useQuery<UpgradeAuditEntry[]>({
    meta: { feedback: 'local' },
    queryKey: ['upgradeHistory'],
    queryFn: () => getUpgradeHistory(20),
  });

  const formatDate = (date: Date | string | null) =>
    date ? format.dateTime(date) : '—';

  const currentStatus = statusQuery.data;
  const history = historyQuery.data ?? [];

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('status.title')}</h1>
          <p className="mt-1 text-sm text-subtle">{t('status.subtitle')}</p>
        </div>
        <button
          onClick={() => navigate('/console/upgrade/new')}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-2"
        >
          {t('status.startNew')}
        </button>
      </div>

      {/* Current Status Card */}
      <section
        aria-labelledby="upgrade-current-status"
        className="rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <h2
          id="upgrade-current-status"
          className="text-base font-semibold text-fg"
        >
          {t('status.current.title')}
        </h2>
        <QueryState
          query={statusQuery}
          loading={t('status.loading')}
          failed={t('common:errors.loadFailed')}
          notFound={t('common:errors.notFound')}
          empty={
            !currentStatus && (
              <p className="mt-3 text-sm text-subtle">
                {t('status.current.empty')}
              </p>
            )
          }
        >
          {currentStatus && (
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('status.current.status')}
                </p>
                <div className="mt-1">
                  <StatusBadge status={currentStatus.status} />
                </div>
              </div>
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('status.current.fromVersion')}
                </p>
                <p className="mt-1 font-mono text-sm text-fg">
                  <Ltr>{currentStatus.fromVersion}</Ltr>
                </p>
              </div>
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('status.current.toVersion')}
                </p>
                <p className="mt-1 font-mono text-sm text-fg">
                  <Ltr>{currentStatus.toVersion}</Ltr>
                </p>
              </div>
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('status.current.started')}
                </p>
                <p className="mt-1 text-sm text-muted">
                  {formatDate(currentStatus.startedAt)}
                </p>
              </div>
              {currentStatus.errorMessage && (
                <div className="sm:col-span-2 lg:col-span-4">
                  <p className="text-xs font-medium uppercase tracking-wider text-danger">
                    {t('status.current.error')}
                  </p>
                  <p className="mt-1 text-sm text-danger">
                    {currentStatus.errorMessage}
                  </p>
                </div>
              )}
              {currentStatus.backupId && (
                <div className="sm:col-span-2">
                  <p className="text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('status.current.backupId')}
                  </p>
                  <p className="mt-1 font-mono text-xs text-muted">
                    <Ltr>{currentStatus.backupId}</Ltr>
                  </p>
                </div>
              )}
            </div>
          )}
        </QueryState>
      </section>

      {/* Validation Section */}
      <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
        <ValidationSection />
      </div>

      {/* Rollback Section */}
      <RollbackSection />

      {/* Upgrade History */}
      <div>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-fg">
            {t('status.history.title')}
          </h2>
          {/* The table below is a recent-activity preview; the history page is
              the paginated deep dive. Nothing linked forward to it before. */}
          <Link
            to="/console/upgrade/history"
            className="text-sm text-accent hover:underline"
          >
            {t('status.history.viewFull')}
          </Link>
        </div>
        <QueryState
          query={historyQuery}
          loading={t('history.loading')}
          failed={t('history.loadFailed')}
          empty={
            !history.length && <EmptyState title={t('status.history.empty')} />
          }
        >
          <UpgradeHistoryTable entries={history} />
        </QueryState>
      </div>
    </div>
  );
}
