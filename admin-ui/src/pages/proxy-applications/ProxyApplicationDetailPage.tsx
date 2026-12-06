import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import {
  getProxyApplication,
  updateProxyApplication,
  deleteProxyApplication,
  revokeProxyApplicationSessions,
} from '../../api/proxyApplications';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import AccessRulesCard from './AccessRulesCard';
import { Ltr } from '../../components/ui';
import { useT } from '../../i18n';

export default function ProxyApplicationDetailPage() {
  const canWrite = useCanWriteRealm();
  const { t, rich } = useT('proxy-applications');
  const { name, slug } = useParams<{ name: string; slug: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['proxy-application', name, slug],
    queryFn: () => getProxyApplication(name!, slug!),
    enabled: !!name && !!slug,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({
      queryKey: ['proxy-application', name, slug],
    });
    void queryClient.invalidateQueries({
      queryKey: ['proxy-applications', name],
    });
  };

  const toggleEnabled = useMutation({
    mutationFn: (enabled: boolean) =>
      updateProxyApplication(name!, slug!, { enabled }),
    onSuccess: invalidate,
    onError: (e) => setError(getErrorMessage(e, t('detail.updateFailed'))),
  });

  const revoke = useMutation({
    mutationFn: () => revokeProxyApplicationSessions(name!, slug!),
    onSuccess: ({ revoked }) =>
      setMessage(t('detail.revoked', { count: revoked })),
    onError: (e) => setError(getErrorMessage(e, t('detail.revokeFailed'))),
  });

  const remove = useMutation({
    mutationFn: () => deleteProxyApplication(name!, slug!),
    onSuccess: () => {
      invalidate();
      navigate(`/console/realms/${name}/proxy-applications`);
    },
    onError: (e) => setError(getErrorMessage(e, t('detail.deleteFailed'))),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">{t('detail.loading')}</div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        {t('detail.notFound')}
      </div>
    );
  }

  const { application, callbackUrl, callbackRegistered } = data;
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
          {application.enabled ? t('common:status.enabled') : t('common:status.disabled')}
        </span>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg"
        >
          {error}
        </div>
      )}
      {message && (
        <div
          role="status"
          className="rounded-md bg-success-soft p-4 text-sm text-success-fg"
        >
          {message}
        </div>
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
        <dl className="space-y-4">
          <div>
            <dt className={dt}>{t('detail.forwardAuth')}</dt>
            <dd className={`${dd} break-all font-mono text-xs`}>
              <Ltr>{verifyUrl}</Ltr>
            </dd>
            <p className="mt-1 text-xs text-subtle">
              {rich('detail.forwardAuthHint', { directive: <code>auth_request</code> })}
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
              {t('detail.hours', { count: Math.round(application.cookieTtl / 3600) })}
            </dd>
          </div>
          <div>
            <dt className={dt}>{t('detail.redirectUris')}</dt>
            <dd className={dd}>
              <ul dir="ltr" className="space-y-1 text-start font-mono text-xs">
                {application.allowedRedirectUris.map((uri) => (
                  <li key={uri} className="break-all">
                    {uri}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        </dl>
      </div>

      {/* Keyed on updatedAt: the form starts again from what was saved. */}
      <AccessRulesCard
        key={application.updatedAt}
        realmName={name!}
        application={application}
        canWrite={canWrite}
        onSaved={() => {
          setError(null);
          setMessage(t('detail.accessSaved'));
          invalidate();
        }}
        onError={(e) =>
          setError(getErrorMessage(e, t('detail.accessSaveFailed')))
        }
      />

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

      <div className={card}>
        <h2 className="mb-4 text-lg font-semibold text-fg">{t('detail.actions')}</h2>
        <div className="flex flex-wrap gap-3">
          <button
            onClick={() => toggleEnabled.mutate(!application.enabled)}
            disabled={!canWrite || toggleEnabled.isPending}
            className="rounded-md border border-line px-4 py-2 text-sm font-medium text-fg hover:bg-hover disabled:opacity-50"
          >
            {application.enabled ? t('detail.disable') : t('detail.enable')}
          </button>
          <button
            onClick={() => revoke.mutate()}
            disabled={!canWrite || revoke.isPending}
            className="rounded-md border border-line px-4 py-2 text-sm font-medium text-fg hover:bg-hover disabled:opacity-50"
          >
            {revoke.isPending ? t('detail.revoking') : t('detail.revokeAll')}
          </button>
          {canWrite && (
            <button
              onClick={() => {
                if (
                  window.confirm(
                    t('detail.deleteConfirm', { name: application.name, url: verifyUrl }),
                  )
                ) {
                  remove.mutate();
                }
              }}
              disabled={remove.isPending}
              className="rounded-md bg-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:opacity-80 disabled:opacity-50"
            >
              {t('common:actions.delete')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
