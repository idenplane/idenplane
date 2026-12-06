import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createInitialAccessToken,
  deleteInitialAccessToken,
  getInitialAccessTokens,
  type CreatedInitialAccessToken,
  type InitialAccessToken,
} from '../../api/initialAccessTokens';
import { getRealmByName } from '../../api/realms';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';

const EXPIRATION_OPTIONS = [
  { seconds: 3600, label: '1 hour' },
  { seconds: 86400, label: '1 day' },
  { seconds: 7 * 86400, label: '7 days' },
  { seconds: 30 * 86400, label: '30 days' },
];

const inputClass =
  'w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

/**
 * Initial access tokens for dynamic client registration (RFC 7591): each is
 * good for a number of registrations until it expires. The token itself is
 * shown once, when it is created.
 */
export default function InitialAccessTokensPage() {
  const { name } = useParams<{ name: string }>();
  const canWrite = useCanWriteRealm();
  const queryClient = useQueryClient();
  const [expiration, setExpiration] = useState(86400);
  const [count, setCount] = useState(1);
  const [created, setCreated] = useState<CreatedInitialAccessToken | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<InitialAccessToken | null>(null);

  const { data: realm } = useQuery({
    queryKey: ['realm', name],
    queryFn: () => getRealmByName(name!),
    enabled: !!name,
  });

  const { data: tokens, isLoading, error } = useQuery({
    queryKey: ['initial-access-tokens', name],
    queryFn: () => getInitialAccessTokens(name!),
    enabled: !!name,
  });

  const createMutation = useMutation({
    mutationFn: () => createInitialAccessToken(name!, { expiration, count }),
    onSuccess: (token) => {
      setCreated(token);
      setCopied(false);
      queryClient.invalidateQueries({ queryKey: ['initial-access-tokens', name] });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => deleteInitialAccessToken(name!, id),
    onSuccess: () => {
      setRevoking(null);
      queryClient.invalidateQueries({ queryKey: ['initial-access-tokens', name] });
    },
  });

  function handleCreate(e: FormEvent) {
    e.preventDefault();
    createMutation.mutate();
  }

  function handleCopy() {
    if (!created) return;
    navigator.clipboard.writeText(created.token).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-fg">Initial Access Tokens</h1>
        <p className="mt-1 text-sm text-subtle">
          Tokens that let an application register itself as a client (dynamic client registration). Send one as{' '}
          <code>Authorization: Bearer &lt;token&gt;</code> to the registration endpoint.
        </p>
      </div>

      {realm && !realm.clientRegistrationEnabled && (
        <div role="status" className="rounded-md bg-warning-soft p-4 text-sm text-warning-fg">
          Client registration is off for this realm: these tokens register nothing until it is turned on in the{' '}
          <Link to={`/console/realms/${name}`} className="underline">
            realm settings
          </Link>{' '}
          (Client registration tab).
        </div>
      )}

      {canWrite && (
        <form
          onSubmit={handleCreate}
          className="flex flex-wrap items-end gap-4 rounded-lg border border-line bg-surface p-4 shadow-sm"
        >
          <div>
            <label htmlFor="iat-expiration" className="mb-1.5 block text-sm font-medium text-muted">
              Expires after
            </label>
            <select
              id="iat-expiration"
              value={expiration}
              onChange={(e) => setExpiration(Number(e.target.value))}
              className={inputClass}
            >
              {EXPIRATION_OPTIONS.map((o) => (
                <option key={o.seconds} value={o.seconds}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="iat-count" className="mb-1.5 block text-sm font-medium text-muted">
              Registrations
            </label>
            <input
              id="iat-count"
              type="number"
              min={1}
              max={1000}
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
              className={inputClass}
            />
          </div>
          <button
            type="submit"
            disabled={createMutation.isPending || count < 1 || count > 1000}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {createMutation.isPending ? 'Creating...' : 'Create token'}
          </button>
          {createMutation.isError && (
            <p role="alert" className="w-full text-sm text-danger-fg">
              Failed to create the token.
            </p>
          )}
        </form>
      )}

      {created && (
        <div className="space-y-2 rounded-lg border border-warning-soft bg-warning-soft p-4">
          <p className="text-sm font-semibold text-warning-fg">
            Copy the initial access token now — it will not be shown again.
          </p>
          <div className="flex items-center gap-2">
            <input
              readOnly
              aria-label="New initial access token"
              value={created.token}
              className="flex-1 rounded-md border border-warning-soft bg-surface px-3 py-2 font-mono text-sm text-fg focus:outline-none"
            />
            <button
              type="button"
              onClick={handleCopy}
              className="rounded-md border border-warning-soft bg-surface px-3 py-2 text-sm font-medium text-warning-fg hover:bg-warning-soft"
            >
              {copied ? 'Copied!' : 'Copy'}
            </button>
          </div>
          <button type="button" onClick={() => setCreated(null)} className="text-xs text-warning-fg underline">
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
          Failed to load data: {error.message}
        </div>
      )}

      {isLoading ? (
        <div className="text-subtle">Loading initial access tokens...</div>
      ) : !tokens || tokens.length === 0 ? (
        <div className="rounded-md border border-line bg-surface p-8 text-center text-subtle">
          No initial access tokens.
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">Created</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">Expires</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">Remaining</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">Status</th>
                <th className="px-6 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {tokens.map((token) => {
                const usable = !token.expired && token.remainingCount > 0;
                return (
                  <tr key={token.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {new Date(token.createdAt).toLocaleString()}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {new Date(token.expiresAt).toLocaleString()}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                      {token.remainingCount} of {token.count}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                          usable ? 'bg-success-soft text-success-fg' : 'bg-sunken text-muted'
                        }`}
                      >
                        {token.expired ? 'Expired' : token.remainingCount > 0 ? 'Active' : 'Used up'}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-end text-sm">
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => setRevoking(token)}
                          className="text-danger-fg hover:underline"
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        isOpen={revoking !== null}
        title="Revoke initial access token"
        message="Applications can no longer register with this token. Clients it already registered stay."
        confirmText="Revoke"
        confirmDisabled={revokeMutation.isPending}
        onConfirm={() => revoking && revokeMutation.mutate(revoking.id)}
        onCancel={() => setRevoking(null)}
      />
    </div>
  );
}
