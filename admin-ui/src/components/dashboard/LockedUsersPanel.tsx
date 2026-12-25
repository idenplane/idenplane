import { useQuery } from '@tanstack/react-query';
import { getLockedUsers } from '../../api/bruteForce';
import { EmptyState, QueryState, Card, Icons, Ltr } from '../ui';
import { useT } from '../../i18n';
import { formatRemaining } from './formatRemaining';

interface LockedUsersPanelProps {
  realmName: string;
}

export default function LockedUsersPanel({ realmName }: LockedUsersPanelProps) {
  const { t } = useT('dashboard');
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['lockedUsers', realmName],
    queryFn: () => getLockedUsers(realmName),
    staleTime: 30_000,
    // Lockouts expire on their own — refresh often enough that a cleared
    // one doesn't linger on the dashboard for minutes after it's stale.
    refetchInterval: 30_000,
  });

  const { data } = query;
  return (
    <div>
      <h2 className="mb-3 text-base font-semibold text-fg">
        {t('lockedUsers.title')}
      </h2>
      <Card padding="sm">
        <QueryState
          query={query}
          loading={t('common:status.loading')}
          failed={t('lockedUsers.failed')}
          empty={
            data?.length === 0 && <EmptyState title={t('lockedUsers.empty')} />
          }
        >
          {data && (
            <ul className="divide-y divide-line">
              {data.map((user) => (
                <li key={user.id} className="flex items-center gap-3 py-2.5">
                  <Icons.Lock className="h-4 w-4 shrink-0 text-danger" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-fg">
                      {user.username}
                    </p>
                    {user.email && (
                      <p className="truncate text-xs text-subtle">
                        <Ltr>{user.email}</Ltr>
                      </p>
                    )}
                  </div>
                  <span className="shrink-0 text-xs font-medium text-danger-fg">
                    {formatRemaining(user.lockedUntil, t)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </QueryState>
      </Card>
    </div>
  );
}
