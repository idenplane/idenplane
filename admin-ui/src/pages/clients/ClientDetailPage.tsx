import { useState, type FormEvent } from 'react';
import { useParams, useNavigate, Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getClientById,
  type ClientSettings,
  updateClient,
  deleteClient,
  regenerateSecret,
  getServiceAccountUser,
} from '../../api/clients';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { getClientScopes } from '../../api/clientScopes';
import { useFormError } from './useFormError';
import ClientSessionFields from './ClientSessionFields';
import ClientScopeAssignments from './ClientScopeAssignments';
import CopyValue from './CopyValue';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { Alert, Button, Ltr, QueryState } from '../../components/ui';
import { useT } from '../../i18n';
import { redirectUriProblems, splitLines } from '../../utils/redirectUris';
import ClientAuthenticationPanel from './ClientAuthenticationPanel';
import TokenExchangePanel from './TokenExchangePanel';
import {
  SIGNING_ALGORITHMS,
  type PolicyEnforcementMode,
  type SigningAlgorithm,
} from '../../types';

export default function ClientDetailPage() {
  const { t } = useT('clients');
  const { name, id } = useParams<{ name: string; id: string }>();
  const query = useQuery({
    queryKey: ['client', name, id],
    queryFn: () => getClientById(name!, id!),
    enabled: !!name && !!id,
    meta: { feedback: 'local' },
  });
  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('common:errors.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {name && id && query.data && (
        <ClientDetails
          key={name + '/' + id}
          name={name}
          id={id}
          client={query.data}
        />
      )}
    </QueryState>
  );
}

function ClientDetails({
  name,
  id,
  client,
}: {
  name: string;
  id: string;
  client: ClientSettings;
}) {
  const { t, rich } = useT('clients');
  const canWrite = useCanWriteRealm();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const [showDelete, setShowDelete] = useState(false);
  const [showRegenerate, setShowRegenerate] = useState(false);
  const scopes = useQuery({
    queryKey: ['clientScopes', name],
    queryFn: () => getClientScopes(name),
    meta: { feedback: 'local' },
  });
  const allScopes = scopes.isSuccess ? scopes.data : undefined;
  const hasClientCredentials =
    client.grantTypes?.includes('client_credentials');
  const serviceQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['serviceAccount', name, id],
    queryFn: () => getServiceAccountUser(name, id),
    enabled: !!name && !!id && !!client.serviceAccountUserId,
  });

  const serviceAccount = serviceQuery.data;

  function initialForm() {
    return {
      postLogoutRedirectUris: (client.postLogoutRedirectUris ?? []).join('\n'),
      requiredAcr: client.requiredAcr ?? '',
      stepUpCacheDuration: String(client.stepUpCacheDuration ?? 900),
      name: client.name || '',
      description: client.description || '',
      redirectUris: (client.redirectUris || []).join('\n'),
      webOrigins: (client.webOrigins || []).join('\n'),
      grantTypes: (client.grantTypes || []).join(', '),
      requireConsent: client.requireConsent,
      requirePushedAuthorizationRequests:
        client.requirePushedAuthorizationRequests ?? false,
      requireSignedRequestObject: client.requireSignedRequestObject ?? false,
      requireDpopBoundTokens: client.requireDpopBoundTokens ?? false,
      enabled: client.enabled,
      backchannelLogoutUri: client.backchannelLogoutUri || '',
      backchannelLogoutSessionRequired:
        client.backchannelLogoutSessionRequired ?? true,
      idTokenSignedResponseAlg:
        client.idTokenSignedResponseAlg ?? ('' as const),
      accessTokenSignedResponseAlg:
        client.accessTokenSignedResponseAlg ?? ('' as const),
      allowInsecureWildcardRedirectUris:
        client.allowInsecureWildcardRedirectUris ?? false,
      resourceIdentifier: client.resourceIdentifier || '',
      apiScopes: client.apiScopes ?? [],
      requireApiScope: client.requireApiScope ?? false,
      baseUrl: client.baseUrl || '',
      policyEnforcementMode: client.policyEnforcementMode ?? 'DISABLED',
    };
  }
  // Other panels also save this client. Keep only edited fields across a refetch.
  const [draft, setForm] = useState<Partial<ReturnType<typeof initialForm>>>(
    {},
  );
  const form = { ...initialForm(), ...draft };
  const logoutProblems = redirectUriProblems(
    splitLines(form.postLogoutRedirectUris),
    form.allowInsecureWildcardRedirectUris,
  );
  const scopeState = (
    <QueryState
      query={scopes}
      loading={t('common:status.loading')}
      failed={t('detail.resourceServer.scopesFailed')}
      empty={
        scopes.data?.length === 0 && (
          <p className="text-sm text-subtle">{t('detail.scopes.empty')}</p>
        )
      }
    />
  );

  // Wildcards are accepted only while the client keeps the legacy opt-in.
  const redirectProblems = redirectUriProblems(
    splitLines(form.redirectUris),
    form.allowInsecureWildcardRedirectUris,
  );

  const resourceIdentifier = form.resourceIdentifier.trim() || null;
  const apiScopes = resourceIdentifier ? form.apiScopes : [];
  const savedApiScopes = new Set(client.apiScopes);
  const apiScopesChanged =
    apiScopes.length !== savedApiScopes.size ||
    apiScopes.some((scope) => !savedApiScopes.has(scope));
  const requireApiScope = !!resourceIdentifier && form.requireApiScope;
  const missingApiScope = requireApiScope && apiScopes.length === 0;

  const updateMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      updateClient(name, id, {
        name: form.name,
        description: form.description,
        redirectUris: splitLines(form.redirectUris),
        ...(draft.postLogoutRedirectUris !== undefined
          ? { postLogoutRedirectUris: splitLines(draft.postLogoutRedirectUris) }
          : {}),
        ...(draft.requiredAcr !== undefined
          ? { requiredAcr: draft.requiredAcr || null }
          : {}),
        ...(draft.stepUpCacheDuration !== undefined
          ? { stepUpCacheDuration: Number(draft.stepUpCacheDuration) }
          : {}),
        // Only sent for a client that has the legacy opt-in, so that an
        // administrator can turn it off; it is never turned on from here.
        ...(client.allowInsecureWildcardRedirectUris
          ? {
              allowInsecureWildcardRedirectUris:
                form.allowInsecureWildcardRedirectUris,
            }
          : {}),
        webOrigins: form.webOrigins
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        grantTypes: form.grantTypes
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        requireConsent: form.requireConsent,
        requirePushedAuthorizationRequests:
          form.requirePushedAuthorizationRequests,
        ...((client.requireSignedRequestObject ?? false) !==
        form.requireSignedRequestObject
          ? { requireSignedRequestObject: form.requireSignedRequestObject }
          : {}),
        requireDpopBoundTokens: form.requireDpopBoundTokens,
        enabled: form.enabled,
        backchannelLogoutUri: form.backchannelLogoutUri || null,
        backchannelLogoutSessionRequired: form.backchannelLogoutSessionRequired,
        // Sent only when changed (the server refuses an algorithm the realm
        // has no key for); empty means the realm default (null).
        ...((client.idTokenSignedResponseAlg ?? '') !==
        form.idTokenSignedResponseAlg
          ? { idTokenSignedResponseAlg: form.idTokenSignedResponseAlg || null }
          : {}),
        ...((client.accessTokenSignedResponseAlg ?? '') !==
        form.accessTokenSignedResponseAlg
          ? {
              accessTokenSignedResponseAlg:
                form.accessTokenSignedResponseAlg || null,
            }
          : {}),
        // Empty clears it: the client is then no longer a resource server.
        resourceIdentifier,
        ...(apiScopesChanged ? { apiScopes } : {}),
        ...(requireApiScope !== (client.requireApiScope ?? false)
          ? { requireApiScope }
          : {}),
        baseUrl: form.baseUrl.trim() || null,
        policyEnforcementMode: form.policyEnforcementMode,
      }),
    onSuccess: (updated) => {
      notify('success', ['clients', 'detail.saved']);
      queryClient.setQueryData(['client', name, id], updated);
      setForm({});
      queryClient.invalidateQueries({ queryKey: ['client', name, id] });
      queryClient.invalidateQueries({ queryKey: ['clients', name] });
    },
  });

  const feedback = useFormError(updateMutation.error);
  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteClient(name, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clients', name] });
      notify('success', ['clients', 'detail.deleted']);
      navigate(`/console/realms/${name}/clients`);
    },
  });

  const regenerateMutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => regenerateSecret(name, id),
  });
  const newSecret = regenerateMutation.data?.clientSecret;
  const cannotSave =
    !canWrite ||
    missingApiScope ||
    redirectProblems.length > 0 ||
    logoutProblems.length > 0;
  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!cannotSave) updateMutation.mutate();
  }

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">
            <Ltr>{client.clientId}</Ltr>
          </h1>
          <p className="mt-1 text-sm text-subtle">
            {client.name || t('detail.noDisplayName')} &middot;{' '}
            <span
              className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                client.clientType === 'CONFIDENTIAL'
                  ? 'bg-purple-100 text-purple-700'
                  : 'bg-info-soft text-info-fg'
              }`}
            >
              {client.clientType === 'CONFIDENTIAL'
                ? t('clientType.confidential')
                : client.clientType === 'PUBLIC'
                  ? t('clientType.public')
                  : client.clientType}
            </span>
            {client.dynamicallyRegistered && (
              <>
                {' '}
                <span
                  title={t('detail.dynamicallyRegisteredHint')}
                  className="inline-flex rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-fg"
                >
                  {t('detail.dynamicallyRegistered')}
                </span>
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Link
            to={`/console/realms/${name}/clients/${id}/roles`}
            className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('detail.clientRoles')}
          </Link>
          {canWrite && (
            <button
              onClick={() => setShowDelete(true)}
              className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
            >
              {t('detail.delete')}
            </button>
          )}
        </div>
      </div>

      {/* Settings form */}
      <form
        id={feedback.formId}
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <h2 className="text-lg font-semibold text-fg">
          {t('detail.settings.title')}
        </h2>
        <fieldset
          className="space-y-6"
          disabled={!canWrite || updateMutation.isPending}
        >
          <div>
            <label
              htmlFor="field-client-clientId"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('detail.settings.clientId')}
            </label>
            <input
              id="field-client-clientId"
              type="text"
              dir="ltr"
              value={client.clientId}
              disabled
              className="w-full rounded-md border border-line bg-sunken px-3 py-2 text-sm text-subtle"
            />
          </div>

          <div>
            <label
              htmlFor="field-client-clientType"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('detail.settings.clientType')}
            </label>
            <input
              id="field-client-clientType"
              type="text"
              value={
                client.clientType === 'CONFIDENTIAL'
                  ? t('clientType.confidential')
                  : client.clientType === 'PUBLIC'
                    ? t('clientType.public')
                    : client.clientType
              }
              disabled
              className="w-full rounded-md border border-line bg-sunken px-3 py-2 text-sm text-subtle"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="field-client-name"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('detail.settings.name')}
              </label>
              <input
                id="field-client-name"
                {...feedback.field('name')}
                type="text"
                value={form.name}
                onChange={(e) => setForm({ ...draft, name: e.target.value })}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="field-client-description"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('detail.settings.description')}
              </label>
              <input
                id="field-client-description"
                {...feedback.field('description')}
                type="text"
                value={form.description}
                onChange={(e) =>
                  setForm({ ...draft, description: e.target.value })
                }
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="field-client-redirectUris"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('detail.settings.redirectUris')}
            </label>
            <textarea
              id="field-client-redirectUris"
              value={form.redirectUris}
              onChange={(e) =>
                setForm({ ...draft, redirectUris: e.target.value })
              }
              rows={3}
              dir="ltr"
              aria-invalid={redirectProblems.length > 0}
              {...feedback.field('redirectUris')}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm font-mono shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p className="mt-1 text-xs text-subtle">
              {rich('detail.settings.redirectUrisHint', {
                loopback: <code>http://127.0.0.1/callback</code>,
              })}
            </p>
            {client.allowInsecureWildcardRedirectUris && (
              <Alert
                variant="warning"
                title={t('detail.settings.wildcard.title')}
                className="mt-2"
                data-testid="wildcard-opt-in-warning"
              >
                <p>
                  {rich('detail.settings.wildcard.body', {
                    wildcard: <code>/*</code>,
                  })}
                </p>
                <label className="mt-2 flex items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    checked={form.allowInsecureWildcardRedirectUris}
                    onChange={(e) =>
                      setForm({
                        ...draft,
                        allowInsecureWildcardRedirectUris: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                  />
                  {t('detail.settings.wildcard.allow')}
                </label>
              </Alert>
            )}
            {redirectProblems.length > 0 && (
              <ul
                role="alert"
                data-testid="redirect-uri-problems"
                className="mt-2 space-y-1 rounded-md bg-danger-soft p-3 text-sm text-danger-fg"
              >
                {redirectProblems.map((p) => (
                  <li key={`${p.reason}:${p.uri}`}>
                    {rich(`redirectUris.${p.reason}`, {
                      uri: <Ltr>{p.uri}</Ltr>,
                    })}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <ClientSessionFields
            value={form}
            storedAcr={client.requiredAcr}
            storedDuration={client.stepUpCacheDuration}
            onChange={(patch) => setForm({ ...draft, ...patch })}
            problems={logoutProblems}
            field={feedback.field}
          />
          <div>
            <label
              htmlFor="field-client-webOrigins"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('detail.settings.webOrigins')}
            </label>
            <textarea
              id="field-client-webOrigins"
              {...feedback.field('webOrigins')}
              value={form.webOrigins}
              onChange={(e) =>
                setForm({ ...draft, webOrigins: e.target.value })
              }
              rows={2}
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm font-mono shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="field-client-grantTypes"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('detail.settings.grantTypes')}
            </label>
            <input
              id="field-client-grantTypes"
              {...feedback.field('grantTypes')}
              type="text"
              dir="ltr"
              value={form.grantTypes}
              onChange={(e) =>
                setForm({ ...draft, grantTypes: e.target.value })
              }
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="requireConsent"
                {...feedback.field('requireConsent')}
                checked={form.requireConsent}
                onChange={(e) =>
                  setForm({ ...draft, requireConsent: e.target.checked })
                }
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label
                htmlFor="requireConsent"
                className="text-sm font-medium text-muted"
              >
                {t('detail.settings.requireConsent')}
              </label>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="requirePushedAuthorizationRequests"
                {...feedback.field('requirePushedAuthorizationRequests')}
                checked={form.requirePushedAuthorizationRequests}
                onChange={(e) =>
                  setForm({
                    ...draft,
                    requirePushedAuthorizationRequests: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label
                htmlFor="requirePushedAuthorizationRequests"
                className="text-sm font-medium text-muted"
                title={t('detail.settings.requireParHint')}
              >
                {t('detail.settings.requirePar')}
              </label>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="requireSignedRequestObject"
                {...feedback.field('requireSignedRequestObject')}
                checked={form.requireSignedRequestObject}
                onChange={(e) =>
                  setForm({
                    ...draft,
                    requireSignedRequestObject: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label
                htmlFor="requireSignedRequestObject"
                className="text-sm font-medium text-muted"
                title={t('detail.settings.requireSignedRequestObjectHint')}
              >
                {t('detail.settings.requireSignedRequestObject')}
              </label>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="enabled"
                {...feedback.field('enabled')}
                checked={form.enabled}
                onChange={(e) =>
                  setForm({ ...draft, enabled: e.target.checked })
                }
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label
                htmlFor="enabled"
                className="text-sm font-medium text-muted"
              >
                {t('detail.settings.enabled')}
              </label>
            </div>
          </div>

          <div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="requireDpopBoundTokens"
                checked={form.requireDpopBoundTokens}
                onChange={(e) =>
                  setForm({
                    ...draft,
                    requireDpopBoundTokens: e.target.checked,
                  })
                }
                aria-describedby="requireDpopBoundTokens-help"
                {...feedback.field('requireDpopBoundTokens')}
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label
                htmlFor="requireDpopBoundTokens"
                className="text-sm font-medium text-muted"
              >
                {t('detail.settings.requireDpop')}
              </label>
            </div>
            <p
              id="requireDpopBoundTokens-help"
              className="mt-1 text-xs text-muted"
            >
              {t('detail.settings.requireDpopHint')}
            </p>
          </div>

          <div>
            <label
              htmlFor="field-client-baseUrl"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('detail.settings.homeUrl')}
            </label>
            <input
              id="field-client-baseUrl"
              {...feedback.field('baseUrl')}
              type="url"
              dir="ltr"
              value={form.baseUrl}
              onChange={(e) => setForm({ ...draft, baseUrl: e.target.value })}
              placeholder="https://app.example.com"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p className="mt-1 text-xs text-subtle">
              {t('detail.settings.homeUrlHint')}
            </p>
          </div>

          <div className="border-t border-line pt-4">
            <h3 className="mb-3 text-sm font-semibold text-fg">
              {t('detail.resourceServer.title')}
            </h3>
            <div>
              <label
                htmlFor="field-client-resourceIdentifier"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('detail.resourceServer.identifier')}
              </label>
              <input
                id="field-client-resourceIdentifier"
                {...feedback.field('resourceIdentifier')}
                type="url"
                dir="ltr"
                value={form.resourceIdentifier}
                onChange={(e) =>
                  setForm({ ...draft, resourceIdentifier: e.target.value })
                }
                placeholder="https://api.example.com"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              <p className="mt-1 text-xs text-subtle">
                {rich('detail.resourceServer.identifierHint', {
                  param: <code>resource</code>,
                })}
              </p>
            </div>
            {resourceIdentifier ? (
              <div className="mt-4 space-y-3">
                <div>
                  <label
                    htmlFor="field-client-apiScopes"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('detail.resourceServer.apiScopes')}
                  </label>
                  <select
                    id="field-client-apiScopes"
                    multiple
                    dir="ltr"
                    disabled={!canWrite || !allScopes}
                    value={form.apiScopes}
                    onChange={(e) =>
                      setForm({
                        ...draft,
                        apiScopes: Array.from(
                          e.target.selectedOptions,
                          (option) => option.value,
                        ),
                      })
                    }
                    aria-describedby={
                      missingApiScope
                        ? 'apiScopes-help apiScopes-error'
                        : 'apiScopes-help'
                    }
                    aria-invalid={missingApiScope}
                    {...feedback.field('apiScopes')}
                    className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-fg shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  >
                    {(
                      allScopes?.map((scope) => scope.name) ?? form.apiScopes
                    ).map((scope) => (
                      <option key={scope} value={scope}>
                        {scope}
                      </option>
                    ))}
                  </select>
                  <p id="apiScopes-help" className="mt-1 text-xs text-subtle">
                    {t('detail.resourceServer.apiScopesHint')}
                  </p>
                  {scopeState}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <input
                      id="requireApiScope"
                      type="checkbox"
                      checked={form.requireApiScope}
                      disabled={!canWrite}
                      onChange={(e) =>
                        setForm({ ...draft, requireApiScope: e.target.checked })
                      }
                      aria-describedby="requireApiScope-help"
                      {...feedback.field('requireApiScope')}
                      className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                    />
                    <label
                      htmlFor="requireApiScope"
                      className="text-sm font-medium text-muted"
                    >
                      {t('detail.resourceServer.requireApiScope')}
                    </label>
                  </div>
                  <p
                    id="requireApiScope-help"
                    className="mt-1 text-xs text-subtle"
                  >
                    {t('detail.resourceServer.requireApiScopeHint')}
                  </p>
                  {missingApiScope && (
                    <p
                      id="apiScopes-error"
                      role="alert"
                      className="mt-1 text-sm text-danger-fg"
                    >
                      {t('detail.resourceServer.scopeRequired')}
                    </p>
                  )}
                </div>
              </div>
            ) : client.apiScopes?.length || client.requireApiScope ? (
              <p role="alert" className="mt-2 text-sm text-danger-fg">
                {t('detail.resourceServer.clearing')}
              </p>
            ) : null}
          </div>

          <div className="border-t border-line pt-4">
            <h3 className="mb-3 text-sm font-semibold text-fg">
              {t('detail.policies.title')}
            </h3>
            <div>
              <label
                htmlFor="field-client-policyEnforcementMode"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('detail.policies.mode')}
              </label>
              <select
                id="field-client-policyEnforcementMode"
                {...feedback.field('policyEnforcementMode')}
                value={form.policyEnforcementMode}
                onChange={(e) =>
                  setForm({
                    ...draft,
                    policyEnforcementMode: e.target
                      .value as PolicyEnforcementMode,
                  })
                }
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="DISABLED">
                  {t('detail.policies.modes.disabled')}
                </option>
                <option value="PERMISSIVE">
                  {t('detail.policies.modes.permissive')}
                </option>
                <option value="ENFORCING">
                  {t('detail.policies.modes.enforcing')}
                </option>
              </select>
              <p className="mt-1 text-xs text-subtle">
                {rich('detail.policies.hint', {
                  action: <code>token</code>,
                  error: <code>access_denied</code>,
                })}
              </p>
            </div>
          </div>

          <div className="border-t border-line pt-4">
            <h3 className="mb-3 text-sm font-semibold text-fg">
              {t('detail.signing.title')}
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {(
                [
                  ['idTokenSignedResponseAlg', 'detail.signing.idToken'],
                  [
                    'accessTokenSignedResponseAlg',
                    'detail.signing.accessToken',
                  ],
                ] as const
              ).map(([field, label]) => (
                <div key={field}>
                  <label
                    htmlFor={`field-client-${field}`}
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t(label)}
                  </label>
                  <select
                    id={`field-client-${field}`}
                    {...feedback.field(field)}
                    value={form[field]}
                    onChange={(e) =>
                      setForm({
                        ...draft,
                        [field]: e.target.value as SigningAlgorithm | '',
                      })
                    }
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  >
                    <option value="">{t('detail.signing.realmDefault')}</option>
                    {SIGNING_ALGORITHMS.map((alg) => (
                      <option key={alg} value={alg}>
                        {alg}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
            <p className="mt-1 text-xs text-subtle">
              {rich('detail.signing.hint', {
                param: <code>id_token_signed_response_alg</code>,
              })}
            </p>
          </div>

          <div className="border-t border-line pt-4">
            <h3 className="mb-3 text-sm font-semibold text-fg">
              {t('detail.backchannel.title')}
            </h3>
            <div>
              <label
                htmlFor="field-client-backchannelLogoutUri"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('detail.backchannel.uri')}
              </label>
              <input
                id="field-client-backchannelLogoutUri"
                {...feedback.field('backchannelLogoutUri')}
                type="url"
                dir="ltr"
                value={form.backchannelLogoutUri}
                onChange={(e) =>
                  setForm({ ...draft, backchannelLogoutUri: e.target.value })
                }
                placeholder="https://example.com/backchannel-logout"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              <p className="mt-1 text-xs text-subtle">
                {t('detail.backchannel.uriHint')}
              </p>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <input
                type="checkbox"
                id="backchannelLogoutSessionRequired"
                {...feedback.field('backchannelLogoutSessionRequired')}
                checked={form.backchannelLogoutSessionRequired}
                onChange={(e) =>
                  setForm({
                    ...draft,
                    backchannelLogoutSessionRequired: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label
                htmlFor="backchannelLogoutSessionRequired"
                className="text-sm font-medium text-muted"
              >
                {t('detail.backchannel.sessionRequired')}
              </label>
            </div>
          </div>
        </fieldset>
        {feedback.error && (
          <Alert id={feedback.id} title={t('detail.saveFailed')}>
            {feedback.error.message}
          </Alert>
        )}
        {!canWrite && (
          <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <Button
            type="submit"
            disabled={cannotSave}
            loading={updateMutation.isPending}
          >
            {t('common:actions.saveChanges')}
          </Button>
        </div>
      </form>

      {/* Credentials section (only for CONFIDENTIAL) */}
      {client.clientType === 'CONFIDENTIAL' && (
        <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-fg">
            {t('detail.credentials.title')}
          </h2>
          <p className="text-sm text-muted">
            {t('detail.credentials.description')}
          </p>

          {newSecret && (
            <div className="rounded-md border border-success-soft bg-success-soft p-4">
              <p
                role="status"
                className="mb-2 text-sm font-medium text-success-fg"
              >
                {t('detail.credentials.newSecret')}
              </p>
              <div className="flex items-center gap-2">
                <code
                  dir="ltr"
                  className="min-w-0 break-all flex-1 rounded-md border border-success-soft bg-surface px-3 py-2 text-sm font-mono text-fg"
                >
                  {newSecret}
                </code>
                <CopyValue value={newSecret} />
              </div>
              <Button variant="ghost" onClick={regenerateMutation.reset}>
                {t('common:actions.dismiss')}
              </Button>
            </div>
          )}
          <Button
            variant="danger"
            disabled={!canWrite || !!newSecret}
            onClick={() => setShowRegenerate(true)}
          >
            {t('detail.credentials.regenerate')}
          </Button>
          <ConfirmDialog
            isOpen={showRegenerate}
            title={t('detail.credentials.regenerate')}
            message={t('detail.credentials.confirm', {
              client: client.clientId,
            })}
            onConfirm={() => regenerateMutation.mutateAsync()}
            onClose={() => setShowRegenerate(false)}
          />
        </div>
      )}

      {!client.nhiIdentityId && (
        <ClientAuthenticationPanel
          key={client.updatedAt}
          realm={name}
          client={client}
          canWrite={canWrite}
        />
      )}

      {!client.nhiIdentityId && (
        <TokenExchangePanel
          key={`token-exchange-${client.updatedAt}`}
          realm={name}
          client={client}
          canWrite={canWrite}
        />
      )}

      {!resourceIdentifier && scopeState}
      <ClientScopeAssignments
        realm={name}
        id={id}
        canWrite={canWrite}
        scopes={allScopes}
      />

      {/* Service Account (only when client_credentials grant) */}
      {hasClientCredentials && (
        <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-fg">
            {t('detail.serviceAccount.title')}
          </h2>
          <p className="text-sm text-muted">
            {rich('detail.serviceAccount.description', {
              grant: <code>client_credentials</code>,
            })}
          </p>
          {client.serviceAccountUserId ? (
            <QueryState
              query={serviceQuery}
              loading={t('common:status.loading')}
              failed={t('common:errors.loadFailed')}
              notFound={t('detail.serviceAccount.notFound')}
            >
              {serviceAccount && (
                <div className="flex items-center gap-4">
                  <div>
                    <p className="text-sm font-medium text-fg">
                      <Ltr>{serviceAccount.username}</Ltr>
                    </p>
                    <p className="text-xs text-subtle">
                      {rich('detail.serviceAccount.id', {
                        id: <Ltr>{serviceAccount.id}</Ltr>,
                      })}
                    </p>
                  </div>
                  <Link
                    to={`/console/realms/${name}/users/${serviceAccount.id}`}
                    className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-hover"
                  >
                    {t('detail.serviceAccount.manageRoles')}
                  </Link>
                </div>
              )}
            </QueryState>
          ) : (
            <p className="text-sm text-subtle">
              {t('detail.serviceAccount.notFound')}
            </p>
          )}
        </div>
      )}

      <ConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteDialog.title')}
        message={rich('detail.deleteDialog.message', {
          clientId: <Ltr>{client.clientId}</Ltr>,
        })}

        onConfirm={() => deleteMutation.mutateAsync()}
        onClose={() => setShowDelete(false)}
      />
    </div>
  );
}
