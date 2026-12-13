import PaginationControls from '../../components/PaginationControls';
import { useState, Fragment } from 'react'
import { useParams } from 'react-router'
import { useMutation, useQuery } from '@tanstack/react-query'
import { getAdminEvents, verifyAdminEvents, type AdminEventChainVerification } from '../../api/events'
import { Alert, Ltr } from '../../components/ui'
import { useFormat, useT } from '../../i18n'
import { getErrorMessage } from '../../utils/getErrorMessage'

const OPERATION_TYPES = ['CREATE', 'UPDATE', 'DELETE'] as const
const RESOURCE_TYPES = ['USER', 'CLIENT', 'CLIENT_INITIAL_ACCESS', 'REALM', 'ROLE', 'GROUP', 'SCOPE', 'IDP'] as const

function operationBadgeClasses(operation: string): string {
  switch (operation) {
    case 'CREATE':
      return 'bg-success-soft text-success-fg'
    case 'UPDATE':
      return 'bg-warning-soft text-warning-fg'
    case 'DELETE':
      return 'bg-danger-soft text-danger-fg'
    default:
      return 'bg-sunken text-muted'
  }
}

/** What a walk of the realm's admin event hash chain found. */
function ChainResult({ result }: { result: AdminEventChainVerification }) {
  const { t } = useT('events')
  const format = useFormat()
  const pending = result.pending > 0 ? ` ${t('admin.chain.pending', { count: result.pending })}` : ''
  if (result.ok) {
    return (
      <Alert variant="success" role="status">
        {t('admin.chain.intact', { count: result.checked, seq: result.head.seq })}
        {pending}{' '}
        <span className="font-mono text-xs">{t('admin.chain.headHash', { hash: result.head.hash.slice(0, 16) })}</span>
      </Alert>
    )
  }
  const b = result.firstBreak!
  return (
    <Alert variant="danger" role="alert">
      {b.seq !== null ? t('admin.chain.brokenAt', { seq: b.seq }) : t('admin.chain.brokenAtEnd')}
      {b.createdAt ? ` ${t('admin.chain.recorded', { time: format.dateTime(b.createdAt) })}` : ''}: {b.message}
      {b.id && <span className="ms-1 font-mono text-xs">{b.id}</span>}{' '}
      {t('admin.chain.beforeVerified', { count: result.checked })}
    </Alert>
  )
}

export default function AdminEventsPage() {
  const { name } = useParams<{ name: string }>()
  const { t } = useT('events')
  const format = useFormat()

  const PAGE_SIZE = 100
  const [page, setPage] = useState(0)
  const [operationType, setOperationType] = useState('')
  const [resourceType, setResourceType] = useState('')
  const [expandedRow, setExpandedRow] = useState<string | null>(null)

  const { data: eventPage, isLoading, isError, error } = useQuery({
    queryKey: ['admin-events', name, operationType, resourceType, page],
    queryFn: () =>
      getAdminEvents(name!, {
        operationType: operationType || undefined,
        first: page * PAGE_SIZE,
        max: PAGE_SIZE + 1,
        resourceType: resourceType || undefined,
      }),
    enabled: !!name,
    refetchInterval: 30000,
  })
  const events = eventPage?.slice(0, PAGE_SIZE)

  const verify = useMutation({ mutationFn: () => verifyAdminEvents(name!) })

  const clearFilters = () => {
    setOperationType('')
    setResourceType('')
    setPage(0)
  }

  const hasFilters = operationType !== '' || resourceType !== ''

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-fg">{t('admin.title')}</h1>
        <div className="flex items-center gap-4">
          <span className="text-sm text-subtle">
            {events && t('pageCount', { count: events.length })}
            <span className="ms-2 text-subtle">{t('admin.autoRefresh')}</span>
          </span>
          <button
            onClick={() => verify.mutate()}
            disabled={!name || verify.isPending}
            className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm text-muted shadow-sm hover:bg-hover disabled:opacity-50"
          >
            {verify.isPending ? t('admin.verifying') : t('admin.verify')}
          </button>
        </div>
      </div>

      {verify.data && <ChainResult result={verify.data} />}
      {verify.isError && (
        <Alert variant="danger">
          {t('admin.verifyFailed', {
            message: getErrorMessage(verify.error, t('admin.requestFailed')),
          })}
        </Alert>
      )}

      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-4 rounded-lg border border-line bg-surface p-4 shadow-sm">
        <div className="flex items-center gap-2">
          <label htmlFor="operationType" className="text-sm font-medium text-muted">
            {t('admin.filter.operation')}
          </label>
          <select
            id="operationType"
            value={operationType}
            onChange={(e) => { setOperationType(e.target.value); setPage(0) }}
            className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm text-muted shadow-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          >
            <option value="">{t('filter.all')}</option>
            {OPERATION_TYPES.map((op) => (
              <option key={op} value={op}>
                {op}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="resourceType" className="text-sm font-medium text-muted">
            {t('admin.filter.resource')}
          </label>
          <select
            id="resourceType"
            value={resourceType}
            onChange={(e) => { setResourceType(e.target.value); setPage(0) }}
            className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm text-muted shadow-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          >
            <option value="">{t('filter.all')}</option>
            {RESOURCE_TYPES.map((rt) => (
              <option key={rt} value={rt}>
                {rt}
              </option>
            ))}
          </select>
        </div>

        {hasFilters && (
          <button
            onClick={clearFilters}
            className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm text-muted shadow-sm hover:bg-hover"
          >
            {t('filter.clear')}
          </button>
        )}
      </div>

      {/* Content */}
      {isLoading ? (
        <div className="flex items-center justify-center py-12">
          <div className="text-subtle">{t('admin.loading')}</div>
        </div>
      ) : isError ? (
        <div className="rounded-md border border-danger-soft bg-danger-soft p-8 text-center text-danger">
          {t('admin.loadFailed')}{' '}
          {getErrorMessage(error, t('unexpectedError'))}
        </div>
      ) : !events || events.length === 0 ? (
        <div className="rounded-md border border-line bg-surface p-8 text-center text-subtle">
          {t('admin.empty')}
          {hasFilters && ` ${t('filter.tryClearing')}`}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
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
                      setExpandedRow(expandedRow === event.id ? null : event.id)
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
                    <td className="px-6 py-4 text-sm text-subtle" title={event.resourcePath}>
                      <Ltr className="block max-w-xs truncate">{event.resourcePath}</Ltr>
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
                              ? JSON.stringify(event.representation, null, 2)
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
      {(page > 0 || (eventPage?.length ?? 0) > PAGE_SIZE) && (
        <PaginationControls
          page={page}
          hasPrev={page > 0}
          hasNext={(eventPage?.length ?? 0) > PAGE_SIZE}
          onPageChange={setPage}
        />
      )}
    </div>
  )
}
