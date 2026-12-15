import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { connectedApps, revokeApp, type ConnectedApp } from '../api/adminAccess';
import { useFormat, useT } from '../i18n';
import { Alert, Button, Card, Ltr } from './ui';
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
  const apps = useQuery({
    queryKey: ['connected-apps', all, username],
    queryFn: () => connectedApps(all),
  });
  const revoke = useMutation({
    mutationFn: (app: ConnectedApp) => revokeApp(app.clientId, all),
    onSuccess: () => cache.invalidateQueries({ queryKey: ['connected-apps'] }),
    onSettled: () => select(null),
  });

  return (
    <Card>
      <h2 className="text-base font-semibold text-fg">{t('apps.title')}</h2>
      {apps.isLoading && <p>{t('common:status.loading')}</p>}
      {apps.isError && <Alert>{t('apps.loadFailed')}</Alert>}
      {revoke.isError && <Alert>{t('apps.revokeFailed')}</Alert>}
      {apps.data?.length === 0 && <p className="mt-2 text-sm text-muted">{t('apps.empty')}</p>}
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
                  {app.scope.includes('idenplane-mcp:write') ? t('apps.write') : t('apps.read')}
                  {' · '}
                  {t('apps.approved', { date: format.dateTime(app.consentedAt) })}
                  {app.lastUsed && (
                    <> · {t('apps.used', { date: format.dateTime(app.lastUsed) })}</>
                  )}
                </p>
              ) : (
                <p className="text-muted">{t('apps.unused')}</p>
              )}
            </div>
            <Button
              size="sm"
              variant="danger"
              disabled={revoke.isPending}
              onClick={() => select(app)}
            >
              {all ? t('apps.remove') : t('apps.revoke')}
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        isOpen={!!selected}
        title={all ? t('apps.remove') : t('apps.revoke')}
        message={
          <>
            <bdi>{selected?.name}</bdi> · <Ltr>{selected?.redirectHost}</Ltr>
            <br />
            {all ? t('apps.confirmAll') : t('apps.confirm')}
          </>
        }
        confirmText={all ? t('apps.remove') : t('apps.revoke')}
        confirmDisabled={revoke.isPending}
        onCancel={() => select(null)}
        onConfirm={() => selected && revoke.mutate(selected)}
      />
    </Card>
  );
}
