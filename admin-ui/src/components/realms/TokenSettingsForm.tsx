import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SIGNING_ALGORITHMS, type Realm, type SigningAlgorithm } from '../../types';
import { updateRealm } from '../../api/realms';
import { usePermissions } from '../../hooks/usePermissions';
import { useT, useFormat } from '../../i18n';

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
    parRequestUriLifespan: Math.min(realm.parRequestUriLifespan ?? 60, 599),
    dpopNonceRequired: realm.dpopNonceRequired ?? false,
  };
}

function errorMessage(err: unknown): string | null {
  const m = (err as { response?: { data?: { message?: string | string[] } } })?.response?.data?.message;
  if (!m) return null;
  return Array.isArray(m) ? m.join(', ') : m;
}

export default function TokenSettingsForm({ realm }: TokenSettingsFormProps) {
  const { t } = useT('realms');
  const format = useFormat();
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
      <h2 className="text-lg font-semibold text-fg">{t('tokens.title')}</h2>
      <p className="text-sm text-subtle">{t('tokens.description')}</p>

      <div className="space-y-6">
        <div>
          <label htmlFor="access-token-lifespan" className="mb-1.5 block text-sm font-medium text-muted">
            {t('tokens.accessTokenLifespan')}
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
            <span className="text-sm text-subtle">{t('tokens.seconds')}</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {format.duration(form.accessTokenLifespan)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            {t('tokens.accessTokenLifespanHint')}
          </p>
        </div>

        <div>
          <label htmlFor="refresh-token-lifespan" className="mb-1.5 block text-sm font-medium text-muted">
            {t('tokens.refreshTokenLifespan')}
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
            <span className="text-sm text-subtle">{t('tokens.seconds')}</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {format.duration(form.refreshTokenLifespan)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            {t('tokens.refreshTokenLifespanHint')}
          </p>
        </div>

        <div>
          <label htmlFor="offline-token-lifespan" className="mb-1.5 block text-sm font-medium text-muted">
            {t('tokens.offlineTokenLifespan')}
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
            <span className="text-sm text-subtle">{t('tokens.seconds')}</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {format.duration(form.offlineTokenLifespan)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            {t('tokens.offlineTokenLifespanHint')}
          </p>
        </div>

        <div>
          <label htmlFor="sso-session-idle-timeout" className="mb-1.5 block text-sm font-medium text-muted">
            {t('tokens.ssoIdle')}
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
            <span className="text-sm text-subtle">{t('tokens.seconds')}</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {form.ssoSessionIdleTimeout > 0 ? format.duration(form.ssoSessionIdleTimeout) : t('tokens.off')}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            {t('tokens.ssoIdleHint')}
          </p>
        </div>

        <div>
          <label htmlFor="sso-session-max-lifespan-remember-me" className="mb-1.5 block text-sm font-medium text-muted">
            {t('tokens.rememberMeLifespan')}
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
            <span className="text-sm text-subtle">{t('tokens.seconds')}</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {form.ssoSessionMaxLifespanRememberMe > 0
                ? format.duration(form.ssoSessionMaxLifespanRememberMe)
                : t('tokens.rememberMeOff')}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            {t('tokens.rememberMeLifespanHint')}
          </p>
        </div>

        <div>
          <label htmlFor="sso-session-idle-timeout-remember-me" className="mb-1.5 block text-sm font-medium text-muted">
            {t('tokens.rememberMeIdle')}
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
            <span className="text-sm text-subtle">{t('tokens.seconds')}</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {form.ssoSessionIdleTimeoutRememberMe > 0
                ? format.duration(form.ssoSessionIdleTimeoutRememberMe)
                : t('tokens.sameAsIdle')}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            {t('tokens.rememberMeIdleHint')}
          </p>
        </div>

        <div>
          <label htmlFor="default-signing-alg" className="mb-1.5 block text-sm font-medium text-muted">
            {t('tokens.signingAlg')}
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
            {t('tokens.signingAlgHint')}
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
              {t('tokens.dpopNonce')}
            </label>
          </div>
          <p className="mt-1 text-xs text-subtle">
            {t('tokens.dpopNonceHint')}
          </p>
        </div>
      </div>

      <div className="space-y-4 border-t border-line pt-6">
        <h3 className="text-base font-semibold text-fg">{t('tokens.par.title')}</h3>
        <p className="text-sm text-subtle">{t('tokens.par.description')}</p>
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
              {t('tokens.par.require')}
            </label>
            <p className="mt-1 text-xs text-subtle">
              {t('tokens.par.requireHint')}
            </p>
          </div>
        </div>
        <div>
          <label htmlFor="par-request-uri-lifespan" className="mb-1.5 block text-sm font-medium text-muted">
            {t('tokens.par.requestUriLifespan')}
          </label>
          <div className="flex items-center gap-3">
            <input
              id="par-request-uri-lifespan"
              type="number"
              min={10}
              max={599}
              value={form.parRequestUriLifespan}
              onChange={(e) => setForm({ ...form, parRequestUriLifespan: Number(e.target.value) })}
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">{t('tokens.seconds')}</span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            {t('tokens.par.requestUriLifespanHint')}
          </p>
        </div>
      </div>

      {updateMutation.isSuccess && (
        <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
          {t('tokens.saved')}
        </div>
      )}
      {updateMutation.isError && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {t('tokens.saveFailed')}
          {errorMessage(updateMutation.error) ? ` ${errorMessage(updateMutation.error)}` : ''}
        </div>
      )}

      {!canManageServer && (
        <p className="text-xs text-subtle">{t('readOnly')}</p>
      )}
      <div className="flex justify-end border-t border-line pt-4">
        <button
          type="submit"
          disabled={!canManageServer || updateMutation.isPending}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {updateMutation.isPending ? t('saving') : t('common:actions.saveChanges')}
        </button>
      </div>
    </form>
  );
}
