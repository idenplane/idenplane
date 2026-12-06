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
import { Alert } from '../../components/ui';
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

  const { data: allScopes } = useQuery({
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
    requireDpopBoundTokens: false,
    enabled: true,
    backchannelLogoutUri: '',
    backchannelLogoutSessionRequired: true,
    idTokenSignedResponseAlg: '' as SigningAlgorithm | '',
    accessTokenSignedResponseAlg: '' as SigningAlgorithm | '',
    allowInsecureWildcardRedirectUris: false,
    resourceIdentifier: '',
    baseUrl: '',
    policyEnforcementMode: 'DISABLED' as PolicyEnforcementMode,
  });

  // Seed the editable form from fetched data when the loaded client changes.
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededClient, setSeededClient] = useState(client);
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
      baseUrl: client.baseUrl || '',
      policyEnforcementMode: client.policyEnforcementMode ?? 'DISABLED',
    });
  }

  // Wildcards are accepted only while the client keeps the legacy opt-in.
  const redirectProblems = redirectUriProblems(
    splitLines(form.redirectUris),
    form.allowInsecureWildcardRedirectUris,
  );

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
        requireDpopBoundTokens: form.requireDpopBoundTokens,
        enabled: form.enabled,
        backchannelLogoutUri: form.backchannelLogoutUri || undefined,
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
        resourceIdentifier: form.resourceIdentifier.trim() || null,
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
    if (redirectProblems.length > 0) return;
    updateMutation.mutate();
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">Loading client...</div>
      </div>
    );
  }

  if (!client) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        Client not found.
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
          <h1 className="text-2xl font-bold text-fg">{client.clientId}</h1>
          <p className="mt-1 text-sm text-subtle">
            {client.name || 'No display name'} &middot;{' '}
            <span
              className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                client.clientType === 'CONFIDENTIAL'
                  ? 'bg-purple-100 text-purple-700'
                  : 'bg-info-soft text-info-fg'
              }`}
            >
              {client.clientType}
            </span>
            {client.dynamicallyRegistered && (
              <>
                {' '}
                <span
                  title="Registered by the application itself (dynamic client registration)"
                  className="inline-flex rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-fg"
                >
                  Dynamically registered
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
            Client roles
          </Link>
          {canWrite && (
            <button
              onClick={() => setShowDelete(true)}
              className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
            >
              Delete Client
            </button>
          )}
        </div>
      </div>

      {/* Settings form */}
      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <h2 className="text-lg font-semibold text-fg">Settings</h2>

        <div>
          <label
            htmlFor="field-client-clientId"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            Client ID
          </label>
          <input
            id="field-client-clientId"
            type="text"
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
            Client Type
          </label>
          <input
            id="field-client-clientType"
            type="text"
            value={client.clientType}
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
              Name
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
              Description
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
            Redirect URIs (one per line)
          </label>
          <textarea
            id="field-client-redirectUris"
            value={form.redirectUris}
            onChange={(e) => setForm({ ...form, redirectUris: e.target.value })}
            rows={3}
            aria-invalid={redirectProblems.length > 0}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm font-mono shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            Each URI must match the one your app sends exactly. A loopback URI (
            <code>http://127.0.0.1/callback</code>) matches on any port.
          </p>
          {client?.allowInsecureWildcardRedirectUris && (
            <Alert
              variant="warning"
              title="Insecure wildcard redirect URIs"
              className="mt-2"
              data-testid="wildcard-opt-in-warning"
            >
              <p>
                This client keeps the pre-0.11.0 behaviour: a redirect URI
                ending in <code>/*</code> matches any path below it, so any page
                there can receive authorization codes. Replace each wildcard
                with the exact callback URL, then turn this off.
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
                Allow insecure wildcard redirect URIs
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
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <label
            htmlFor="field-client-webOrigins"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            Web Origins (one per line)
          </label>
          <textarea
            id="field-client-webOrigins"
            value={form.webOrigins}
            onChange={(e) => setForm({ ...form, webOrigins: e.target.value })}
            rows={2}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm font-mono shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="field-client-grantTypes"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            Grant Types (comma-separated)
          </label>
          <input
            id="field-client-grantTypes"
            type="text"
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
              Require Consent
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
              title="The authorization endpoint serves this client only requests it pushed to the PAR endpoint (RFC 9126)."
            >
              Require Pushed Authorization Requests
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
              Enabled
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
              Require DPoP-bound tokens
            </label>
          </div>
          <p
            id="requireDpopBoundTokens-help"
            className="mt-1 text-xs text-muted"
          >
            Every token request must carry a DPoP proof (RFC 9449), so each
            access token is bound to the client’s key. Without this, a client
            that sends a proof still gets a bound token.
          </p>
        </div>

        <div>
          <label
            htmlFor="field-client-baseUrl"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            Home URL
          </label>
          <input
            id="field-client-baseUrl"
            type="url"
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
            placeholder="https://app.example.com"
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            The application&apos;s home page. Users who may use this client see
            it, with this link, on the &quot;My applications&quot; page of their
            account console. Leave empty to keep the client off that page.
          </p>
        </div>

        <div className="border-t border-line pt-4">
          <h3 className="mb-3 text-sm font-semibold text-fg">
            API (resource server)
          </h3>
          <div>
            <label
              htmlFor="field-client-resourceIdentifier"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              Resource identifier
            </label>
            <input
              id="field-client-resourceIdentifier"
              type="url"
              value={form.resourceIdentifier}
              onChange={(e) =>
                setForm({ ...form, resourceIdentifier: e.target.value })
              }
              placeholder="https://api.example.com"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p className="mt-1 text-xs text-subtle">
              Set this when the client is an API. A token requested with{' '}
              <code>resource</code> set to this URI has it as its audience, and
              this client may introspect such tokens. Leave empty for an
              ordinary client.
            </p>
          </div>
        </div>

        <div className="border-t border-line pt-4">
          <h3 className="mb-3 text-sm font-semibold text-fg">
            Authorization policies
          </h3>
          <div>
            <label
              htmlFor="field-client-policyEnforcementMode"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              Policy enforcement at sign-in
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
              <option value="DISABLED">
                Disabled: policies are not checked
              </option>
              <option value="PERMISSIVE">
                Permissive: refuse when a policy denies
              </option>
              <option value="ENFORCING">
                Enforcing: allow only when a policy permits
              </option>
            </select>
            <p className="mt-1 text-xs text-subtle">
              Checks the realm&apos;s authorization policies (global, and those
              scoped to this client) with action <code>token</code> before this
              client gets a code or tokens for a user, refresh included. A
              refused user gets <code>access_denied</code>.
            </p>
          </div>
        </div>

        <div className="border-t border-line pt-4">
          <h3 className="mb-3 text-sm font-semibold text-fg">
            Token Signing
          </h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {(
              [
                ['idTokenSignedResponseAlg', 'ID token signing algorithm'],
                ['accessTokenSignedResponseAlg', 'Access token signing algorithm'],
              ] as const
            ).map(([field, label]) => (
              <div key={field}>
                <label
                  htmlFor={`field-client-${field}`}
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {label}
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
                  <option value="">Realm default</option>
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
            The ID token algorithm also signs this client&apos;s logout tokens
            (id_token_signed_response_alg in dynamic registration). The realm
            needs an active key of the algorithm (Signing keys tab). RS256 works
            with every client library; EdDSA is not supported by some.
          </p>
        </div>

        <div className="border-t border-line pt-4">
          <h3 className="mb-3 text-sm font-semibold text-fg">
            Backchannel Logout
          </h3>
          <div>
            <label
              htmlFor="field-client-backchannelLogoutUri"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              Backchannel Logout URI
            </label>
            <input
              id="field-client-backchannelLogoutUri"
              type="url"
              value={form.backchannelLogoutUri}
              onChange={(e) =>
                setForm({ ...form, backchannelLogoutUri: e.target.value })
              }
              placeholder="https://example.com/backchannel-logout"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p className="mt-1 text-xs text-subtle">
              URL that will receive a logout token when the user logs out.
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
              Include session ID in logout token
            </label>
          </div>
        </div>

        {updateMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            Client updated successfully.
          </div>
        )}

        {updateMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            Failed to update client.
            {serverMessage(updateMutation.error)
              ? ` ${serverMessage(updateMutation.error)}`
              : ''}
          </div>
        )}

        {!canWrite && (
          <p className="text-xs text-subtle">
            Read-only: your admin role can't change this realm.
          </p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <button
            type="submit"
            disabled={
              !canWrite ||
              updateMutation.isPending ||
              redirectProblems.length > 0
            }
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>

      {/* Credentials section (only for CONFIDENTIAL) */}
      {client.clientType === 'CONFIDENTIAL' && (
        <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-fg">Credentials</h2>
          <p className="text-sm text-muted">
            This is a confidential client. You can regenerate the client secret
            below.
          </p>

          {newSecret && (
            <div className="rounded-md border border-success-soft bg-success-soft p-4">
              <p className="mb-2 text-sm font-medium text-success-fg">
                New secret generated. Save it now -- it will not be shown again.
              </p>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-md border border-success-soft bg-surface px-3 py-2 text-sm font-mono text-fg">
                  {newSecret}
                </code>
                <button
                  onClick={() => navigator.clipboard.writeText(newSecret)}
                  className="rounded-md border border-success-soft bg-surface px-3 py-2 text-sm font-medium text-success-fg hover:bg-success-soft"
                >
                  Copy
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
              ? 'Regenerating...'
              : 'Regenerate Secret'}
          </button>
        </div>
      )}

      {client.clientType === 'CONFIDENTIAL' && !client.nhiIdentityId && (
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
        <h2 className="text-lg font-semibold text-fg">Client Scopes</h2>

        {/* Default Scopes */}
        <div>
          <h3 className="mb-2 text-sm font-medium text-muted">
            Default Scopes
          </h3>
          <p className="mb-2 text-xs text-subtle">
            Always included in token requests for this client.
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
            <p className="text-sm text-subtle">No default scopes assigned.</p>
          )}
        </div>

        {availableForDefault.length > 0 && (
          <div className="flex items-end gap-3 border-t border-line pt-4">
            <div className="flex-1">
              <label
                htmlFor="field-client-addDefaultScope"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                Add Default Scope
              </label>
              <select
                id="field-client-addDefaultScope"
                value={selectedDefaultScope}
                onChange={(e) => setSelectedDefaultScope(e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="">Select a scope...</option>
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
              Assign
            </button>
          </div>
        )}

        {/* Optional Scopes */}
        <div className="border-t border-line pt-4">
          <h3 className="mb-2 text-sm font-medium text-muted">
            Optional Scopes
          </h3>
          <p className="mb-2 text-xs text-subtle">
            Included only when explicitly requested in the scope parameter.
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
            <p className="text-sm text-subtle">No optional scopes assigned.</p>
          )}
        </div>

        {availableForOptional.length > 0 && (
          <div className="flex items-end gap-3 border-t border-line pt-4">
            <div className="flex-1">
              <label
                htmlFor="field-client-addOptionalScope"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                Add Optional Scope
              </label>
              <select
                id="field-client-addOptionalScope"
                value={selectedOptionalScope}
                onChange={(e) => setSelectedOptionalScope(e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="">Select a scope...</option>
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
              Assign
            </button>
          </div>
        )}
      </div>

      {/* Service Account (only when client_credentials grant) */}
      {hasClientCredentials && (
        <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-fg">Service Account</h2>
          <p className="text-sm text-muted">
            This client supports client_credentials grant. A service account
            user is linked to this client.
          </p>
          {serviceAccount ? (
            <div className="flex items-center gap-4">
              <div>
                <p className="text-sm font-medium text-fg">
                  {serviceAccount.username}
                </p>
                <p className="text-xs text-subtle">ID: {serviceAccount.id}</p>
              </div>
              <Link
                to={`/console/realms/${name}/users/${serviceAccount.id}`}
                className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-hover"
              >
                Manage Roles
              </Link>
            </div>
          ) : (
            <p className="text-sm text-subtle">
              No service account user found.
            </p>
          )}
        </div>
      )}

      <ConfirmDialog
        isOpen={showDelete}
        title="Delete Client"
        message={`Are you sure you want to delete client "${client.clientId}"? This action is irreversible.`}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDelete(false)}
      />
    </div>
  );
}
