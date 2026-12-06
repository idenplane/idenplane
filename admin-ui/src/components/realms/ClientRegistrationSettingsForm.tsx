import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { Realm } from '../../types';
import { updateRealm } from '../../api/realms';
import { usePermissions } from '../../hooks/usePermissions';

type ClientRegistrationSettingsFormProps = {
  realm: Realm;
};

/** The grant types the registration policy may allow (the server refuses others). */
const REGISTRATION_GRANT_TYPES = [
  { value: 'authorization_code', label: 'Authorization code' },
  { value: 'refresh_token', label: 'Refresh token' },
  { value: 'client_credentials', label: 'Client credentials' },
  { value: 'urn:ietf:params:oauth:grant-type:device_code', label: 'Device code' },
] as const;

/** The token endpoint auth methods the registration policy may allow. */
const REGISTRATION_AUTH_METHODS = [
  { value: 'private_key_jwt', label: 'private_key_jwt (signed JWT)' },
  { value: 'client_secret_basic', label: 'client_secret_basic' },
  { value: 'client_secret_post', label: 'client_secret_post' },
  { value: 'none', label: 'none (public clients)' },
] as const;

const DEFAULT_GRANT_TYPES = ['authorization_code', 'refresh_token'];
const DEFAULT_AUTH_METHODS = ['private_key_jwt', 'client_secret_basic'];

function seedFromRealm(realm: Realm) {
  return {
    clientRegistrationEnabled: realm.clientRegistrationEnabled ?? false,
    clientRegistrationOpen: realm.clientRegistrationOpen ?? false,
    clientRegistrationGrantTypes: realm.clientRegistrationGrantTypes ?? DEFAULT_GRANT_TYPES,
    redirectHosts: (realm.clientRegistrationRedirectHosts ?? []).join('\n'),
    scopes: (realm.clientRegistrationScopes ?? []).join('\n'),
    clientRegistrationAuthMethods: realm.clientRegistrationAuthMethods ?? DEFAULT_AUTH_METHODS,
  };
}

/** One entry per line (or comma), trimmed, without blanks or repeats. */
function lines(text: string): string[] {
  return [...new Set(text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean))];
}

function toggle(list: string[], value: string, on: boolean): string[] {
  return on ? [...list.filter((v) => v !== value), value] : list.filter((v) => v !== value);
}

/** The registration endpoint of a realm (RFC 7591), on this server. */
function registrationEndpoint(origin: string, realmName: string): string {
  return `${origin}/realms/${realmName}/clients-registrations/openid-connect`;
}

/**
 * Dynamic client registration (RFC 7591/7592) for a realm: on or off, open
 * registration, and the policy every registered client is held to.
 */
export default function ClientRegistrationSettingsForm({ realm }: ClientRegistrationSettingsFormProps) {
  const { canManageServer } = usePermissions();
  const queryClient = useQueryClient();

  const [form, setForm] = useState(() => seedFromRealm(realm));

  const [seededRealm, setSeededRealm] = useState(realm);
  if (realm !== seededRealm) {
    setSeededRealm(realm);
    setForm(seedFromRealm(realm));
  }

  const updateMutation = useMutation({
    mutationFn: () =>
      updateRealm(realm.name, {
        clientRegistrationEnabled: form.clientRegistrationEnabled,
        clientRegistrationOpen: form.clientRegistrationOpen,
        clientRegistrationGrantTypes: form.clientRegistrationGrantTypes,
        clientRegistrationRedirectHosts: lines(form.redirectHosts),
        clientRegistrationScopes: lines(form.scopes),
        clientRegistrationAuthMethods: form.clientRegistrationAuthMethods,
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

  const checkboxClass = 'h-4 w-4 rounded border-line-strong text-accent focus:ring-accent';
  const textareaClass =
    'w-full max-w-lg rounded-md border border-line-strong px-3 py-2 font-mono text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

  return (
    <form onSubmit={handleSubmit} className="space-y-8 rounded-lg border border-line bg-surface p-6 shadow-sm">
      <div>
        <h2 className="text-lg font-semibold text-fg">Dynamic Client Registration</h2>
        <p className="mt-1 text-sm text-subtle">
          Let applications register themselves (RFC 7591) and manage their registration (RFC 7592). Registered
          clients are limited by the policy below, never get roles, and always ask users for consent.
        </p>
      </div>

      <div className="space-y-6">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="clientRegistrationEnabled"
            checked={form.clientRegistrationEnabled}
            onChange={(e) => setForm({ ...form, clientRegistrationEnabled: e.target.checked })}
            className={checkboxClass}
          />
          <label htmlFor="clientRegistrationEnabled" className="text-sm font-medium text-muted">
            Enable client registration
          </label>
        </div>
        <p className="ms-6 -mt-4 text-xs text-subtle">
          Registration needs an{' '}
          <Link to={`/console/realms/${realm.name}/initial-access-tokens`} className="text-accent hover:underline">
            initial access token
          </Link>{' '}
          unless open registration is on. Discovery publishes the endpoint as <code>registration_endpoint</code>.
        </p>

        {form.clientRegistrationEnabled && (
          <div>
            <span className="mb-1.5 block text-sm font-medium text-muted">Registration endpoint</span>
            <code
              data-testid="registration-endpoint"
              className="block break-all rounded-md bg-sunken px-3 py-2 text-xs text-muted"
            >
              {registrationEndpoint(window.location.origin, realm.name)}
            </code>
          </div>
        )}

        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="clientRegistrationOpen"
            checked={form.clientRegistrationOpen}
            onChange={(e) => setForm({ ...form, clientRegistrationOpen: e.target.checked })}
            className={checkboxClass}
          />
          <label htmlFor="clientRegistrationOpen" className="text-sm font-medium text-muted">
            Allow open registration (no initial access token)
          </label>
        </div>
        <p className="ms-6 -mt-4 text-xs text-subtle">
          Anyone can register a client within the policy. Keep the policy narrow if you turn this on.
        </p>
      </div>

      <div className="space-y-6 border-t border-line pt-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">Registration Policy</h2>
          <p className="mt-1 text-sm text-subtle">What a registered client may ask for.</p>
        </div>

        <fieldset>
          <legend className="mb-1.5 block text-sm font-medium text-muted">Allowed grant types</legend>
          <div className="space-y-2">
            {REGISTRATION_GRANT_TYPES.map((g) => (
              <div key={g.value} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id={`dcr-grant-${g.value}`}
                  checked={form.clientRegistrationGrantTypes.includes(g.value)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      clientRegistrationGrantTypes: toggle(form.clientRegistrationGrantTypes, g.value, e.target.checked),
                    })
                  }
                  className={checkboxClass}
                />
                <label htmlFor={`dcr-grant-${g.value}`} className="text-sm text-muted">
                  {g.label}
                </label>
              </div>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-1.5 block text-sm font-medium text-muted">Allowed token endpoint auth methods</legend>
          <div className="space-y-2">
            {REGISTRATION_AUTH_METHODS.map((m) => (
              <div key={m.value} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id={`dcr-auth-${m.value}`}
                  checked={form.clientRegistrationAuthMethods.includes(m.value)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      clientRegistrationAuthMethods: toggle(form.clientRegistrationAuthMethods, m.value, e.target.checked),
                    })
                  }
                  className={checkboxClass}
                />
                <label htmlFor={`dcr-auth-${m.value}`} className="text-sm text-muted">
                  {m.label}
                </label>
              </div>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor="clientRegistrationRedirectHosts" className="mb-1.5 block text-sm font-medium text-muted">
            Allowed redirect URI hosts
          </label>
          <textarea
            id="clientRegistrationRedirectHosts"
            rows={3}
            value={form.redirectHosts}
            onChange={(e) => setForm({ ...form, redirectHosts: e.target.value })}
            placeholder={'app.example.com\n*.apps.example.com\nlocalhost'}
            className={textareaClass}
          />
          <p className="mt-1 text-xs text-subtle">
            One per line. <code>*.example.com</code> matches its subdomains. Redirect URIs must be https (http only on a
            loopback host listed here). Empty: registered clients cannot register redirect URIs.
          </p>
        </div>

        <div>
          <label htmlFor="clientRegistrationScopes" className="mb-1.5 block text-sm font-medium text-muted">
            Allowed client scopes
          </label>
          <textarea
            id="clientRegistrationScopes"
            rows={3}
            value={form.scopes}
            onChange={(e) => setForm({ ...form, scopes: e.target.value })}
            placeholder="orders:read"
            className={textareaClass}
          />
          <p className="mt-1 text-xs text-subtle">
            One per line: the realm&apos;s client scopes a registered client may ask for, besides the built-in OpenID
            Connect scopes. Empty: none.
          </p>
        </div>
      </div>

      {updateMutation.isSuccess && (
        <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
          Client registration settings updated successfully.
        </div>
      )}
      {updateMutation.isError && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          Failed to update client registration settings.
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
