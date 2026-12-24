import { useState, type FormEvent } from 'react';
import { useParams, useNavigate, Link } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getClientById,
  updateClient,
  deleteClient,
  regenerateSecret,
  getServiceAccountUser,
} from '../../api/clients';
import {
  getClientDefaultScopes,
  getClientOptionalScopes,
  getClientScopes,
  assignClientDefaultScope,
  removeClientDefaultScope,
  assignClientOptionalScope,
  removeClientOptionalScope,
} from '../../api/clientScopes';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { Alert, Ltr } from '../../components/ui';
import { useT } from '../../i18n';
import { redirectUriProblems, splitLines } from '../../utils/redirectUris';
import ClientAuthenticationPanel from './ClientAuthenticationPanel';
import TokenExchangePanel from './TokenExchangePanel';
import {
  SIGNING_ALGORITHMS,
  type PolicyEnforcementMode,
  type SigningAlgorithm,
} from '../../types';

/** The server's explanation of a refused update, if it gave one. */
function serverMessage(err: unknown): string | null {
  const m = (err as { response?: { data?: { message?: string | string[] } } })
    ?.response?.data?.message;
  if (!m) return null;
  return Array.isArray(m) ? m.join(', ') : m;
}

export default function ClientDetailPage() {
  const { t, rich } = useT('clients');
  const canWrite = useCanWriteRealm();
  const { name, id } = useParams<{ name: string; id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showDelete, setShowDelete] = useState(false);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [selectedDefaultScope, setSelectedDefaultScope] = useState('');
  const [selectedOptionalScope, setSelectedOptionalScope] = useState('');

  const { data: client, isLoading } = useQuery({
    queryKey: ['client', name, id],
    queryFn: () => getClientById(name!, id!),
    enabled: !!name && !!id,
  });

  const { data: allScopes, isError: scopesFailed, refetch: reloadScopes } = useQuery({
    queryKey: ['clientScopes', name],
    queryFn: () => getClientScopes(name!),
    enabled: !!name,
  });

  const { data: defaultScopes, refetch: refetchDefaults } = useQuery({
    queryKey: ['clientDefaultScopes', name, id],
    queryFn: () => getClientDefaultScopes(name!, id!),
    enabled: !!name && !!id,
  });

  const { data: optionalScopes, refetch: refetchOptionals } = useQuery({
    queryKey: ['clientOptionalScopes', name, id],
    queryFn: () => getClientOptionalScopes(name!, id!),
    enabled: !!name && !!id,
  });

  const hasClientCredentials =
    client?.grantTypes?.includes('client_credentials');

  const { data: serviceAccount } = useQuery({
    queryKey: ['serviceAccount', name, id],
    queryFn: () => getServiceAccountUser(name!, id!),
    enabled: !!name && !!id && !!client?.serviceAccountUserId,
  });

  const [form, setForm] = useState({
    name: '',
    description: '',
    redirectUris: '',
    webOrigins: '',
    grantTypes: '',
    requireConsent: false,
    requirePushedAuthorizationRequests: false,
    requireSignedRequestObject: false,
    requireDpopBoundTokens: false,
    enabled: true,
    backchannelLogoutUri: '',
    backchannelLogoutSessionRequired: true,
    idTokenSignedResponseAlg: '' as SigningAlgorithm | '',
    accessTokenSignedResponseAlg: '' as SigningAlgorithm | '',
    allowInsecureWildcardRedirectUris: false,
    resourceIdentifier: '',
    apiScopes: [] as string[],
    requireApiScope: false,
    baseUrl: '',
    policyEnforcementMode: 'DISABLED' as PolicyEnforcementMode,
  });

  // Seed the editable form from fetched data when the loaded client changes.
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededClient, setSeededClient] = useState<typeof client>();
  if (client && client !== seededClient) {
    setSeededClient(client);
    setForm({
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
      idTokenSignedResponseAlg: client.idTokenSignedResponseAlg ?? '',
      accessTokenSignedResponseAlg: client.accessTokenSignedResponseAlg ?? '',
      allowInsecureWildcardRedirectUris:
        client.allowInsecureWildcardRedirectUris ?? false,
      resourceIdentifier: client.resourceIdentifier || '',
      apiScopes: client.apiScopes ?? [],
      requireApiScope: client.requireApiScope ?? false,
      baseUrl: client.baseUrl || '',
      policyEnforcementMode: client.policyEnforcementMode ?? 'DISABLED',
    });
  }

  // Wildcards are accepted only while the client keeps the legacy opt-in.
  const redirectProblems = redirectUriProblems(
    splitLines(form.redirectUris),
    form.allowInsecureWildcardRedirectUris,
  );

  const resourceIdentifier = form.resourceIdentifier.trim() || null;
  const apiScopes = resourceIdentifier ? form.apiScopes : [];
  const savedApiScopes = new Set(client?.apiScopes);
  const apiScopesChanged =
    apiScopes.length !== savedApiScopes.size || apiScopes.some((scope) => !savedApiScopes.has(scope));
  const requireApiScope = !!resourceIdentifier && form.requireApiScope;
  const missingApiScope = requireApiScope && apiScopes.length === 0;

  const updateMutation = useMutation({
    mutationFn: () =>
      updateClient(name!, id!, {
        name: form.name,
        description: form.description,
        redirectUris: splitLines(form.redirectUris),
        // Only sent for a client that has the legacy opt-in, so that an
        // administrator can turn it off; it is never turned on from here.
        ...(client?.allowInsecureWildcardRedirectUris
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
        ...((client?.requireSignedRequestObject ?? false) !==
        form.requireSignedRequestObject
          ? { requireSignedRequestObject: form.requireSignedRequestObject }
          : {}),
        requireDpopBoundTokens: form.requireDpopBoundTokens,
        enabled: form.enabled,
        backchannelLogoutUri: form.backchannelLogoutUri || null,
        backchannelLogoutSessionRequired: form.backchannelLogoutSessionRequired,
        // Sent only when changed (the server refuses an algorithm the realm
        // has no key for); empty means the realm default (null).
        ...((client?.idTokenSignedResponseAlg ?? '') !== form.idTokenSignedResponseAlg
          ? { idTokenSignedResponseAlg: form.idTokenSignedResponseAlg || null }
          : {}),
        ...((client?.accessTokenSignedResponseAlg ?? '') !== form.accessTokenSignedResponseAlg
          ? { accessTokenSignedResponseAlg: form.accessTokenSignedResponseAlg || null }
          : {}),
        // Empty clears it: the client is then no longer a resource server.
        resourceIdentifier,
        ...(apiScopesChanged ? { apiScopes } : {}),
        ...(requireApiScope !== (client?.requireApiScope ?? false)
          ? { requireApiScope }
          : {}),
        baseUrl: form.baseUrl.trim() || null,
        policyEnforcementMode: form.policyEnforcementMode,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['client', name, id] });
      queryClient.invalidateQueries({ queryKey: ['clients', name] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteClient(name!, id!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clients', name] });
      navigate(`/console/realms/${name}/clients`);
    },
  });

  const regenerateMutation = useMutation({
    mutationFn: () => regenerateSecret(name!, id!),
    onSuccess: (data) => {
      setNewSecret(data.clientSecret);
    },
  });

  const addDefaultScopeMutation = useMutation({
    mutationFn: (scopeId: string) =>
      assignClientDefaultScope(name!, id!, scopeId),
    onSuccess: () => {
      refetchDefaults();
      setSelectedDefaultScope('');
    },
  });

  const removeDefaultScopeMutation = useMutation({
    mutationFn: (scopeId: string) =>
      removeClientDefaultScope(name!, id!, scopeId),
    onSuccess: () => refetchDefaults(),
  });

  const addOptionalScopeMutation = useMutation({
    mutationFn: (scopeId: string) =>
      assignClientOptionalScope(name!, id!, scopeId),
    onSuccess: () => {
      refetchOptionals();
      setSelectedOptionalScope('');
    },
  });

  const removeOptionalScopeMutation = useMutation({
    mutationFn: (scopeId: string) =>
      removeClientOptionalScope(name!, id!, scopeId),
    onSuccess: () => refetchOptionals(),
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (redirectProblems.length > 0 || missingApiScope) return;
    updateMutation.mutate();
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">{t('detail.loading')}</div>
      </div>
    );
  }

  if (!client) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        {t('detail.notFound')}
      </div>
    );
  }

  const assignedDefaultIds = new Set(defaultScopes?.map((s) => s.id) ?? []);
  const assignedOptionalIds = new Set(optionalScopes?.map((s) => s.id) ?? []);
  const assignedAll = new Set([...assignedDefaultIds, ...assignedOptionalIds]);
  const availableForDefault =
    allScopes?.filter((s) => !assignedAll.has(s.id)) ?? [];
  const availableForOptional =
    allScopes?.filter((s) => !assignedAll.has(s.id)) ?? [];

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
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <h2 className="text-lg font-semibold text-fg">{t('detail.settings.title')}</h2>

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
              type="text"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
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
              type="text"
              value={form.description}
              onChange={(e) =>
                setForm({ ...form, description: e.target.value })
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
            onChange={(e) => setForm({ ...form, redirectUris: e.target.value })}
            rows={3}
            dir="ltr"
            aria-invalid={redirectProblems.length > 0}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm font-mono shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {rich('detail.settings.redirectUrisHint', {
              loopback: <code>http://127.0.0.1/callback</code>,
            })}
          </p>
          {client?.allowInsecureWildcardRedirectUris && (
            <Alert
              variant="warning"
              title={t('detail.settings.wildcard.title')}
              className="mt-2"
              data-testid="wildcard-opt-in-warning"
            >
              <p>
                {rich('detail.settings.wildcard.body', { wildcard: <code>/*</code> })}
              </p>
              <label className="mt-2 flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={form.allowInsecureWildcardRedirectUris}
                  onChange={(e) =>
                    setForm({
                      ...form,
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
                  {rich(`redirectUris.${p.reason}`, { uri: <Ltr>{p.uri}</Ltr> })}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <label
            htmlFor="field-client-webOrigins"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('detail.settings.webOrigins')}
          </label>
          <textarea
            id="field-client-webOrigins"
            value={form.webOrigins}
            onChange={(e) => setForm({ ...form, webOrigins: e.target.value })}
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
            type="text"
            dir="ltr"
            value={form.grantTypes}
            onChange={(e) => setForm({ ...form, grantTypes: e.target.value })}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="requireConsent"
              checked={form.requireConsent}
              onChange={(e) =>
                setForm({ ...form, requireConsent: e.target.checked })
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
              checked={form.requirePushedAuthorizationRequests}
              onChange={(e) =>
                setForm({
                  ...form,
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
              checked={form.requireSignedRequestObject}
              onChange={(e) =>
                setForm({
                  ...form,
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
              checked={form.enabled}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label htmlFor="enabled" className="text-sm font-medium text-muted">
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
                setForm({ ...form, requireDpopBoundTokens: e.target.checked })
              }
              aria-describedby="requireDpopBoundTokens-help"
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
            type="url"
            dir="ltr"
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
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
              type="url"
              dir="ltr"
              value={form.resourceIdentifier}
              onChange={(e) =>
                setForm({ ...form, resourceIdentifier: e.target.value })
              }
              placeholder="https://api.example.com"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p className="mt-1 text-xs text-subtle">
              {rich('detail.resourceServer.identifierHint', { param: <code>resource</code> })}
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
                  disabled={!canWrite || !allScopes || scopesFailed}
                  value={form.apiScopes}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      apiScopes: Array.from(e.target.selectedOptions, (option) => option.value),
                    })
                  }
                  aria-describedby={missingApiScope ? 'apiScopes-help apiScopes-error' : 'apiScopes-help'}
                  aria-invalid={missingApiScope}
                  className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-fg shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  {(allScopes?.map((scope) => scope.name) ?? form.apiScopes).map((scope) => (
                    <option key={scope} value={scope}>{scope}</option>
                  ))}
                </select>
                <p id="apiScopes-help" className="mt-1 text-xs text-subtle">
                  {t('detail.resourceServer.apiScopesHint')}
                </p>
                {scopesFailed && (
                  <div role="alert" className="mt-1 text-sm text-danger-fg">
                    {t('detail.resourceServer.scopesFailed')}{' '}
                    <button type="button" className="underline" onClick={() => void reloadScopes()}>
                      {t('common:actions.retry')}
                    </button>
                  </div>
                )}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <input
                    id="requireApiScope"
                    type="checkbox"
                    checked={form.requireApiScope}
                    disabled={!canWrite}
                    onChange={(e) => setForm({ ...form, requireApiScope: e.target.checked })}
                    aria-describedby="requireApiScope-help"
                    className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                  />
                  <label htmlFor="requireApiScope" className="text-sm font-medium text-muted">
                    {t('detail.resourceServer.requireApiScope')}
                  </label>
                </div>
                <p id="requireApiScope-help" className="mt-1 text-xs text-subtle">
                  {t('detail.resourceServer.requireApiScopeHint')}
                </p>
                {missingApiScope && (
                  <p id="apiScopes-error" role="alert" className="mt-1 text-sm text-danger-fg">
                    {t('detail.resourceServer.scopeRequired')}
                  </p>
                )}
              </div>
            </div>
          ) : (client.apiScopes?.length || client.requireApiScope) ? (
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
              value={form.policyEnforcementMode}
              onChange={(e) =>
                setForm({
                  ...form,
                  policyEnforcementMode: e.target
                    .value as PolicyEnforcementMode,
                })
              }
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            >
              <option value="DISABLED">{t('detail.policies.modes.disabled')}</option>
              <option value="PERMISSIVE">{t('detail.policies.modes.permissive')}</option>
              <option value="ENFORCING">{t('detail.policies.modes.enforcing')}</option>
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
                ['accessTokenSignedResponseAlg', 'detail.signing.accessToken'],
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
                  value={form[field]}
                  onChange={(e) =>
                    setForm({
                      ...form,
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
            {rich('detail.signing.hint', { param: <code>id_token_signed_response_alg</code> })}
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
              type="url"
              dir="ltr"
              value={form.backchannelLogoutUri}
              onChange={(e) =>
                setForm({ ...form, backchannelLogoutUri: e.target.value })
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
              checked={form.backchannelLogoutSessionRequired}
              onChange={(e) =>
                setForm({
                  ...form,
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

        {updateMutation.isSuccess && (
            <div role="status" className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            {t('detail.saved')}
          </div>
        )}

        {updateMutation.isError && (
            <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {t('detail.saveFailed')}
            {serverMessage(updateMutation.error)
              ? ` ${serverMessage(updateMutation.error)}`
              : ''}
          </div>
        )}

        {!canWrite && (
          <p className="text-xs text-subtle">
            {t('detail.readOnly')}
          </p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <button
            type="submit"
            disabled={
              !canWrite ||
              updateMutation.isPending ||
              missingApiScope ||
              redirectProblems.length > 0
            }
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {updateMutation.isPending ? t('common:status.saving') : t('common:actions.saveChanges')}
          </button>
        </div>
      </form>

      {/* Credentials section (only for CONFIDENTIAL) */}
      {client.clientType === 'CONFIDENTIAL' && (
        <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-fg">{t('detail.credentials.title')}</h2>
          <p className="text-sm text-muted">
            {t('detail.credentials.description')}
          </p>

          {newSecret && (
            <div className="rounded-md border border-success-soft bg-success-soft p-4">
              <p className="mb-2 text-sm font-medium text-success-fg">
                {t('detail.credentials.newSecret')}
              </p>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-md border border-success-soft bg-surface px-3 py-2 text-sm font-mono text-fg">
                  {newSecret}
                </code>
                <button
                  onClick={() => navigator.clipboard.writeText(newSecret)}
                  className="rounded-md border border-success-soft bg-surface px-3 py-2 text-sm font-medium text-success-fg hover:bg-success-soft"
                >
                  {t('common:actions.copy')}
                </button>
              </div>
            </div>
          )}

          <button
            onClick={() => regenerateMutation.mutate()}
            disabled={!canWrite || regenerateMutation.isPending}
            className="rounded-md bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-50"
          >
            {regenerateMutation.isPending
              ? t('detail.credentials.regenerating')
              : t('detail.credentials.regenerate')}
          </button>
        </div>
      )}

      {!client.nhiIdentityId && (
        <ClientAuthenticationPanel
          key={client.updatedAt}
          realm={name!}
          client={client}
          canWrite={canWrite}
        />
      )}

      {!client.nhiIdentityId && (
        <TokenExchangePanel
          key={`token-exchange-${client.updatedAt}`}
          realm={name!}
          client={client}
          canWrite={canWrite}
        />
      )}

      {/* Client Scopes */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('detail.scopes.title')}</h2>

        {/* Default Scopes */}
        <div>
          <h3 className="mb-2 text-sm font-medium text-muted">
            {t('detail.scopes.default')}
          </h3>
          <p className="mb-2 text-xs text-subtle">
            {t('detail.scopes.defaultHint')}
          </p>
          {defaultScopes && defaultScopes.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {defaultScopes.map((scope) => (
                <span
                  key={scope.id}
                  className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-3 py-1 text-sm font-medium text-accent"
                >
                  {scope.name}
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() =>
                        removeDefaultScopeMutation.mutate(scope.id)
                      }
                      className="ms-1 text-accent hover:text-accent"
                    >
                      <svg
                        className="h-3.5 w-3.5"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2}
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M6 18L18 6M6 6l12 12"
                        />
                      </svg>
                    </button>
                  )}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-sm text-subtle">{t('detail.scopes.noDefault')}</p>
          )}
        </div>

        {availableForDefault.length > 0 && (
          <div className="flex items-end gap-3 border-t border-line pt-4">
            <div className="flex-1">
              <label
                htmlFor="field-client-addDefaultScope"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('detail.scopes.addDefault')}
              </label>
              <select
                id="field-client-addDefaultScope"
                value={selectedDefaultScope}
                onChange={(e) => setSelectedDefaultScope(e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="">{t('detail.scopes.select')}</option>
                {availableForDefault.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() =>
                selectedDefaultScope &&
                addDefaultScopeMutation.mutate(selectedDefaultScope)
              }
              disabled={
                !canWrite ||
                !selectedDefaultScope ||
                addDefaultScopeMutation.isPending
              }
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {t('detail.scopes.assign')}
            </button>
          </div>
        )}

        {/* Optional Scopes */}
        <div className="border-t border-line pt-4">
          <h3 className="mb-2 text-sm font-medium text-muted">
            {t('detail.scopes.optional')}
          </h3>
          <p className="mb-2 text-xs text-subtle">
            {rich('detail.scopes.optionalHint', { param: <code>scope</code> })}
          </p>
          {optionalScopes && optionalScopes.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {optionalScopes.map((scope) => (
                <span
                  key={scope.id}
                  className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-3 py-1 text-sm font-medium text-warning-fg"
                >
                  {scope.name}
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() =>
                        removeOptionalScopeMutation.mutate(scope.id)
                      }
                      className="ms-1 text-amber-400 hover:text-warning"
                    >
                      <svg
                        className="h-3.5 w-3.5"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2}
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M6 18L18 6M6 6l12 12"
                        />
                      </svg>
                    </button>
                  )}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-sm text-subtle">{t('detail.scopes.noOptional')}</p>
          )}
        </div>

        {availableForOptional.length > 0 && (
          <div className="flex items-end gap-3 border-t border-line pt-4">
            <div className="flex-1">
              <label
                htmlFor="field-client-addOptionalScope"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('detail.scopes.addOptional')}
              </label>
              <select
                id="field-client-addOptionalScope"
                value={selectedOptionalScope}
                onChange={(e) => setSelectedOptionalScope(e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="">{t('detail.scopes.select')}</option>
                {availableForOptional.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() =>
                selectedOptionalScope &&
                addOptionalScopeMutation.mutate(selectedOptionalScope)
              }
              disabled={
                !canWrite ||
                !selectedOptionalScope ||
                addOptionalScopeMutation.isPending
              }
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {t('detail.scopes.assign')}
            </button>
          </div>
        )}
      </div>

      {/* Service Account (only when client_credentials grant) */}
      {hasClientCredentials && (
        <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-fg">{t('detail.serviceAccount.title')}</h2>
          <p className="text-sm text-muted">
            {rich('detail.serviceAccount.description', { grant: <code>client_credentials</code> })}
          </p>
          {serviceAccount ? (
            <div className="flex items-center gap-4">
              <div>
                <p className="text-sm font-medium text-fg">
                  <Ltr>{serviceAccount.username}</Ltr>
                </p>
                <p className="text-xs text-subtle">
                  {rich('detail.serviceAccount.id', { id: <Ltr>{serviceAccount.id}</Ltr> })}
                </p>
              </div>
              <Link
                to={`/console/realms/${name}/users/${serviceAccount.id}`}
                className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-hover"
              >
                {t('detail.serviceAccount.manageRoles')}
              </Link>
            </div>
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
        message={rich('detail.deleteDialog.message', { clientId: <Ltr>{client.clientId}</Ltr> })}

        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDelete(false)}
      />
    </div>
  );
}
