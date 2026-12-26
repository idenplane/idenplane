import { useState } from 'react';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import ConfirmDialog from '../ConfirmDialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getBlockedIps, unblockIp } from '../../api/bruteForce';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { withStepUp } from '../../utils/stepUp';
import { Alert, Button, EmptyState, QueryState, Card, Icons } from '../ui';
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
  const canWrite = useCanWriteRealm(realmName);
  const { t } = useT('dashboard');
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['blockedIps', realmName],
    queryFn: () => getBlockedIps(realmName),
    staleTime: 30_000,
    // Blocks end on their own, like account lockouts.
    refetchInterval: 30_000,
  });

  const { data } = query;
  return (
    <div>
      <h2 className="mb-3 text-base font-semibold text-fg">
        {t('blockedIps.title')}
      </h2>
      <Card padding="sm">
        <QueryState
          query={query}
          loading={t('common:status.loading')}
          failed={t('blockedIps.failed')}
          empty={
            data?.length === 0 && <EmptyState title={t('blockedIps.empty')} />
          }
        >
          {data && (
            <ul className="divide-y divide-line">
              {data.map((blocked) => (
                <li
                  key={blocked.ipAddress}
                  className="flex items-center gap-3 py-2.5"
                >
                  <Icons.Lock className="h-4 w-4 shrink-0 text-danger" />
                  <p className="min-w-0 flex-1 truncate font-mono text-sm text-fg">
                    {blocked.ipAddress}
                  </p>
                  <span className="shrink-0 text-xs font-medium text-danger-fg">
                    {formatRemaining(blocked.lockedUntil, t)}
                  </span>
                  {canWrite && (
                    <UnblockButton ip={blocked.ipAddress} realm={realmName} />
                  )}
                </li>
              ))}
            </ul>
          )}
        </QueryState>
      </Card>
    </div>
  );
}

function UnblockButton({ ip, realm }: { ip: string; realm: string }) {
  const { t } = useT('dashboard');
  const [confirm, setConfirm] = useState(false);
  const notify = useNotify();
  const queryClient = useQueryClient();
  const unblock = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      withStepUp(async () => {
        try {
          await unblockIp(realm, ip);
        } catch (error) {
          // Release the confirmation's focus trap when the step-up prompt takes over.
          if (isAuthInterruption(error)) setConfirm(false);
          throw error;
        }
      }),
    onSuccess: () => {
      notify('success', ['dashboard', 'blockedIps.unblocked']);
      queryClient.invalidateQueries({ queryKey: ['blockedIps', realm] });
    },
  });
  return (
    <>
      <Button
        size="xs"
        variant="secondary"
        onClick={() => setConfirm(true)}
        loading={unblock.isPending}
        aria-label={t('blockedIps.unblockLabel', { ip })}
      >
        {t('blockedIps.unblock')}
      </Button>
      <ConfirmDialog
        isOpen={confirm}
        title={t('blockedIps.unblockLabel', { ip })}
        message={t('blockedIps.confirm')}
        onConfirm={() => unblock.mutateAsync()}
        onClose={() => {
          setConfirm(false);
          unblock.reset();
        }}
      />
      {!confirm && unblock.isError && !isAuthInterruption(unblock.error) && (
        <Alert title={t('blockedIps.unblockFailed')}>
          {normalizeApiError(unblock.error).message}
        </Alert>
      )}
    </>
  );
}
