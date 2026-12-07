import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { getUpgradeAudit, type UpgradeAuditEntry } from '../../api/upgrade';
import { Ltr } from '../../components/ui';
import { useFormat, useT } from '../../i18n';
import { useUpgradeStatusLabel } from './statusLabels';
import { getErrorMessage } from '../../utils/getErrorMessage';

// ─── Status Badge ─────────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const statusLabel = useUpgradeStatusLabel();
  const isSuccess = status === 'SUCCESS' || status === 'COMPLETED';
  const isPending = status === 'IN_PROGRESS' || status === 'PENDING';
  const isFailed = status === 'FAILED' || status === 'ERROR' || status === 'ROLLBACK';

  const colorClass = isSuccess
    ? 'bg-success-soft text-success-fg'
    : isPending
    ? 'bg-info-soft text-info-fg'
    : isFailed
    ? 'bg-danger-soft text-danger-fg'
    : 'bg-sunken text-muted';

  const dotClass = isSuccess
    ? 'bg-success'
    : isPending
    ? 'bg-info'
    : isFailed
    ? 'bg-danger'
    : 'bg-gray-500';

  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${colorClass}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />
      {statusLabel(status)}
    </span>
  );
}

// ─── Pagination Controls ──────────────────────────────────────────────────────

function PaginationControls({
  page,
  totalPages,
  onPageChange,
  hasNext,
  hasPrev,
}: {
  page: number;
  totalPages: number;
  onPageChange: (newPage: number) => void;
  hasNext: boolean;
  hasPrev: boolean;
}) {
  const { t } = useT('upgrade');
  return (
    <div className="flex items-center justify-between">
      <button
        onClick={() => onPageChange(page - 1)}
        disabled={!hasPrev}
        className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover disabled:opacity-50 disabled:hover:bg-surface"
      >
        {t('common:actions.previous')}
      </button>
      <span className="text-sm text-subtle">
        {t('history.page', { page: page + 1, pages: totalPages })}
      </span>
      <button
        onClick={() => onPageChange(page + 1)}
        disabled={!hasNext}
        className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover disabled:opacity-50 disabled:hover:bg-surface"
      >
        {t('common:actions.next')}
      </button>
    </div>
  );
}

// ─── Migration History Table ───────────────────────────────────────────────────

function MigrationHistoryTable({
  entries,
  onViewDetails,
}: {
  entries: UpgradeAuditEntry[];
  onViewDetails: (entry: UpgradeAuditEntry) => void;
}) {
  const { t } = useT('upgrade');
  const format = useFormat();
  const formatDate = (date: Date | string | null) => (date ? format.dateTime(date) : '—');

  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
      <table className="min-w-full divide-y divide-line text-sm" aria-label={t('history.tableLabel')}>
        <thead className="bg-sunken">
          <tr>
            <th scope="col" className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
              {t('history.started')}
            </th>
            <th scope="col" className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
              {t('history.fromVersion')}
            </th>
            <th scope="col" className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
              {t('history.toVersion')}
            </th>
            <th scope="col" className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
              {t('history.status')}
            </th>
            <th scope="col" className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
              {t('history.completed')}
            </th>
            <th scope="col" className="px-4 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
              {t('history.actions')}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {entries.map((entry) => (
            <tr key={entry.id} className="hover:bg-hover">
              <td className="whitespace-nowrap px-4 py-2.5 text-muted">
                {formatDate(entry.startedAt)}
              </td>
              <td className="whitespace-nowrap px-4 py-2.5 font-mono text-sm text-muted">
                <Ltr>{entry.fromVersion}</Ltr>
              </td>
              <td className="whitespace-nowrap px-4 py-2.5 font-mono text-sm text-muted">
                <Ltr>{entry.toVersion}</Ltr>
              </td>
              <td className="whitespace-nowrap px-4 py-2.5">
                <StatusBadge status={entry.status} />
              </td>
              <td className="whitespace-nowrap px-4 py-2.5 text-subtle">
                {formatDate(entry.completedAt)}
              </td>
              <td className="whitespace-nowrap px-4 py-2.5 text-end">
                <button
                  onClick={() => onViewDetails(entry)}
                  className="text-sm text-accent hover:text-indigo-800 hover:underline"
                >
                  {t('history.viewDetails')}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ─── Detail Modal ─────────────────────────────────────────────────────────────

function DetailModal({
  entry,
  onClose,
}: {
  entry: UpgradeAuditEntry;
  onClose: () => void;
}) {
  const { t } = useT('upgrade');
  const format = useFormat();
  const formatDate = (date: Date | string | null) => (date ? format.dateTime(date) : '—');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-2xl rounded-lg bg-surface shadow-xl">
        <div className="flex items-center justify-between border-b border-line px-6 py-4">
          <h2 className="text-lg font-semibold text-fg">{t('history.details.title')}</h2>
          <button
            onClick={onClose}
            data-testid="modal-close-icon-button"
            className="text-subtle hover:text-muted"
            aria-label={t('common:actions.close')}
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="space-y-4 px-6 py-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-subtle">{t('history.details.id')}</p>
              <p className="mt-1 font-mono text-sm text-fg">
                <Ltr>{entry.id}</Ltr>
              </p>
            </div>
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-subtle">{t('history.status')}</p>
              <div className="mt-1">
                <StatusBadge status={entry.status} />
              </div>
            </div>
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-subtle">{t('history.fromVersion')}</p>
              <p className="mt-1 font-mono text-sm text-fg">
                <Ltr>{entry.fromVersion}</Ltr>
              </p>
            </div>
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-subtle">{t('history.toVersion')}</p>
              <p className="mt-1 font-mono text-sm text-fg">
                <Ltr>{entry.toVersion}</Ltr>
              </p>
            </div>
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-subtle">{t('history.started')}</p>
              <p className="mt-1 text-sm text-muted">{formatDate(entry.startedAt)}</p>
            </div>
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-subtle">{t('history.completed')}</p>
              <p className="mt-1 text-sm text-muted">{formatDate(entry.completedAt)}</p>
            </div>
          </div>
          {entry.backupId && (
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-subtle">{t('history.details.backupId')}</p>
              <p className="mt-1 font-mono text-sm text-muted">
                <Ltr>{entry.backupId}</Ltr>
              </p>
            </div>
          )}
          {entry.errorMessage && (
            <div className="rounded-md border border-danger-soft bg-danger-soft p-3">
              <p className="text-xs font-medium uppercase tracking-wider text-danger">{t('history.details.error')}</p>
              <p className="mt-1 text-sm text-danger-fg">{entry.errorMessage}</p>
            </div>
          )}
          {/* The per-stage check results. The server has always returned these
              and the UI has always dropped them, even though on a failed
              upgrade they are the most useful thing on the record. */}
          {entry.checksPassed && (
            <details>
              <summary className="cursor-pointer text-xs font-medium uppercase tracking-wider text-subtle">
                {t('history.details.checkResults')}
              </summary>
              <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-sunken p-3 text-xs text-muted">
                {JSON.stringify(entry.checksPassed, null, 2)}
              </pre>
            </details>
          )}
        </div>
        <div className="flex justify-end border-t border-line px-6 py-4">
          <button
            onClick={onClose}
            data-testid="modal-close-button"
            className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('common:actions.close')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Empty State ──────────────────────────────────────────────────────────────

function EmptyState() {
  const { t } = useT('upgrade');
  return (
    <div className="rounded-lg border border-line bg-surface p-12 text-center">
      <svg className="mx-auto h-12 w-12 text-subtle" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
      <h3 className="mt-4 text-sm font-medium text-fg">{t('history.empty.title')}</h3>
      <p className="mt-2 text-sm text-subtle">{t('history.empty.hint')}</p>
    </div>
  );
}

// ─── Main Migration History Page ──────────────────────────────────────────────

const PAGE_SIZE = 10;

export default function MigrationHistoryPage() {
  const navigate = useNavigate();
  const { t } = useT('upgrade');
  const [page, setPage] = useState(0);
  const [selectedEntry, setSelectedEntry] = useState<UpgradeAuditEntry | null>(null);

  const { data: response, isLoading, isError, error } = useQuery<{ data: UpgradeAuditEntry[]; total: number }>({
    queryKey: ['migration-history', page],
    queryFn: async () => {
      // /upgrade/audit rather than /upgrade/history: audit honours ?limit
      // (clamped 1..100 server-side) and returns {entries, total}. history
      // ignored ?limit entirely until #1197, which meant this page's
      // pagination worked against the MSW mock and never in production —
      // the mock honoured the parameter while the server capped at 10.
      const { entries, total } = await getUpgradeAudit(100);
      return { data: entries, total };
    },
    refetchInterval: 60_000,
  });

  const entries = response?.data ?? [];
  const total = response?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const paginatedEntries = entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const hasNext = (page + 1) * PAGE_SIZE < total;
  const hasPrev = page > 0;

  const handlePageChange = (newPage: number) => {
    setPage(newPage);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleViewDetails = (entry: UpgradeAuditEntry) => {
    setSelectedEntry(entry);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('history.title')}</h1>
          <p className="mt-1 text-sm text-subtle">{t('history.subtitle')}</p>
        </div>
        <button
          onClick={() => navigate('/console/upgrade')}
          className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
        >
          {t('start.result.backToUpgrade')}
        </button>
      </div>

      {/* Stats Summary */}
      {!isLoading && !isError && total > 0 && (
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-lg border border-line bg-surface p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wider text-subtle">{t('history.stats.total')}</p>
            <p className="mt-1 text-2xl font-bold text-fg">{total}</p>
          </div>
          <div className="rounded-lg border border-line bg-surface p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wider text-subtle">{t('history.stats.successful')}</p>
            <p className="mt-1 text-2xl font-bold text-success">
              {entries.filter(e => e.status === 'SUCCESS' || e.status === 'COMPLETED').length}
            </p>
          </div>
          <div className="rounded-lg border border-line bg-surface p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wider text-subtle">{t('history.stats.failed')}</p>
            <p className="mt-1 text-2xl font-bold text-danger">
              {entries.filter(e => e.status === 'FAILED' || e.status === 'ERROR').length}
            </p>
          </div>
        </div>
      )}

      {/* Content */}
      {isLoading ? (
        <div className="flex items-center justify-center rounded-lg border border-line bg-surface py-12">
          <div className="text-subtle">{t('history.loading')}</div>
        </div>
      ) : isError ? (
        <div className="rounded-md border border-danger-soft bg-danger-soft p-8 text-center text-danger">
          {t('history.loadFailed')}{' '}
          {getErrorMessage(error, t('history.unexpectedError'))}
        </div>
      ) : total === 0 ? (
        <EmptyState />
      ) : (
        <>
          <MigrationHistoryTable entries={paginatedEntries} onViewDetails={handleViewDetails} />
          {totalPages > 1 && (
            <PaginationControls
              page={page}
              totalPages={totalPages}
              onPageChange={handlePageChange}
              hasNext={hasNext}
              hasPrev={hasPrev}
            />
          )}
        </>
      )}

      {/* Detail Modal */}
      {selectedEntry && (
        <DetailModal entry={selectedEntry} onClose={() => setSelectedEntry(null)} />
      )}
    </div>
  );
}
