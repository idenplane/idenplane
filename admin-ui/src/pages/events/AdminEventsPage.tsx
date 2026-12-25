import PaginationControls from '../../components/PaginationControls';
import { useState, Fragment } from 'react';
import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  getAdminEvents,
  verifyAdminEvents,
  type AdminEventChainVerification,
} from '../../api/events';
import {
  Alert,
  Button,
  EmptyState,
  Ltr,
  QueryState,
} from '../../components/ui';
import { useFormat, useT } from '../../i18n';
import { useActionMutation } from '../../hooks/useActionMutation';
import EventFilters from './EventFilters';
import type { EventFilters as Filters } from '../../api/events';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';

function operationBadgeClasses(operation: string): string {
  switch (operation) {
    case 'CREATE':
      return 'bg-success-soft text-success-fg';
    case 'UPDATE':
      return 'bg-warning-soft text-warning-fg';
    case 'DELETE':
      return 'bg-danger-soft text-danger-fg';
    default:
      return 'bg-sunken text-muted';
  }
}

/** What a walk of the realm's admin event hash chain found. */
function ChainResult({ result }: { result: AdminEventChainVerification }) {
  const { t } = useT('events');
  const format = useFormat();
  const pending =
    result.pending > 0
      ? ` ${t('admin.chain.pending', { count: result.pending })}`
      : '';
  if (result.ok) {
    return (
      <Alert variant="success" role="status">
        {t('admin.chain.intact', {
          count: result.checked,
          seq: result.head.seq,
        })}
        {pending}{' '}
        <span className="font-mono text-xs">
          {t('admin.chain.headHash', { hash: result.head.hash.slice(0, 16) })}
        </span>
      </Alert>
    );
  }
  const b = result.firstBreak!;
  return (
    <Alert variant="danger" role="alert">
      {b.seq !== null
        ? t('admin.chain.brokenAt', { seq: b.seq })
        : t('admin.chain.brokenAtEnd')}
      {b.createdAt
        ? ` ${t('admin.chain.recorded', { time: format.dateTime(b.createdAt) })}`
        : ''}
      : {b.message}
      {b.id && <span className="ms-1 font-mono text-xs">{b.id}</span>}{' '}
      {t('admin.chain.beforeVerified', { count: result.checked })}
    </Alert>
  );
}

export default function AdminEventsPage() {
  const { name } = useParams<{ name: string }>();
  const { t } = useT('events');
  const format = useFormat();

  const PAGE_SIZE = 100;
  const [page, setPage] = useState(0);
  const [filters, setFilters] = useState<Filters>({});
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const invalidRange = !!(
    filters.dateFrom &&
    filters.dateTo &&
    filters.dateFrom > filters.dateTo
  );
  const query = useQuery({
    queryKey: ['admin-events', name, filters, page],
    queryFn: () =>
      getAdminEvents(name!, {
        ...filters,
        first: page * PAGE_SIZE,
        max: PAGE_SIZE + 1,
      }),
    enabled: !!name && !invalidRange,
    refetchInterval: 30000,
    meta: { feedback: 'local' },
  });
  const eventPage = query.data;
  const events = eventPage?.slice(0, PAGE_SIZE);
  const hasFilters = Object.values(filters).some(Boolean);
  const verify = useActionMutation({
    feedback: 'local',
    mutationFn: () => verifyAdminEvents(name!),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-fg">{t('admin.title')}</h1>
        <div className="flex items-center gap-4">
          <span className="text-sm text-subtle">
            {events && t('pageCount', { count: events.length })}
            <span className="ms-2 text-subtle">{t('admin.autoRefresh')}</span>
          </span>
          <Button
            variant="secondary"
            loading={verify.isPending}
            loadingLabel={t('admin.verifying')}
            onClick={() => verify.mutate()}
            disabled={!name}
          >
            {t('admin.verify')}
          </Button>
        </div>
      </div>

      {verify.data && <ChainResult result={verify.data} />}
      {verify.isError && !isAuthInterruption(verify.error) && (
        <Alert variant="danger">
          {t('admin.verifyFailed', {
            message: normalizeApiError(verify.error, {}).message,
          })}
        </Alert>
      )}

      <EventFilters
        realm={name!}
        kind="admin"
        filters={filters}
        invalidRange={invalidRange}
        onChange={(next) => {
          setPage(0);
          setFilters(next);
        }}
      />
      {!invalidRange && (
        <QueryState
          query={query}
          loading={t('admin.loading')}
          failed={t('admin.loadFailed')}
          empty={
            events?.length === 0 && (
              <EmptyState
                title={t('admin.empty')}
                hint={hasFilters ? t('filter.tryClearing') : undefined}
              />
            )
          }
        >
          {events && (
            <div className="overflow-x-auto rounded-lg border border-line bg-surface shadow-sm">
              <table className="min-w-full divide-y divide-line">
                <thead className="bg-sunken">
                  <tr>
                    <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                      {t('admin.table.time')}
                    </th>
                    <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                      {t('admin.table.operation')}
                    </th>
                    <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                      {t('admin.table.resourceType')}
                    </th>
                    <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                      {t('admin.table.resourcePath')}
                    </th>
                    <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                      {t('admin.table.adminUserId')}
                    </th>
                    <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                      {t('admin.table.ipAddress')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {events.map((event) => (
                    <Fragment key={event.id}>
                      <tr
                        onClick={() =>
                          setExpandedRow(
                            expandedRow === event.id ? null : event.id,
                          )
                        }
                        className="cursor-pointer hover:bg-hover"
                      >
                        <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                          {format.dateTime(event.createdAt)}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-sm">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${operationBadgeClasses(event.operationType)}`}
                          >
                            {event.operationType}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                          {event.resourceType}
                        </td>
                        <td
                          className="px-6 py-4 text-sm text-subtle"
                          title={event.resourcePath}
                        >
                          <Ltr className="block max-w-xs truncate">
                            {event.resourcePath}
                          </Ltr>
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-sm font-mono text-subtle">
                          {event.adminUserId}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                          {event.ipAddress ? <Ltr>{event.ipAddress}</Ltr> : '-'}
                        </td>
                      </tr>
                      {expandedRow === event.id && (
                        <tr key={`${event.id}-detail`}>
                          <td colSpan={6} className="px-6 py-4">
                            <div className="rounded-md border border-line">
                              <div className="px-4 py-2 text-xs font-medium text-subtle bg-sunken rounded-t-md">
                                {t('admin.representation')}
                              </div>
                              <pre className="overflow-x-auto bg-sunken p-4 text-xs text-fg rounded-b-md">
                                {event.representation
                                  ? JSON.stringify(
                                      event.representation,
                                      null,
                                      2,
                                    )
                                  : t('admin.noRepresentation')}
                              </pre>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </QueryState>
      )}
      {(page > 0 || (eventPage?.length ?? 0) > PAGE_SIZE) && (
        <PaginationControls
          page={page}
          hasPrev={page > 0}
          hasNext={(eventPage?.length ?? 0) > PAGE_SIZE}
          onPageChange={setPage}
        />
      )}
    </div>
  );
}
