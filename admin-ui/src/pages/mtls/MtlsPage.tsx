import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRealmByName } from '../../api/realms';
import { updateMtlsSetting, type MtlsSettings } from '../../api/mtls';
import ConfirmDialog from '../../components/ConfirmDialog';
import { Badge, Button, Card, Ltr, QueryState } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { usePermissions } from '../../hooks/usePermissions';
import { useT } from '../../i18n';
import type { Realm } from '../../types';
import CertificateSection from './CertificateSection';
import { ConfirmationReason } from './ConfirmationReason';

const settings = ['mtlsClientAuthEnabled', 'mtlsTrustGlobalAnchors'] as const;

function RealmSetting({
  realm,
  setting,
  enabled,
  canEdit,
}: {
  realm: string;
  setting: keyof MtlsSettings;
  enabled: boolean;
  canEdit: boolean;
}) {
  const { t, rich } = useT('mtls');
  const [target, setTarget] = useState<boolean | null>(null);
  const notify = useNotify();
  const queryClient = useQueryClient();
  const update = useActionMutation({
    feedback: 'local',
    mutationFn: (value: boolean) => updateMtlsSetting(realm, setting, value),
    onSuccess: () => {
      notify('success', ['mtls', 'settings.saved']);
      queryClient.invalidateQueries({ queryKey: ['realms'] });
      return queryClient.invalidateQueries({ queryKey: ['realm', realm] });
    },
  });
  const action = (value: boolean) =>
    t(`${setting}.${value ? 'enable' : 'disable'}`);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-4">
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-fg">
            {t(`${setting}.title`)}
          </h3>
          <Badge variant={enabled ? 'success' : 'neutral'}>
            {t(enabled ? 'common:status.enabled' : 'common:status.disabled')}
          </Badge>
        </div>
        <p className="mt-1 text-sm text-muted">{t(`${setting}.hint`)}</p>
      </div>
      {canEdit && (
        <>
          <Button
            variant="secondary"
            loading={update.isPending}
            onClick={() => setTarget(!enabled)}
          >
            {action(!enabled)}
          </Button>
          {target !== null && (
            <ConfirmDialog
              open
              title={action(target)}
              message={
                <>
                  {rich(
                    `${setting}.${target ? 'enableWarning' : 'disableWarning'}`,
                    { realm: <Ltr>{realm}</Ltr> },
                  )}
                  <ConfirmationReason error={update.error} />
                </>
              }
              confirmText={action(target)}
              onConfirm={() => update.mutateAsync(target)}
              onClose={() => {
                setTarget(null);
                update.reset();
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

export default function MtlsPage() {
  const { name: realm = '' } = useParams<{ name: string }>();
  const { t, rich } = useT('mtls');
  const { known, canWriteRealm, canManageServer } = usePermissions();
  const canWrite = known && canWriteRealm(realm);
  const query = useQuery<Realm & Partial<MtlsSettings>>({
    queryKey: ['realm', realm],
    queryFn: () => getRealmByName(realm),
    meta: { feedback: 'local' },
  });

  return (
    <div key={realm} className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold text-fg">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted">
          {rich('intro', {
            realm: <Ltr>{realm}</Ltr>,
            clients: (
              <Link
                className="font-medium text-accent hover:underline"
                to={`/console/realms/${encodeURIComponent(realm)}/clients`}
              >
                {t('clients')}
              </Link>
            ),
          })}
        </p>
      </header>
      <Card>
        <h2 className="text-lg font-semibold text-fg">{t('settings.title')}</h2>
        <QueryState
          query={query}
          loading={t('settings.loading')}
          failed={t('settings.failed')}
          notFound={t('settings.notFound')}
        >
          <div className="divide-y divide-line">
            {settings.map((setting) => (
              <RealmSetting
                key={setting}
                realm={realm}
                setting={setting}
                enabled={query.data?.[setting] === true}
                canEdit={
                  known &&
                  canManageServer &&
                  typeof query.data?.[setting] === 'boolean'
                }
              />
            ))}
          </div>
        </QueryState>
      </Card>
      <CertificateSection scope={{ realm, kind: 'ca' }} canWrite={canWrite} />
      <CertificateSection
        scope={{ realm, kind: 'revoked' }}
        canWrite={canWrite}
      />
    </div>
  );
}
