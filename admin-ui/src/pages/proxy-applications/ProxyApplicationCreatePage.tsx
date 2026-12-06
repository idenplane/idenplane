import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import { createProxyApplication } from '../../api/proxyApplications';
import { getClients } from '../../api/clients';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { splitLines } from '../../utils/redirectUris';
import AccessRuleFields from './AccessRuleFields';
import { suggestCookieDomain } from '../../utils/suggestCookieDomain';
import { useT } from '../../i18n';

export default function ProxyApplicationCreatePage() {
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const { t, rich } = useT('proxy-applications');
  const queryClient = useQueryClient();

  const [slug, setSlug] = useState('');
  const [appName, setAppName] = useState('');
  const [clientId, setClientId] = useState('');
  const [redirectUris, setRedirectUris] = useState('');
  const [cookieDomain, setCookieDomain] = useState('');
  const [cookieDomainTouched, setCookieDomainTouched] = useState(false);
  const [allowedRoles, setAllowedRoles] = useState('');
  const [allowedGroups, setAllowedGroups] = useState('');
  const [error, setError] = useState<string | null>(null);

  const { data: clients } = useQuery({
    queryKey: ['clients', name],
    queryFn: () => getClients(name!),
    enabled: !!name,
  });

  const mutation = useMutation({
    mutationFn: () =>
      createProxyApplication(name!, {
        slug,
        name: appName,
        clientId,
        allowedRedirectUris: splitLines(redirectUris),
        cookieDomain,
        allowedRoles: splitLines(allowedRoles),
        allowedGroups: splitLines(allowedGroups),
      }),
    onSuccess: (view) => {
      void queryClient.invalidateQueries({
        queryKey: ['proxy-applications', name],
      });
      navigate(
        `/console/realms/${name}/proxy-applications/${view.application.slug}`,
      );
    },
    onError: (e) =>
      setError(getErrorMessage(e, t('create.failed'))),
  });

  /** Fill the cookie domain from the first redirect URI until the admin edits it themselves. */
  function handleRedirectUrisChange(value: string) {
    setRedirectUris(value);
    if (cookieDomainTouched) return;

    const first = value.split('\n')[0]?.trim();
    if (first) setCookieDomain(suggestCookieDomain(first));
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    mutation.mutate();
  }

  const field =
    'mt-1 block w-full rounded-md border border-line bg-surface px-3 py-2 text-sm text-fg shadow-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent';
  const label = 'block text-sm font-medium text-fg';
  const hint = 'mt-1 text-xs text-subtle';

  return (
    <div className="max-w-2xl">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-fg">{t('create.title')}</h1>
        <p className="mt-1 text-sm text-subtle">{t('create.subtitle')}</p>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-6 rounded-md bg-danger-soft p-4 text-sm text-danger-fg"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        <div>
          <label htmlFor="slug" className={label}>
            {t('form.slug')}
          </label>
          <input
            id="slug"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            required
            pattern="[a-z0-9][a-z0-9-]*"
            placeholder={t('create.slugPlaceholder')}
            dir="ltr"
            className={field}
          />
          <p className={hint}>
            {rich('create.slugHint', {
              path: (
                <code>
                  /realms/{name}/proxy/{slug || '<slug>'}/verify
                </code>
              ),
            })}
          </p>
        </div>

        <div>
          <label htmlFor="app-name" className={label}>
            {t('form.name')}
          </label>
          <input
            id="app-name"
            value={appName}
            onChange={(e) => setAppName(e.target.value)}
            required
            placeholder={t('create.namePlaceholder')}
            className={field}
          />
        </div>

        <div>
          <label htmlFor="client-id" className={label}>
            {t('form.client')}
          </label>
          <select
            id="client-id"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            required
            className={field}
          >
            <option value="">{t('create.selectClient')}</option>
            {clients?.map((c) => (
              <option key={c.id} value={c.clientId}>
                {c.clientId}
                {c.name ? ` — ${c.name}` : ''}
              </option>
            ))}
          </select>
          <p className={hint}>{t('create.clientHint')}</p>
        </div>

        <div>
          <label htmlFor="redirect-uris" className={label}>
            {t('form.redirectUris')}
          </label>
          <textarea
            id="redirect-uris"
            value={redirectUris}
            onChange={(e) => handleRedirectUrisChange(e.target.value)}
            required
            rows={3}
            placeholder={'https://grafana.example.com/*'}
            dir="ltr"
            className={`${field} font-mono`}
          />
          <p className={hint}>{rich('create.redirectUrisHint', { wildcard: <code>/*</code> })}</p>
        </div>

        <div>
          <label htmlFor="cookie-domain" className={label}>
            {t('form.cookieDomain')}
          </label>
          <input
            id="cookie-domain"
            value={cookieDomain}
            onChange={(e) => {
              setCookieDomainTouched(true);
              setCookieDomain(e.target.value);
            }}
            required
            placeholder=".example.com"
            dir="ltr"
            className={field}
          />
          <p className={hint}>{t('create.cookieDomainHint')}</p>
        </div>

        <AccessRuleFields
          roles={allowedRoles}
          groups={allowedGroups}
          onRolesChange={setAllowedRoles}
          onGroupsChange={setAllowedGroups}
          fieldClass={field}
          labelClass={label}
          hintClass={hint}
        />

        <div className="flex gap-3">
          <button
            type="submit"
            disabled={mutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {mutation.isPending ? t('create.creating') : t('create.submit')}
          </button>
          <button
            type="button"
            onClick={() =>
              navigate(`/console/realms/${name}/proxy-applications`)
            }
            className="rounded-md border border-line px-4 py-2 text-sm font-medium text-fg hover:bg-hover"
          >
            {t('common:actions.cancel')}
          </button>
        </div>
      </form>
    </div>
  );
}
