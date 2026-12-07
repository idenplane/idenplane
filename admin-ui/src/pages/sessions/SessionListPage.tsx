import { useParams, Link } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getRealmSessions, revokeSession } from '../../api/sessions';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useFormat, useT } from '../../i18n';
import { Ltr } from '../../components/ui';
import { getErrorMessage } from '../../utils/getErrorMessage';

function parseUserAgent(ua: string | null): string {
  if (!ua) return '-';
  // Extract browser/client name simply
  if (ua.length > 60) return ua.slice(0, 60) + '...';
  return ua;
}

export default function SessionListPage() {
  const canWrite = useCanWriteRealm();
  const { name } = useParams<{ name: string }>();
  const queryClient = useQueryClient();
  const { t } = useT('sessions');
  const format = useFormat();

  const { data: sessions, isLoading, error } = useQuery({
    queryKey: ['sessions', name],
    queryFn: () => getRealmSessions(name!),
    enabled: !!name,
    refetchInterval: 30000,
  });

  const revokeMutation = useMutation({
    mutationFn: ({ sessionId, type }: { sessionId: string; type: 'oauth' | 'sso' }) =>
      revokeSession(name!, sessionId, type),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sessions', name] });
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-fg">{t('title')}</h1>
        <span className="text-sm text-subtle">
          {t('activeCount', { count: sessions?.length ?? 0 })}
        </span>
      </div>

      {error && (
        <div role="alert" className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
          {t('loadFailed', { message: getErrorMessage(error) })}
        </div>
      )}

      {isLoading ? (
        <div className="text-subtle">{t('loading')}</div>
      ) : !sessions || sessions.length === 0 ? (
        <div className="rounded-md border border-line bg-surface p-8 text-center text-subtle">
          {t('empty')}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table className="min-w-full divide-y divide-line" aria-label={t('tableLabel')}>
            <thead className="bg-sunken">
              <tr>
                <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.user')}</th>
                <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.type')}</th>
                <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.ipAddress')}</th>
                <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.userAgent')}</th>
                <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.started')}</th>
                <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.expires')}</th>
                <th scope="col" className="px-6 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {sessions.map((session) => (
                <tr key={`${session.type}-${session.id}`} className="hover:bg-hover">
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <Link
                      to={`/console/realms/${name}/users/${session.userId}`}
                      className="font-medium text-accent hover:text-accent"
                    >
                      <Ltr>{session.username}</Ltr>
                    </Link>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        session.type === 'sso'
                          ? 'bg-purple-100 text-purple-700'
                          : 'bg-info-soft text-info-fg'
                      }`}
                    >
                      {session.type === 'sso' ? 'SSO' : 'OAuth'}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {session.ipAddress ? <Ltr>{session.ipAddress}</Ltr> : '-'}
                  </td>
                  <td className="px-6 py-4 text-sm text-subtle" title={session.userAgent || undefined}>
                    <Ltr>{parseUserAgent(session.userAgent)}</Ltr>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.dateTime(session.createdAt)}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.dateTime(session.expiresAt)}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-end">
                    {canWrite && (
                      <button
                        onClick={() =>
                          revokeMutation.mutate({
                            sessionId: session.id,
                            type: session.type,
                          })
                        }
                        disabled={revokeMutation.isPending}
                        aria-label={t('revokeLabel', { user: session.username })}
                        className="text-sm text-danger hover:text-danger-fg disabled:opacity-50"
                      >
                        {t('revoke')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
