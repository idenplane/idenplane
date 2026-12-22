import PaginationControls from '../../components/PaginationControls';
import { useState } from 'react'
import { useParams } from 'react-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { getLoginEvents, clearLoginEvents, type LoginEvent } from '../../api/events'
import ConfirmDialog from '../../components/ConfirmDialog'
import { usePermissions } from '../../hooks/usePermissions'
import { Ltr } from '../../components/ui'
import { useFormat, useT } from '../../i18n'
import { getErrorMessage } from '../../utils/getErrorMessage'

const EVENT_TYPES = [
  'LOGIN',
  'LOGIN_ERROR',
  'LOGOUT',
  'LOGOUT_ERROR',
  'TOKEN_REFRESH',
  'TOKEN_REFRESH_ERROR',
  'CODE_TO_TOKEN',
  'CLIENT_LOGIN',
  'MFA_CHALLENGE',
  'MFA_VERIFY',
  'MFA_VERIFY_ERROR',
  'UPDATE_CREDENTIAL',
  'REMOVE_CREDENTIAL',
  'DEVICE_CODE_TO_TOKEN',
  'AUTHZ_DECISION',
  'AUTHZ_DENIED',
  'CLIENT_REGISTER',
  'CLIENT_REGISTER_ERROR',
  'CLIENT_UPDATE',
  'CLIENT_DELETE',
  'TOKEN_EXCHANGE',
  'TOKEN_EXCHANGE_ERROR',
] as const

type EventType = (typeof EVENT_TYPES)[number]

const SUCCESS_TYPES: EventType[] = [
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
]

const ERROR_TYPES: EventType[] = [
  'LOGIN_ERROR',
  'LOGOUT_ERROR',
  'TOKEN_REFRESH_ERROR',
  'MFA_VERIFY_ERROR',
  'AUTHZ_DENIED',
  'CLIENT_REGISTER_ERROR',
  'TOKEN_EXCHANGE_ERROR',
]

function getTypeBadgeClasses(type: string): string {
  if (SUCCESS_TYPES.includes(type as EventType)) {
    return 'inline-flex items-center rounded-full bg-success-soft px-2.5 py-0.5 text-xs font-medium text-success-fg'
  }
  if (ERROR_TYPES.includes(type as EventType)) {
    return 'inline-flex items-center rounded-full bg-danger-soft px-2.5 py-0.5 text-xs font-medium text-danger-fg'
  }
  return 'inline-flex items-center rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-fg'
}

export default function LoginEventsPage() {
  const { canManageServer } = usePermissions()
  const { t, rich } = useT('events')
  const format = useFormat()
  const { name } = useParams<{ name: string }>()
  const queryClient = useQueryClient()

  const PAGE_SIZE = 100
  const [page, setPage] = useState(0)
  const [filterType, setFilterType] = useState<string>('')
  const [showClearConfirm, setShowClearConfirm] = useState(false)

  const {
    data: eventPage,
    isLoading,
    isError,
    error,
  } = useQuery<LoginEvent[]>({
    queryKey: ['loginEvents', name, filterType, page],
    queryFn: () =>
      getLoginEvents(name!, {
        type: filterType || undefined,
        first: page * PAGE_SIZE,
        max: PAGE_SIZE + 1,
      }),
    enabled: !!name,
    refetchInterval: 30000,
  })
  const events = eventPage?.slice(0, PAGE_SIZE)

  const clearMutation = useMutation({
    mutationFn: () => clearLoginEvents(name!),
    onSuccess: () => {
      setPage(0)
      queryClient.invalidateQueries({ queryKey: ['loginEvents', name] })
    },
  })

  const handleClearEvents = () => {
    setShowClearConfirm(true)
  }

  const handleClearConfirmed = () => {
    setShowClearConfirm(false)
    clearMutation.mutate()
  }

  const handleClearFilters = () => {
    setFilterType('')
    setPage(0)
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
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
            <p className="mt-1 text-sm text-subtle">{t('pageCount', { count: events.length })}</p>
          )}
        </div>
        {canManageServer && (
          <button
            type="button"
            onClick={handleClearEvents}
            disabled={clearMutation.isPending}
            className="inline-flex items-center rounded-md border border-danger-soft bg-surface px-4 py-2 text-sm font-medium text-danger-fg shadow-sm hover:bg-danger-soft focus:outline-none focus:ring-2 focus:ring-danger focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {clearMutation.isPending ? t('login.clearing') : t('login.clear')}
          </button>
        )}
      </div>

      {/* Filter Bar */}
      <div className="flex items-center gap-4 rounded-md border bg-surface p-4 shadow-sm">
        <div className="flex items-center gap-2">
          <label htmlFor="event-type-filter" className="text-sm font-medium text-muted">
            {t('login.filter.eventType')}
          </label>
          <select
            id="event-type-filter"
            value={filterType}
            onChange={(e) => { setFilterType(e.target.value); setPage(0) }}
            className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm text-fg shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="">{t('login.filter.allTypes')}</option>
            {EVENT_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </div>
        {filterType && (
          <button
            type="button"
            onClick={handleClearFilters}
            className="inline-flex items-center rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-muted shadow-sm hover:bg-hover focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
          >
            {t('login.filter.clear')}
          </button>
        )}
      </div>

      {/* Loading State */}
      {isLoading && (
        <div className="flex items-center justify-center rounded-md border bg-surface py-12" aria-busy="true" aria-label={t('login.loadingLabel')}>
          <div className="text-center">
            <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent" aria-hidden="true" />
            <p className="mt-3 text-sm text-subtle">{t('login.loading')}</p>
          </div>
        </div>
      )}

      {/* Error State */}
      {isError && (
        <div
          role="alert"
          aria-live="assertive"
          aria-atomic="true"
          className="rounded-md border border-danger-soft bg-danger-soft p-4"
        >
          <div className="flex">
            <div className="ms-3">
              <h3 className="text-sm font-medium text-danger-fg">{t('login.loadFailed')}</h3>
              <p className="mt-1 text-sm text-danger-fg">
                {getErrorMessage(error, t('unexpectedError'))}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Empty State */}
      {!isLoading && !isError && events && events.length === 0 && (
        <div className="flex items-center justify-center rounded-md border bg-surface py-12">
          <div className="text-center">
            <p className="text-sm font-medium text-fg">{t('login.empty')}</p>
            <p className="mt-1 text-sm text-subtle">
              {filterType ? t('login.emptyFiltered') : t('login.emptyHint')}
            </p>
          </div>
        </div>
      )}

      {/* Events Table */}
      {!isLoading && !isError && events && events.length > 0 && (
        <div className="overflow-hidden rounded-md border bg-surface shadow-sm">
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
              {events.map((event, index) => (
                <tr key={`${event.createdAt}-${event.userId}-${index}`} className="hover:bg-hover">
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-fg">
                    {format.dateTime(event.createdAt)}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <Ltr className={getTypeBadgeClasses(event.type)}>{event.type}</Ltr>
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
        onConfirm={handleClearConfirmed}
        onCancel={() => setShowClearConfirm(false)}
      />
    </div>
  )
}
