import { useState, Fragment } from 'react'
import { useParams } from 'react-router'
import { useMutation, useQuery } from '@tanstack/react-query'
import { getAdminEvents, verifyAdminEvents, type AdminEventChainVerification } from '../../api/events'
import { Alert } from '../../components/ui'

const OPERATION_TYPES = ['CREATE', 'UPDATE', 'DELETE'] as const
const RESOURCE_TYPES = ['USER', 'CLIENT', 'CLIENT_INITIAL_ACCESS', 'REALM', 'ROLE', 'GROUP', 'SCOPE', 'IDP'] as const

function formatDate(date: string) {
  return new Date(date).toLocaleString()
}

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
  const pending = result.pending > 0 ? ` ${result.pending} recent or older event(s) are not hashed yet and were not checked.` : ''
  if (result.ok) {
    return (
      <Alert variant="success" role="status">
        Audit trail intact: {result.checked} event(s) verified up to #{result.head.seq}.{pending}{' '}
        <span className="font-mono text-xs">Head hash {result.head.hash.slice(0, 16)}…</span>
      </Alert>
    )
  }
  const b = result.firstBreak!
  return (
    <Alert variant="danger" role="alert">
      Audit trail broken{b.seq !== null ? ` at event #${b.seq}` : ' at the end'}
      {b.createdAt ? ` (recorded ${formatDate(b.createdAt)})` : ''}: {b.message}
      {b.id && <span className="ms-1 font-mono text-xs">{b.id}</span>} ({result.checked} event(s) before it verified.)
    </Alert>
  )
}

export default function AdminEventsPage() {
  const { name } = useParams<{ name: string }>()

  const [operationType, setOperationType] = useState('')
  const [resourceType, setResourceType] = useState('')
  const [expandedRow, setExpandedRow] = useState<string | null>(null)

  const { data: events, isLoading, isError, error } = useQuery({
    queryKey: ['admin-events', name, operationType, resourceType],
    queryFn: () =>
      getAdminEvents(name!, {
        operationType: operationType || undefined,
        resourceType: resourceType || undefined,
      }),
    enabled: !!name,
    refetchInterval: 30000,
  })

  const verify = useMutation({ mutationFn: () => verifyAdminEvents(name!) })

  const clearFilters = () => {
    setOperationType('')
    setResourceType('')
  }

  const hasFilters = operationType !== '' || resourceType !== ''

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-fg">Admin Events</h1>
        <div className="flex items-center gap-4">
          <span className="text-sm text-subtle">
            {events?.length ?? 0} event{events?.length !== 1 ? 's' : ''}
            <span className="ms-2 text-subtle">Auto-refreshes every 30s</span>
          </span>
          <button
            onClick={() => verify.mutate()}
            disabled={!name || verify.isPending}
            className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm text-muted shadow-sm hover:bg-hover disabled:opacity-50"
          >
            {verify.isPending ? 'Verifying...' : 'Verify integrity'}
          </button>
        </div>
      </div>

      {verify.data && <ChainResult result={verify.data} />}
      {verify.isError && (
        <Alert variant="danger">
          The audit trail could not be verified: {verify.error instanceof Error ? verify.error.message : 'request failed'}
        </Alert>
      )}

      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-4 rounded-lg border border-line bg-surface p-4 shadow-sm">
        <div className="flex items-center gap-2">
          <label htmlFor="operationType" className="text-sm font-medium text-muted">
            Operation
          </label>
          <select
            id="operationType"
            value={operationType}
            onChange={(e) => setOperationType(e.target.value)}
            className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm text-muted shadow-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          >
            <option value="">All</option>
            {OPERATION_TYPES.map((op) => (
              <option key={op} value={op}>
                {op}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="resourceType" className="text-sm font-medium text-muted">
            Resource
          </label>
          <select
            id="resourceType"
            value={resourceType}
            onChange={(e) => setResourceType(e.target.value)}
            className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm text-muted shadow-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          >
            <option value="">All</option>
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
            Clear filters
          </button>
        )}
      </div>

      {/* Content */}
      {isLoading ? (
        <div className="flex items-center justify-center py-12">
          <div className="text-subtle">Loading admin events...</div>
        </div>
      ) : isError ? (
        <div className="rounded-md border border-danger-soft bg-danger-soft p-8 text-center text-danger">
          Failed to load admin events.{' '}
          {error instanceof Error ? error.message : 'An unexpected error occurred.'}
        </div>
      ) : !events || events.length === 0 ? (
        <div className="rounded-md border border-line bg-surface p-8 text-center text-subtle">
          No admin events found.
          {hasFilters && ' Try clearing the filters.'}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  Time
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  Operation
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  Resource Type
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  Resource Path
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  Admin User ID
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  IP Address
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
                      {formatDate(event.createdAt)}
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
                      <span className="block max-w-xs truncate">{event.resourcePath}</span>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm font-mono text-subtle">
                      {event.adminUserId}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {event.ipAddress || '-'}
                    </td>
                  </tr>
                  {expandedRow === event.id && (
                    <tr key={`${event.id}-detail`}>
                      <td colSpan={6} className="px-6 py-4">
                        <div className="rounded-md border border-line">
                          <div className="px-4 py-2 text-xs font-medium text-subtle bg-sunken rounded-t-md">
                            Event Representation
                          </div>
                          <pre className="overflow-x-auto bg-sunken p-4 text-xs text-fg rounded-b-md">
                            {event.representation
                              ? JSON.stringify(event.representation, null, 2)
                              : 'No representation data available.'}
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
    </div>
  )
}
