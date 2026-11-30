import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getBlockedIps, unblockIp } from '../../api/bruteForce';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { withStepUp } from '../../utils/stepUp';
import { Card, Icons } from '../ui';

interface BlockedIpsPanelProps {
  realmName: string;
}

function formatRemaining(lockedUntil: string): string {
  const ms = new Date(lockedUntil).getTime() - Date.now();
  if (ms <= 0) return 'expiring now';
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `${minutes}m remaining`;
  const hours = Math.round(minutes / 60);
  return `${hours}h remaining`;
}

/**
 * IP addresses blocked by the per-IP lockout (password spraying), with a
 * button to lift a block early. Unblocking needs a recent second factor:
 * withStepUp asks for it and retries.
 */
export default function BlockedIpsPanel({ realmName }: BlockedIpsPanelProps) {
  const queryClient = useQueryClient();
  const canWrite = useCanWriteRealm(realmName);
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
      <h2 className="mb-3 text-base font-semibold text-fg">Blocked IP Addresses</h2>
      <Card padding="sm">
        {isLoading ? (
          <div className="h-16 animate-pulse rounded-md bg-sunken" />
        ) : !data || data.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">No IP addresses are currently blocked.</p>
        ) : (
          <ul className="divide-y divide-line">
            {data.map((blocked) => (
              <li key={blocked.ipAddress} className="flex items-center gap-3 py-2.5">
                <Icons.Lock className="h-4 w-4 shrink-0 text-danger" />
                <p className="min-w-0 flex-1 truncate font-mono text-sm text-fg">{blocked.ipAddress}</p>
                <span className="shrink-0 text-xs font-medium text-danger-fg">
                  {formatRemaining(blocked.lockedUntil)}
                </span>
                {canWrite && (
                  <button
                    type="button"
                    onClick={() => unblock.mutate(blocked.ipAddress)}
                    disabled={unblock.isPending}
                    aria-label={`Unblock ${blocked.ipAddress}`}
                    className="shrink-0 rounded-md border border-line-strong px-2.5 py-1 text-xs font-medium text-muted hover:bg-sunken disabled:opacity-50"
                  >
                    Unblock
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {unblock.isError && (
          <p role="alert" className="mt-2 text-xs text-danger-fg">
            The IP address could not be unblocked.
          </p>
        )}
      </Card>
    </div>
  );
}
