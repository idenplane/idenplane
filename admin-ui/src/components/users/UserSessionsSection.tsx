import { useQuery, useMutation } from '@tanstack/react-query';
import { getUserSessions, revokeSession, revokeAllUserSessions } from '../../api/sessions';
import type { SessionInfo } from '../../api/sessions';
import { getOfflineSessions, revokeOfflineSession } from '../../api/users';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { Ltr } from '../ui';
import { useFormat, useT } from '../../i18n';

type UserSessionsSectionProps = {
  realmName: string;
  userId: string;
};

export default function UserSessionsSection({ realmName, userId }: UserSessionsSectionProps) {
  const { t } = useT('users');
  const format = useFormat();
  const canWrite = useCanWriteRealm(realmName);
  const { data: userSessions, refetch: refetchSessions } = useQuery({
    queryKey: ['userSessions', realmName, userId],
    queryFn: () => getUserSessions(realmName, userId),
  });

  const revokeSessionMutation = useMutation({
    mutationFn: (session: SessionInfo) => revokeSession(realmName, session.id, session.type),
    onSuccess: () => refetchSessions(),
  });

  const revokeAllMutation = useMutation({
    mutationFn: () => revokeAllUserSessions(realmName, userId),
    onSuccess: () => refetchSessions(),
  });

  const { data: offlineSessions, refetch: refetchOffline } = useQuery({
    queryKey: ['offlineSessions', realmName, userId],
    queryFn: () => getOfflineSessions(realmName, userId),
  });

  const revokeOfflineMutation = useMutation({
    mutationFn: (tokenId: string) => revokeOfflineSession(realmName, userId, tokenId),
    onSuccess: () => refetchOffline(),
  });

  return (
    <>
      {/* Sessions */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg">{t('sessions.title')}</h2>
          {canWrite && userSessions && userSessions.length > 0 && (
            <button
              onClick={() => revokeAllMutation.mutate()}
              disabled={revokeAllMutation.isPending}
              className="rounded-md border border-danger-soft px-3 py-1.5 text-sm font-medium text-danger-fg hover:bg-danger-soft disabled:opacity-50"
            >
              {t('sessions.revokeAll')}
            </button>
          )}
        </div>

        {userSessions && userSessions.length > 0 ? (
          <div className="overflow-hidden rounded-md border border-line">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('sessions.columns.type')}</th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('sessions.columns.ipAddress')}</th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('sessions.columns.started')}</th>
                  <th className="px-4 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">{t('sessions.columns.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {userSessions.map((session) => (
                  <tr key={`${session.type}-${session.id}`} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-4 py-3 text-sm">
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
                    <td className="whitespace-nowrap px-4 py-3 text-sm text-subtle">
                      {session.ipAddress ? <Ltr>{session.ipAddress}</Ltr> : '-'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-sm text-subtle">
                      {format.dateTime(session.createdAt)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-end">
                      {canWrite && (
                        <button
                          onClick={() => revokeSessionMutation.mutate(session)}
                          className="text-sm text-danger hover:text-danger-fg"
                        >
                          {t('sessions.revoke')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-subtle">{t('sessions.none')}</p>
        )}
      </div>

      {/* Offline Sessions */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('offline.title')}</h2>
        <p className="text-xs text-subtle">
          {t('offline.description')}
        </p>

        {offlineSessions && offlineSessions.length > 0 ? (
          <div className="overflow-hidden rounded-md border border-line">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('sessions.columns.session')}</th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('sessions.columns.expires')}</th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('sessions.columns.created')}</th>
                  <th className="px-4 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">{t('sessions.columns.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {offlineSessions.map((session) => (
                  <tr key={session.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-4 py-3 text-sm font-medium text-fg">
                      <Ltr>{session.sessionId.slice(0, 8)}…</Ltr>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-sm text-subtle">
                      {format.dateTime(session.expiresAt)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-sm text-subtle">
                      {format.dateTime(session.createdAt)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-end">
                      {canWrite && (
                        <button
                          onClick={() => revokeOfflineMutation.mutate(session.id)}
                          className="text-sm text-danger hover:text-danger-fg"
                        >
                          {t('sessions.revoke')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-subtle">{t('offline.none')}</p>
        )}
      </div>
    </>
  );
}
