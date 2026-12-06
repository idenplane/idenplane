import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getBlockedIps, unblockIp } from '../../api/bruteForce';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { withStepUp } from '../../utils/stepUp';
import { Card, Icons } from '../ui';
import { useT } from '../../i18n';
import { formatRemaining } from './formatRemaining';

interface BlockedIpsPanelProps {
  realmName: string;
}

/**
 * IP addresses blocked by the per-IP lockout (password spraying), with a
 * button to lift a block early. Unblocking needs a recent second factor:
 * withStepUp asks for it and retries.
 */
export default function BlockedIpsPanel({ realmName }: BlockedIpsPanelProps) {
  const queryClient = useQueryClient();
  const canWrite = useCanWriteRealm(realmName);
  const { t } = useT('dashboard');
  const { data, isLoading } = useQuery({
    queryKey: ['blockedIps', realmName],
    queryFn: () => getBlockedIps(realmName),
    staleTime: 30_000,
    // Blocks end on their own, like account lockouts.
    refetchInterval: 30_000,
  });

  const unblock = useMutation({
    mutationFn: (ip: string) => withStepUp(() => unblockIp(realmName, ip)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['blockedIps', realmName] }),
  });

  return (
    <div>
      <h2 className="mb-3 text-base font-semibold text-fg">{t('blockedIps.title')}</h2>
      <Card padding="sm">
        {isLoading ? (
          <div className="h-16 animate-pulse rounded-md bg-sunken" />
        ) : !data || data.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">{t('blockedIps.empty')}</p>
        ) : (
          <ul className="divide-y divide-line">
            {data.map((blocked) => (
              <li key={blocked.ipAddress} className="flex items-center gap-3 py-2.5">
                <Icons.Lock className="h-4 w-4 shrink-0 text-danger" />
                <p className="min-w-0 flex-1 truncate font-mono text-sm text-fg">{blocked.ipAddress}</p>
                <span className="shrink-0 text-xs font-medium text-danger-fg">
                  {formatRemaining(blocked.lockedUntil, t)}
                </span>
                {canWrite && (
                  <button
                    type="button"
                    onClick={() => unblock.mutate(blocked.ipAddress)}
                    disabled={unblock.isPending}
                    aria-label={t('blockedIps.unblockLabel', { ip: blocked.ipAddress })}
                    className="shrink-0 rounded-md border border-line-strong px-2.5 py-1 text-xs font-medium text-muted hover:bg-sunken disabled:opacity-50"
                  >
                    {t('blockedIps.unblock')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {unblock.isError && (
          <p role="alert" className="mt-2 text-xs text-danger-fg">
            {t('blockedIps.unblockFailed')}
          </p>
        )}
      </Card>
    </div>
  );
}
