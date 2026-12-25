import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import {
  getProxyApplication,
  updateProxyApplication,
  deleteProxyApplication,
  revokeProxyApplicationSessions,
} from '../../api/proxyApplications';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import type { ProxyApplicationView } from '../../types';
import ConfirmDialog from '../../components/ConfirmDialog';
import ProxyApplicationForm from './ProxyApplicationForm';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import AccessRulesCard from './AccessRulesCard';
import { Ltr, Alert, Button, QueryState } from '../../components/ui';
import { useFormat, useT } from '../../i18n';

export default function ProxyApplicationDetailPage() {
  const { t } = useT('proxy-applications');
  const { name, slug } = useParams<{ name: string; slug: string }>();
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['proxy-application', name, slug],
    queryFn: () => getProxyApplication(name!, slug!),
    enabled: !!name && !!slug,
  });

  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('common:errors.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {query.data && name && (
        <Details key={name + '/' + slug} name={name} data={query.data} />
      )}
    </QueryState>
  );
}

function Details({ name, data }: { name: string; data: ProxyApplicationView }) {
  const { application, callbackUrl, callbackRegistered } = data;
  const { slug } = application;
  const canWrite = useCanWriteRealm(name);
  const { t, rich } = useT('proxy-applications');
  const format = useFormat();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<'revoke' | 'delete' | null>(null);
  const refreshList = () =>
    queryClient.invalidateQueries({ queryKey: ['proxy-applications', name] });
  function saved(view: ProxyApplicationView) {
    queryClient.setQueryData(['proxy-application', name, slug], view);
    void refreshList();
  }
  const toggleEnabled = useActionMutation({
    success: [
      'proxy-applications',
      application.enabled ? 'detail.disabled' : 'detail.enabled',
    ],
    mutationFn: () =>
      updateProxyApplication(name, slug, { enabled: !application.enabled }),
    onSuccess: saved,
  });
  const revoke = useActionMutation({
    feedback: 'local',
    mutationFn: () => revokeProxyApplicationSessions(name, slug),
  });
  const remove = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteProxyApplication(name, slug),
    onSuccess: () => {
      notify('success', ['proxy-applications', 'detail.deleted']);
      void refreshList();
      navigate('/console/realms/' + name + '/proxy-applications');
    },
  });
  const verifyUrl = `/realms/${name}/proxy/${application.slug}/verify`;
  const card = 'rounded-lg border border-line bg-surface p-6 shadow-sm';
  const dt = 'text-xs font-medium uppercase tracking-wider text-subtle';
  const dd = 'mt-1 text-sm text-fg';

  return (
    <div className="max-w-3xl space-y-6">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{application.name}</h1>
          <p className="mt-1 font-mono text-sm text-subtle">
            <Ltr>{application.slug}</Ltr>
          </p>
        </div>
        <span
          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
            application.enabled
              ? 'bg-success-soft text-success-fg'
              : 'bg-danger-soft text-danger-fg'
          }`}
        >
          {application.enabled
            ? t('common:status.enabled')
            : t('common:status.disabled')}
        </span>
      </div>

      {revoke.data && (
        <Alert variant="success" role="status">
          {t('detail.revoked', { count: revoke.data.revoked })}
        </Alert>
      )}
      {/*
        The one thing on this page that silently breaks a deployment. The
        callback is only reachable if it is registered on the OAuth client, and
        the symptom of forgetting is a redirect_uri mismatch at the very end of
        a login the user has already completed — so it gets a warning banner,
        not a green tick hidden in a table.
      */}
      {!callbackRegistered && (
        <div
          role="alert"
          className="rounded-md bg-warning-soft p-4 text-sm text-warning-fg"
        >
          <p className="font-medium">{t('detail.callbackNotRegistered')}</p>
          <p className="mt-1">
            {rich('detail.callbackNotRegisteredHint', {
              client: <code className="font-mono">{application.clientId}</code>,
            })}
          </p>
          <code className="mt-2 block break-all font-mono text-xs">
            {callbackUrl}
          </code>
        </div>
      )}

      <div className={card}>
        <h2 className="mb-4 text-lg font-semibold text-fg">
          {t('detail.config')}
        </h2>
        {canWrite &&
          (editing ? (
            <ProxyApplicationForm
              name={name}
              application={application}
              onClose={() => setEditing(false)}
            />
          ) : (
            <Button
              variant="secondary"
              className="mb-4"
              onClick={() => setEditing(true)}
            >
              {t('detail.edit')}
            </Button>
          ))}
        {!editing && (
          <dl className="space-y-4">
            <div>
              <dt className={dt}>{t('detail.forwardAuth')}</dt>
              <dd className={`${dd} break-all font-mono text-xs`}>
                <Ltr>{verifyUrl}</Ltr>
              </dd>
              <p className="mt-1 text-xs text-subtle">
                {rich('detail.forwardAuthHint', {
                  directive: <code>auth_request</code>,
                })}
              </p>
            </div>
            <div>
              <dt className={dt}>{t('detail.callbackUrl')}</dt>
              <dd className={`${dd} break-all font-mono text-xs`}>
                <Ltr>{callbackUrl}</Ltr>{' '}
                {callbackRegistered && (
                  <span className="ms-1 inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">
                    {t('list.registered')}
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt className={dt}>{t('detail.oauthClient')}</dt>
              <dd className={dd}>
                <Ltr>{application.clientId}</Ltr>
              </dd>
            </div>
            <div>
              <dt className={dt}>{t('detail.cookieDomain')}</dt>
              <dd className={dd}>
                <Ltr>{application.cookieDomain}</Ltr>
              </dd>
            </div>
            <div>
              <dt className={dt}>{t('detail.sessionLifetime')}</dt>
              <dd className={dd}>
                {format.duration(application.cookieTtl, 'long')}
              </dd>
            </div>
            <div>
              <dt className={dt}>{t('detail.redirectUris')}</dt>
              <dd className={dd}>
                <ul
                  dir="ltr"
                  className="space-y-1 text-start font-mono text-xs"
                >
                  {application.allowedRedirectUris.map((uri) => (
                    <li key={uri} className="break-all">
                      {uri}
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          </dl>
        )}
      </div>

      <AccessRulesCard
        key={JSON.stringify([
          application.allowedRoles,
          application.allowedGroups,
        ])}
        realmName={name}
        application={application}
        canWrite={canWrite}
        onSaved={saved}
      />
      {!editing && (
        <div className={card}>
          <h2 className="mb-1 text-lg font-semibold text-fg">
            {t('detail.headers')}
          </h2>
          <p className="mb-4 text-sm text-subtle">{t('detail.headersHint')}</p>
          <dl className="space-y-3 text-xs">
            <div>
              <dt className={dt}>{t('detail.header.user')}</dt>
              <dd className={`${dd} font-mono`}>
                <Ltr>{application.userHeader}</Ltr>
              </dd>
            </div>
            <div>
              <dt className={dt}>{t('detail.header.email')}</dt>
              <dd className={`${dd} font-mono`}>
                <Ltr>{application.emailHeader}</Ltr>
              </dd>
            </div>
            <div>
              <dt className={dt}>{t('detail.header.name')}</dt>
              <dd className={`${dd} font-mono`}>
                <Ltr>{application.nameHeader}</Ltr>
              </dd>
            </div>
            <div>
              <dt className={dt}>{t('detail.header.groups')}</dt>
              <dd className={`${dd} font-mono`}>
                <Ltr>{application.groupsHeader}</Ltr>
              </dd>
            </div>
          </dl>
        </div>
      )}
      <div className={card}>
        <h2 className="mb-4 text-lg font-semibold text-fg">
          {t('detail.actions')}
        </h2>
        <div className="flex flex-wrap gap-3">
          <Button
            variant="secondary"
            onClick={() => toggleEnabled.mutate()}
            disabled={!canWrite}
            loading={toggleEnabled.isPending}
          >
            {application.enabled ? t('detail.disable') : t('detail.enable')}
          </Button>
          <Button
            variant="secondary"
            onClick={() => setConfirm('revoke')}
            disabled={!canWrite || toggleEnabled.isPending}
          >
            {t('detail.revokeAll')}
          </Button>
          {canWrite && (
            <Button
              variant="danger"
              disabled={toggleEnabled.isPending}
              onClick={() => setConfirm('delete')}
            >
              {t('common:actions.delete')}
            </Button>
          )}
        </div>
      </div>
      {canWrite && (
        <ConfirmDialog
          isOpen={confirm !== null}
          title={t(
            confirm === 'revoke' ? 'detail.revokeAll' : 'common:actions.delete',
          )}
          message={
            confirm === 'revoke'
              ? t('detail.revokeConfirm', { name: application.name })
              : t('detail.deleteConfirm', {
                  name: application.name,
                  url: verifyUrl,
                })
          }
          onConfirm={() =>
            confirm === 'revoke' ? revoke.mutateAsync() : remove.mutateAsync()
          }
          onClose={() => setConfirm(null)}
        />
      )}
    </div>
  );
}
