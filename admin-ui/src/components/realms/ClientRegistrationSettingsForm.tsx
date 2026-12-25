import { useFormSeed } from '../../hooks/useFormSeed';
import { useRealmSettings } from './useRealmSettings';
import { Link } from 'react-router';
import type { Realm } from '../../types';
import { useT } from '../../i18n';
import { Ltr } from '../ui';

type ClientRegistrationSettingsFormProps = {
  realm: Realm;
};

/** The grant types the registration policy may allow (the server refuses others). */
const REGISTRATION_GRANT_TYPES = [
  {
    value: 'authorization_code',
    label: 'clientRegistration.grantTypes.authorizationCode',
  },
  {
    value: 'refresh_token',
    label: 'clientRegistration.grantTypes.refreshToken',
  },
  {
    value: 'client_credentials',
    label: 'clientRegistration.grantTypes.clientCredentials',
  },
  {
    value: 'urn:ietf:params:oauth:grant-type:device_code',
    label: 'clientRegistration.grantTypes.deviceCode',
  },
] as const;

/** The token endpoint auth methods the registration policy may allow. */
const REGISTRATION_AUTH_METHODS = [
  {
    value: 'private_key_jwt',
    note: 'clientRegistration.authMethods.signedJwt',
  },
  { value: 'client_secret_basic', note: null },
  { value: 'client_secret_post', note: null },
  { value: 'none', note: 'clientRegistration.authMethods.publicClients' },
] as const;

const DEFAULT_GRANT_TYPES = ['authorization_code', 'refresh_token'];
const DEFAULT_AUTH_METHODS = ['private_key_jwt', 'client_secret_basic'];

function seedFromRealm(realm: Realm) {
  return {
    clientRegistrationEnabled: realm.clientRegistrationEnabled ?? false,
    clientRegistrationOpen: realm.clientRegistrationOpen ?? false,
    clientRegistrationGrantTypes:
      realm.clientRegistrationGrantTypes ?? DEFAULT_GRANT_TYPES,
    redirectHosts: (realm.clientRegistrationRedirectHosts ?? []).join('\n'),
    scopes: (realm.clientRegistrationScopes ?? []).join('\n'),
    clientRegistrationAuthMethods:
      realm.clientRegistrationAuthMethods ?? DEFAULT_AUTH_METHODS,
  };
}

/** One entry per line (or comma), trimmed, without blanks or repeats. */
function lines(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

function toggle(list: string[], value: string, on: boolean): string[] {
  return on
    ? [...list.filter((v) => v !== value), value]
    : list.filter((v) => v !== value);
}

/** The registration endpoint of a realm (RFC 7591), on this server. */
function registrationEndpoint(origin: string, realmName: string): string {
  return `${origin}/realms/${realmName}/clients-registrations/openid-connect`;
}

/**
 * Dynamic client registration (RFC 7591/7592) for a realm: on or off, open
 * registration, and the policy every registered client is held to.
 */
export default function ClientRegistrationSettingsForm({
  realm,
}: ClientRegistrationSettingsFormProps) {
  const { t, rich } = useT('realms');

  const [form, setForm] = useFormSeed(realm, seedFromRealm);

  const { formProps, field, footer } = useRealmSettings(
    realm.name,
    'clientRegistration',
    {
      clientRegistrationEnabled: form.clientRegistrationEnabled,
      clientRegistrationOpen: form.clientRegistrationOpen,
      clientRegistrationGrantTypes: form.clientRegistrationGrantTypes,
      clientRegistrationRedirectHosts: lines(form.redirectHosts),
      clientRegistrationScopes: lines(form.scopes),
      clientRegistrationAuthMethods: form.clientRegistrationAuthMethods,
    },
  );

  const checkboxClass =
    'h-4 w-4 rounded border-line-strong text-accent focus:ring-accent';
  const textareaClass =
    'w-full max-w-lg rounded-md border border-line-strong px-3 py-2 font-mono text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

  return (
    <form
      {...formProps}
      className="space-y-8 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <div>
        <h2 className="text-lg font-semibold text-fg">
          {t('clientRegistration.title')}
        </h2>
        <p className="mt-1 text-sm text-subtle">
          {t('clientRegistration.description')}
        </p>
      </div>

      <div className="space-y-6">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="clientRegistrationEnabled"
            {...field('clientRegistrationEnabled')}
            checked={form.clientRegistrationEnabled}
            onChange={(e) =>
              setForm({ ...form, clientRegistrationEnabled: e.target.checked })
            }
            className={checkboxClass}
          />
          <label
            htmlFor="clientRegistrationEnabled"
            className="text-sm font-medium text-muted"
          >
            {t('clientRegistration.enable')}
          </label>
        </div>
        <p className="ms-6 -mt-4 text-xs text-subtle">
          {rich('clientRegistration.enableHint', {
            link: (chunks) => (
              <Link
                to={`/console/realms/${realm.name}/initial-access-tokens`}
                className="text-accent hover:underline"
              >
                {chunks}
              </Link>
            ),
            field: <code>registration_endpoint</code>,
          })}
        </p>

        {form.clientRegistrationEnabled && (
          <div>
            <span className="mb-1.5 block text-sm font-medium text-muted">
              {t('clientRegistration.endpoint')}
            </span>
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
            {...field('clientRegistrationOpen')}
            checked={form.clientRegistrationOpen}
            onChange={(e) =>
              setForm({ ...form, clientRegistrationOpen: e.target.checked })
            }
            className={checkboxClass}
          />
          <label
            htmlFor="clientRegistrationOpen"
            className="text-sm font-medium text-muted"
          >
            {t('clientRegistration.open')}
          </label>
        </div>
        <p className="ms-6 -mt-4 text-xs text-subtle">
          {t('clientRegistration.openHint')}
        </p>
      </div>

      <div className="space-y-6 border-t border-line pt-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">
            {t('clientRegistration.policy.title')}
          </h2>
          <p className="mt-1 text-sm text-subtle">
            {t('clientRegistration.policy.description')}
          </p>
        </div>

        <fieldset>
          <legend className="mb-1.5 block text-sm font-medium text-muted">
            {t('clientRegistration.policy.grantTypes')}
          </legend>
          <div className="space-y-2">
            {REGISTRATION_GRANT_TYPES.map((g) => (
              <div key={g.value} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id={`dcr-grant-${g.value}`}
                  {...field('clientRegistrationGrantTypes')}
                  checked={form.clientRegistrationGrantTypes.includes(g.value)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      clientRegistrationGrantTypes: toggle(
                        form.clientRegistrationGrantTypes,
                        g.value,
                        e.target.checked,
                      ),
                    })
                  }
                  className={checkboxClass}
                />
                <label
                  htmlFor={`dcr-grant-${g.value}`}
                  className="text-sm text-muted"
                >
                  {t(g.label)}
                </label>
              </div>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-1.5 block text-sm font-medium text-muted">
            {t('clientRegistration.policy.authMethods')}
          </legend>
          <div className="space-y-2">
            {REGISTRATION_AUTH_METHODS.map((m) => (
              <div key={m.value} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id={`dcr-auth-${m.value}`}
                  {...field('clientRegistrationAuthMethods')}
                  checked={form.clientRegistrationAuthMethods.includes(m.value)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      clientRegistrationAuthMethods: toggle(
                        form.clientRegistrationAuthMethods,
                        m.value,
                        e.target.checked,
                      ),
                    })
                  }
                  className={checkboxClass}
                />
                <label
                  htmlFor={`dcr-auth-${m.value}`}
                  className="text-sm text-muted"
                >
                  <Ltr>{m.value}</Ltr>
                  {m.note && <> ({t(m.note)})</>}
                </label>
              </div>
            ))}
          </div>
        </fieldset>

        <div>
          <label
            htmlFor="clientRegistrationRedirectHosts"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('clientRegistration.policy.redirectHosts')}
          </label>
          <textarea
            id="clientRegistrationRedirectHosts"
            rows={3}
            {...field('clientRegistrationRedirectHosts')}
            value={form.redirectHosts}
            onChange={(e) =>
              setForm({ ...form, redirectHosts: e.target.value })
            }
            placeholder={t(
              'clientRegistration.policy.redirectHostsPlaceholder',
            )}
            dir="ltr"
            className={textareaClass}
          />
          <p className="mt-1 text-xs text-subtle">
            {rich('clientRegistration.policy.redirectHostsHint', {
              wildcard: <code>*.example.com</code>,
            })}
          </p>
        </div>

        <div>
          <label
            htmlFor="clientRegistrationScopes"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('clientRegistration.policy.scopes')}
          </label>
          <textarea
            id="clientRegistrationScopes"
            rows={3}
            {...field('clientRegistrationScopes')}
            value={form.scopes}
            onChange={(e) => setForm({ ...form, scopes: e.target.value })}
            placeholder={t('clientRegistration.policy.scopesPlaceholder')}
            dir="ltr"
            className={textareaClass}
          />
          <p className="mt-1 text-xs text-subtle">
            {t('clientRegistration.policy.scopesHint')}
          </p>
        </div>
      </div>

      {footer}
    </form>
  );
}
