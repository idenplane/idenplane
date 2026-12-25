import PaginationControls from '../../components/PaginationControls';
import { useState } from 'react';
import { useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getLoginEvents, clearLoginEvents } from '../../api/events';
import ConfirmDialog from '../../components/ConfirmDialog';
import { usePermissions } from '../../hooks/usePermissions';
import { Button, EmptyState, Ltr, QueryState } from '../../components/ui';
import { useFormat, useT } from '../../i18n';
import { useActionMutation } from '../../hooks/useActionMutation';
import EventFilters from './EventFilters';
import type { EventFilters as Filters } from '../../api/events';
import { useNotify } from '../../hooks/useNotify';

const SUCCESS_TYPES: string[] = [
  'LOGIN',
  'TOKEN_REFRESH',
  'CODE_TO_TOKEN',
  'CLIENT_LOGIN',
  'LOGOUT',
  'MFA_VERIFY',
  'DEVICE_CODE_TO_TOKEN',
  'CLIENT_REGISTER',
  'CLIENT_UPDATE',
  'TOKEN_EXCHANGE',
];

const ERROR_TYPES: string[] = [
  'LOGIN_ERROR',
  'LOGOUT_ERROR',
  'TOKEN_REFRESH_ERROR',
  'MFA_VERIFY_ERROR',
  'AUTHZ_DENIED',
  'CLIENT_REGISTER_ERROR',
  'TOKEN_EXCHANGE_ERROR',
];

function getTypeBadgeClasses(type: string): string {
  if (SUCCESS_TYPES.includes(type)) {
    return 'inline-flex items-center rounded-full bg-success-soft px-2.5 py-0.5 text-xs font-medium text-success-fg';
  }
  if (ERROR_TYPES.includes(type)) {
    return 'inline-flex items-center rounded-full bg-danger-soft px-2.5 py-0.5 text-xs font-medium text-danger-fg';
  }
  return 'inline-flex items-center rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-fg';
}

export default function LoginEventsPage() {
  const { canManageServer } = usePermissions();
  const { t, rich } = useT('events');
  const format = useFormat();
  const { name } = useParams<{ name: string }>();
  const queryClient = useQueryClient();

  const PAGE_SIZE = 100;
  const [page, setPage] = useState(0);
  const [filters, setFilters] = useState<Filters>({});
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const notify = useNotify();
  const invalidRange = !!(
    filters.dateFrom &&
    filters.dateTo &&
    filters.dateFrom > filters.dateTo
  );
  const query = useQuery({
    queryKey: ['loginEvents', name, filters, page],
    queryFn: () =>
      getLoginEvents(name!, {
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
  const clearMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => clearLoginEvents(name!),
    onSuccess: () => {
      setPage(0);
      notify('success', ['events', 'login.cleared']);
      queryClient.invalidateQueries({ queryKey: ['loginEvents', name] });
      queryClient.invalidateQueries({
        queryKey: ['dashboardLoginEvents', name],
      });
    },
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-fg">{t('login.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('login.subtitle', {
              realm: (
                <span className="font-medium">
                  <Ltr>{name}</Ltr>
                </span>
              ),
            })}
          </p>
          {events && (
            <p className="mt-1 text-sm text-subtle">
              {t('pageCount', { count: events.length })}
            </p>
          )}
        </div>
        {canManageServer && (
          <Button
            variant="danger"
            onClick={() => setShowClearConfirm(true)}
            loading={clearMutation.isPending}
            loadingLabel={t('login.clearing')}
          >
            {t('login.clear')}
          </Button>
        )}
      </div>

      <EventFilters
        realm={name!}
        kind="login"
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
          loading={t('login.loading')}
          failed={t('login.loadFailed')}
          empty={
            events?.length === 0 && (
              <EmptyState
                title={t('login.empty')}
                hint={
                  hasFilters ? t('login.emptyFiltered') : t('login.emptyHint')
                }
              />
            )
          }
        >
          {events && (
            <div className="overflow-x-auto rounded-md border bg-surface shadow-sm">
              <table className="min-w-full divide-y divide-line">
                <thead className="bg-sunken">
                  <tr>
                    <th
                      scope="col"
                      className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                    >
                      {t('login.table.time')}
                    </th>
                    <th
                      scope="col"
                      className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                    >
                      {t('login.table.type')}
                    </th>
                    <th
                      scope="col"
                      className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                    >
                      {t('login.table.userId')}
                    </th>
                    <th
                      scope="col"
                      className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                    >
                      {t('login.table.clientId')}
                    </th>
                    <th
                      scope="col"
                      className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                    >
                      {t('login.table.ipAddress')}
                    </th>
                    <th
                      scope="col"
                      className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                    >
                      {t('login.table.error')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line bg-surface">
                  {events.map((event) => (
                    <tr key={event.id} className="hover:bg-hover">
                      <td className="whitespace-nowrap px-6 py-4 text-sm text-fg">
                        {format.dateTime(event.createdAt)}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-sm">
                        <Ltr className={getTypeBadgeClasses(event.type)}>
                          {event.type}
                        </Ltr>
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle font-mono">
                        {event.userId || '-'}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                        {event.clientId ? <Ltr>{event.clientId}</Ltr> : '-'}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle font-mono">
                        {event.ipAddress ? <Ltr>{event.ipAddress}</Ltr> : '-'}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-sm text-danger">
                        {event.error || '-'}
                      </td>
                    </tr>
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
      <ConfirmDialog
        isOpen={showClearConfirm}
        title={t('login.clearTitle')}
        message={t('login.clearMessage')}
        onConfirm={() => clearMutation.mutateAsync()}
        onClose={() => setShowClearConfirm(false)}
      />
    </div>
  );
}
