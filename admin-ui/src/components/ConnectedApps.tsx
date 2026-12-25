import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  connectedApps,
  revokeApp,
  type ConnectedApp,
} from '../api/adminAccess';
import { useFormat, useT } from '../i18n';
import { useActionMutation } from '../hooks/useActionMutation';
import { useNotify } from '../hooks/useNotify';
import { Button, Card, EmptyState, Ltr, QueryState } from './ui';
import ConfirmDialog from './ConfirmDialog';

export default function ConnectedApps({
  all = false,
  username,
}: {
  all?: boolean;
  username: string | null;
}) {
  const { t } = useT('admin-accounts');
  const format = useFormat();
  const cache = useQueryClient();
  const [selected, select] = useState<ConnectedApp | null>(null);
  const notify = useNotify();
  const apps = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['connected-apps', all, username],
    queryFn: () => connectedApps(all),
  });
  const revoke = useActionMutation({
    feedback: 'local',
    mutationFn: (app: ConnectedApp) => revokeApp(app.clientId, all),
    onSuccess: () => {
      notify('success', [
        'admin-accounts',
        all ? 'apps.removed' : 'apps.revoked',
      ]);
      cache.invalidateQueries({ queryKey: ['connected-apps'] });
    },
  });

  return (
    <Card>
      <h2 className="text-base font-semibold text-fg">{t('apps.title')}</h2>
      <QueryState
        query={apps}
        loading={t('common:status.loading')}
        failed={t('apps.loadFailed')}
        empty={!apps.data?.length && <EmptyState title={t('apps.empty')} />}
      >
        <ul className="divide-y divide-line">
          {apps.data?.map((app) => (
            <li
              key={`${app.clientId}/${app.userId}`}
              className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
            >
              <div className="min-w-0 break-words">
                <strong>
                  <bdi>{app.name}</bdi>
                </strong>{' '}
                · <Ltr>{app.redirectHost}</Ltr>
                {all && app.username && (
                  <span>
                    {' '}
                    · <bdi>{app.username}</bdi>
                  </span>
                )}
                <div className="text-xs text-subtle">
                  <Ltr>{app.clientId}</Ltr>
                </div>
                {app.consentedAt ? (
                  <p className="text-muted">
                    {app.scope.includes('idenplane-mcp:write')
                      ? t('apps.write')
                      : t('apps.read')}
                    {' · '}
                    {t('apps.approved', {
                      date: format.dateTime(app.consentedAt),
                    })}
                    {app.lastUsed && (
                      <>
                        {' '}
                        ·{' '}
                        {t('apps.used', {
                          date: format.dateTime(app.lastUsed),
                        })}
                      </>
                    )}
                  </p>
                ) : (
                  <p className="text-muted">{t('apps.unused')}</p>
                )}
              </div>
              <Button
                size="sm"
                variant="danger"
                loading={revoke.isPending && selected === app}
                onClick={() => select(app)}
              >
                {all ? t('apps.remove') : t('apps.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      </QueryState>
      {selected && (
        <ConfirmDialog
          isOpen
          title={all ? t('apps.remove') : t('apps.revoke')}
          message={
            <>
              <bdi>{selected?.name}</bdi> · <Ltr>{selected?.redirectHost}</Ltr>
              <br />
              {all ? t('apps.confirmAll') : t('apps.confirm')}
            </>
          }
          confirmText={all ? t('apps.remove') : t('apps.revoke')}
          onClose={() => select(null)}
          onConfirm={() => revoke.mutateAsync(selected)}
        />
      )}
    </Card>
  );
}
