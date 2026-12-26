import { useQuery } from '@tanstack/react-query';
import { getUserSessions } from '../../api/sessions';
import { getOfflineSessions } from '../../api/users';
import RevokeSessionButton from './RevokeSessionButton';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { EmptyState, Ltr, QueryState } from '../ui';
import { useFormat, useT } from '../../i18n';

type UserSessionsSectionProps = {
  realmName: string;
  userId: string;
};

export default function UserSessionsSection({
  realmName,
  userId,
}: UserSessionsSectionProps) {
  const { t } = useT('users');
  const format = useFormat();
  const canWrite = useCanWriteRealm(realmName);
  const active = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['userSessions', realmName, userId],
    queryFn: () => getUserSessions(realmName, userId),
  });

  const offline = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['offlineSessions', realmName, userId],
    queryFn: () => getOfflineSessions(realmName, userId),
  });

  const userSessions = active.data ?? [];
  const offlineSessions = offline.data ?? [];
  return (
    <>
      {/* Sessions */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg">
            {t('sessions.title')}
          </h2>
        </div>
        <QueryState
          query={active}
          loading={t('sessions.loading')}
          failed={t('sessions.loadFailed')}
          empty={
            !userSessions.length && <EmptyState title={t('sessions.none')} />
          }
        >
          {canWrite && (
            <RevokeSessionButton
              realmName={realmName}
              userId={userId}
              target="all"
            />
          )}
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('sessions.columns.type')}
                  </th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('sessions.columns.ipAddress')}
                  </th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('sessions.columns.started')}
                  </th>
                  <th className="px-4 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('sessions.columns.actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {userSessions.map((session) => (
                  <tr
                    key={`${session.type}-${session.id}`}
                    className="hover:bg-hover"
                  >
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
                        <RevokeSessionButton
                          realmName={realmName}
                          userId={userId}
                          target={session}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </QueryState>
      </div>

      {/* Offline Sessions */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('offline.title')}</h2>
        <p className="text-xs text-subtle">{t('offline.description')}</p>

        <QueryState
          query={offline}
          loading={t('sessions.loading')}
          failed={t('offline.loadFailed')}
          empty={
            !offlineSessions.length && <EmptyState title={t('offline.none')} />
          }
        >
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('sessions.columns.session')}
                  </th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('sessions.columns.expires')}
                  </th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('sessions.columns.created')}
                  </th>
                  <th className="px-4 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('sessions.columns.actions')}
                  </th>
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
                        <RevokeSessionButton
                          realmName={realmName}
                          userId={userId}
                          target={session}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </QueryState>
      </div>
    </>
  );
}
