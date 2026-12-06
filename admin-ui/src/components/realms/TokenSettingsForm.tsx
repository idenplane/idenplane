import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SIGNING_ALGORITHMS, type Realm, type SigningAlgorithm } from '../../types';
import { updateRealm } from '../../api/realms';
import { formatDuration } from '../../utils/formatDuration';
import { usePermissions } from '../../hooks/usePermissions';

type TokenSettingsFormProps = {
  realm: Realm;
};

function seedFromRealm(realm: Realm) {
  return {
    accessTokenLifespan: realm.accessTokenLifespan,
    refreshTokenLifespan: realm.refreshTokenLifespan,
    offlineTokenLifespan: realm.offlineTokenLifespan ?? 2592000,
    ssoSessionIdleTimeout: realm.ssoSessionIdleTimeout ?? 0,
    ssoSessionMaxLifespanRememberMe: realm.ssoSessionMaxLifespanRememberMe ?? 2592000,
    ssoSessionIdleTimeoutRememberMe: realm.ssoSessionIdleTimeoutRememberMe ?? 0,
    defaultSigningAlg: realm.defaultSigningAlg ?? ('RS256' as SigningAlgorithm),
    requirePushedAuthorizationRequests: realm.requirePushedAuthorizationRequests ?? false,
    parRequestUriLifespan: realm.parRequestUriLifespan ?? 60,
    dpopNonceRequired: realm.dpopNonceRequired ?? false,
  };
}

function errorMessage(err: unknown): string | null {
  const m = (err as { response?: { data?: { message?: string | string[] } } })?.response?.data?.message;
  if (!m) return null;
  return Array.isArray(m) ? m.join(', ') : m;
}

export default function TokenSettingsForm({ realm }: TokenSettingsFormProps) {
  const { canManageServer } = usePermissions();
  const queryClient = useQueryClient();

  const [form, setForm] = useState(() => seedFromRealm(realm));

  // Reseed the editable form when the realm prop changes (e.g. after a refetch).
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededRealm, setSeededRealm] = useState(realm);
  if (realm !== seededRealm) {
    setSeededRealm(realm);
    setForm(seedFromRealm(realm));
  }

  const updateMutation = useMutation({
    mutationFn: () =>
      updateRealm(realm.name, {
        accessTokenLifespan: form.accessTokenLifespan,
        refreshTokenLifespan: form.refreshTokenLifespan,
        offlineTokenLifespan: form.offlineTokenLifespan,
        ssoSessionIdleTimeout: form.ssoSessionIdleTimeout,
        ssoSessionMaxLifespanRememberMe: form.ssoSessionMaxLifespanRememberMe,
        ssoSessionIdleTimeoutRememberMe: form.ssoSessionIdleTimeoutRememberMe,
        // Sent only when changed: the server refuses an algorithm the realm
        // has no key for, which must not block saving the lifespans.
        ...(form.defaultSigningAlg !== (realm.defaultSigningAlg ?? 'RS256')
          ? { defaultSigningAlg: form.defaultSigningAlg }
          : {}),
        requirePushedAuthorizationRequests: form.requirePushedAuthorizationRequests,
        parRequestUriLifespan: form.parRequestUriLifespan,
        dpopNonceRequired: form.dpopNonceRequired,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['realm', realm.name] });
      queryClient.invalidateQueries({ queryKey: ['realms'] });
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    updateMutation.mutate();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
      <h2 className="text-lg font-semibold text-fg">Token Lifespans</h2>
      <p className="text-sm text-subtle">
        Configure how long access and refresh tokens remain valid.
      </p>

      <div className="space-y-6">
        <div>
          <label htmlFor="access-token-lifespan" className="mb-1.5 block text-sm font-medium text-muted">
            Access Token Lifespan
          </label>
          <div className="flex items-center gap-3">
            <input
              id="access-token-lifespan"
              type="number"
              min={1}
              value={form.accessTokenLifespan}
              onChange={(e) =>
                setForm({ ...form, accessTokenLifespan: Number(e.target.value) })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">seconds</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {formatDuration(form.accessTokenLifespan)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            How long an access token is valid before it must be refreshed.
          </p>
        </div>

        <div>
          <label htmlFor="refresh-token-lifespan" className="mb-1.5 block text-sm font-medium text-muted">
            Refresh Token Lifespan
          </label>
          <div className="flex items-center gap-3">
            <input
              id="refresh-token-lifespan"
              type="number"
              min={1}
              value={form.refreshTokenLifespan}
              onChange={(e) =>
                setForm({ ...form, refreshTokenLifespan: Number(e.target.value) })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">seconds</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {formatDuration(form.refreshTokenLifespan)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            How long a refresh token is valid. This also controls session duration.
          </p>
        </div>

        <div>
          <label htmlFor="offline-token-lifespan" className="mb-1.5 block text-sm font-medium text-muted">
            Offline Token Lifespan
          </label>
          <div className="flex items-center gap-3">
            <input
              id="offline-token-lifespan"
              type="number"
              min={60}
              value={form.offlineTokenLifespan}
              onChange={(e) =>
                setForm({ ...form, offlineTokenLifespan: Number(e.target.value) })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">seconds</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {formatDuration(form.offlineTokenLifespan)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            How long offline refresh tokens are valid. These survive session logout. Default: 30 days.
          </p>
        </div>

        <div>
          <label htmlFor="sso-session-idle-timeout" className="mb-1.5 block text-sm font-medium text-muted">
            SSO Session Idle Timeout
          </label>
          <div className="flex items-center gap-3">
            <input
              id="sso-session-idle-timeout"
              type="number"
              min={0}
              value={form.ssoSessionIdleTimeout}
              onChange={(e) =>
                setForm({ ...form, ssoSessionIdleTimeout: Number(e.target.value) })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">seconds</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {form.ssoSessionIdleTimeout > 0 ? formatDuration(form.ssoSessionIdleTimeout) : 'Off'}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            Signs a user out after this long without activity: a browser session that is not used, or a
            refresh token that is not refreshed. 0 turns it off (the default); otherwise at least 60 seconds,
            and longer than the access token lifespan. Offline tokens are not affected.
          </p>
        </div>

        <div>
          <label htmlFor="sso-session-max-lifespan-remember-me" className="mb-1.5 block text-sm font-medium text-muted">
            Remember Me Session Lifespan
          </label>
          <div className="flex items-center gap-3">
            <input
              id="sso-session-max-lifespan-remember-me"
              type="number"
              min={0}
              max={31536000}
              value={form.ssoSessionMaxLifespanRememberMe}
              onChange={(e) =>
                setForm({ ...form, ssoSessionMaxLifespanRememberMe: Number(e.target.value) })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">seconds</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {form.ssoSessionMaxLifespanRememberMe > 0
                ? formatDuration(form.ssoSessionMaxLifespanRememberMe)
                : 'Remember me off'}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            How long a browser session lasts when the user ticks &quot;remember me&quot;, and its cookie with it.
            Never shorter than the refresh token lifespan. 0 turns remember me off: the session lasts as without
            it and the cookie ends when the browser closes. Default: 30 days. Refresh tokens are not affected.
          </p>
        </div>

        <div>
          <label htmlFor="sso-session-idle-timeout-remember-me" className="mb-1.5 block text-sm font-medium text-muted">
            Remember Me Idle Timeout
          </label>
          <div className="flex items-center gap-3">
            <input
              id="sso-session-idle-timeout-remember-me"
              type="number"
              min={0}
              max={31536000}
              value={form.ssoSessionIdleTimeoutRememberMe}
              onChange={(e) =>
                setForm({ ...form, ssoSessionIdleTimeoutRememberMe: Number(e.target.value) })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">seconds</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {form.ssoSessionIdleTimeoutRememberMe > 0
                ? formatDuration(form.ssoSessionIdleTimeoutRememberMe)
                : 'Same as idle timeout'}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            Signs out a remembered browser session after this long without activity. 0 (the default) uses the SSO
            session idle timeout above; otherwise at least 60 seconds.
          </p>
        </div>

        <div>
          <label htmlFor="default-signing-alg" className="mb-1.5 block text-sm font-medium text-muted">
            Token Signing Algorithm
          </label>
          <select
            id="default-signing-alg"
            value={form.defaultSigningAlg}
            onChange={(e) => setForm({ ...form, defaultSigningAlg: e.target.value as SigningAlgorithm })}
            className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          >
            {SIGNING_ALGORITHMS.map((alg) => (
              <option key={alg} value={alg}>
                {alg}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-subtle">
            Signs access tokens, ID tokens and logout tokens unless a client chooses another algorithm. RS256 (the
            default) is supported by every client library. ES256 (EC P-256) and EdDSA (Ed25519) need a key of that
            algorithm first (Signing keys tab); EdDSA is not supported by some client libraries.
          </p>
        </div>

        <div>
          <div className="flex items-center gap-2">
            <input
              id="dpop-nonce-required"
              type="checkbox"
              checked={form.dpopNonceRequired}
              onChange={(e) => setForm({ ...form, dpopNonceRequired: e.target.checked })}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label htmlFor="dpop-nonce-required" className="text-sm font-medium text-muted">
              Require a DPoP nonce
            </label>
          </div>
          <p className="mt-1 text-xs text-subtle">
            The token endpoint answers a DPoP proof without a fresh server nonce with use_dpop_nonce and a DPoP-Nonce
            header (RFC 9449 §8). This limits how long a pre-generated proof can be used. Off by default.
          </p>
        </div>
      </div>

      <div className="space-y-4 border-t border-line pt-6">
        <h3 className="text-base font-semibold text-fg">Pushed Authorization Requests</h3>
        <p className="text-sm text-subtle">
          With pushed authorization requests (RFC 9126), a client sends its authorization request to the server
          first, authenticated, and sends the browser only a short-lived reference to it.
        </p>
        <div className="flex items-start gap-2">
          <input
            id="require-pushed-authorization-requests"
            type="checkbox"
            checked={form.requirePushedAuthorizationRequests}
            onChange={(e) => setForm({ ...form, requirePushedAuthorizationRequests: e.target.checked })}
            className="mt-0.5 h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <div>
            <label htmlFor="require-pushed-authorization-requests" className="text-sm font-medium text-muted">
              Require pushed authorization requests
            </label>
            <p className="mt-1 text-xs text-subtle">
              Every client of the realm must push its authorization requests; a plain authorization request is
              refused. A client can also require it for itself. Off by default.
            </p>
          </div>
        </div>
        <div>
          <label htmlFor="par-request-uri-lifespan" className="mb-1.5 block text-sm font-medium text-muted">
            Request URI Lifespan
          </label>
          <div className="flex items-center gap-3">
            <input
              id="par-request-uri-lifespan"
              type="number"
              min={10}
              max={600}
              value={form.parRequestUriLifespan}
              onChange={(e) => setForm({ ...form, parRequestUriLifespan: Number(e.target.value) })}
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">seconds</span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            How long a pushed request can be used at the authorization endpoint, once. Default: 60 seconds, at most
            600.
          </p>
        </div>
      </div>

      {updateMutation.isSuccess && (
        <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
          Token settings updated successfully.
        </div>
      )}
      {updateMutation.isError && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          Failed to update token settings.
          {errorMessage(updateMutation.error) ? ` ${errorMessage(updateMutation.error)}` : ''}
        </div>
      )}

      {!canManageServer && (
        <p className="text-xs text-subtle">Read-only: only a super-admin can change realm settings.</p>
      )}
      <div className="flex justify-end border-t border-line pt-4">
        <button
          type="submit"
          disabled={!canManageServer || updateMutation.isPending}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
        </button>
      </div>
    </form>
  );
}
