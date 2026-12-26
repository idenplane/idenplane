import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import {
  createProxyApplication,
  updateProxyApplication,
} from '../../api/proxyApplications';
import { getClients } from '../../api/clients';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormError } from '../clients/useFormError';
import { Alert, Button, EmptyState, QueryState } from '../../components/ui';
import type { ProxyApplication } from '../../types';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { splitLines } from '../../utils/redirectUris';
import AccessRuleFields from './AccessRuleFields';
import { suggestCookieDomain } from '../../utils/suggestCookieDomain';
import { useT } from '../../i18n';

const headers = [
  ['userHeader', 'detail.header.user', 'X-Forwarded-User'],
  ['emailHeader', 'detail.header.email', 'X-Forwarded-Email'],
  ['nameHeader', 'detail.header.name', 'X-Forwarded-Preferred-Username'],
  ['groupsHeader', 'detail.header.groups', 'X-Forwarded-Groups'],
] as const;

interface Props {
  name: string;
  application?: ProxyApplication;
  onClose: () => void;
}

export default function ProxyApplicationForm({
  name,
  application,
  onClose,
}: Props) {
  const canWrite = useCanWriteRealm(name);
  const navigate = useNavigate();
  const { t, rich } = useT('proxy-applications');
  const queryClient = useQueryClient();
  const notify = useNotify();

  const [slug, setSlug] = useState('');
  const [appName, setAppName] = useState(application?.name ?? '');
  const [selection, setSelection] = useState<string>();
  const [redirectUris, setRedirectUris] = useState(
    application?.allowedRedirectUris.join('\n') ?? '',
  );
  const [cookieDomain, setCookieDomain] = useState(
    application?.cookieDomain ?? '',
  );
  const [cookieTtl, setCookieTtl] = useState(
    String(application?.cookieTtl ?? 28800),
  );
  const [headerValues, setHeaderValues] = useState(() =>
    Object.fromEntries(
      headers.map(([key, , initial]) => [key, application?.[key] ?? initial]),
    ),
  );
  const [cookieDomainTouched, setCookieDomainTouched] = useState(false);
  const [allowedRoles, setAllowedRoles] = useState('');
  const [allowedGroups, setAllowedGroups] = useState('');
  const clientsQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['clients', name],
    queryFn: () => getClients(name),
  });

  const clients = clientsQuery.isSuccess ? clientsQuery.data : [];
  // The view carries the database FK. The write DTO takes the public OAuth client_id.
  const originalClient =
    clients.find((c) => c.id === application?.clientId)?.clientId ??
    application?.clientId;
  const clientId = selection ?? originalClient ?? '';
  const canSubmit =
    canWrite &&
    clients.length > 0 &&
    (!selection || clients.some((client) => client.clientId === selection));
  const mutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => {
      const settings = {
        name: appName,
        allowedRedirectUris: splitLines(redirectUris),
        cookieDomain,
        cookieTtl: Number(cookieTtl),
        ...headerValues,
      };
      if (application) {
        return updateProxyApplication(name, application.slug, {
          ...settings,
          ...(clientId === originalClient ? {} : { clientId }),
        });
      }
      return createProxyApplication(name, {
        ...settings,
        slug,
        clientId,
        allowedRoles: splitLines(allowedRoles),
        allowedGroups: splitLines(allowedGroups),
      });
    },
    onSuccess: (view) => {
      notify('success', [
        'proxy-applications',
        application ? 'detail.saved' : 'create.created',
      ]);
      void queryClient.invalidateQueries({
        queryKey: ['proxy-applications', name],
      });
      queryClient.setQueryData(
        ['proxy-application', name, view.application.slug],
        view,
      );
      if (application) onClose();
      else
        navigate(
          '/console/realms/' +
            name +
            '/proxy-applications/' +
            view.application.slug,
        );
    },
  });
  const {
    error,
    id,
    formId,
    field: validation,
  } = useFormError(
    mutation.error,
    t(application ? 'detail.updateFailed' : 'create.failed'),
  );
  /** Fill the cookie domain from the first redirect URI until the admin edits it themselves. */
  function handleRedirectUrisChange(value: string) {
    setRedirectUris(value);
    if (application || cookieDomainTouched) return;

    const first = value.split('\n')[0]?.trim();
    if (first) setCookieDomain(suggestCookieDomain(first));
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (canSubmit && clientId) mutation.mutate();
  }

  const field =
    'mt-1 block w-full rounded-md border border-line bg-surface px-3 py-2 text-sm text-fg shadow-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent';
  const label = 'block text-sm font-medium text-fg';
  const hint = 'mt-1 text-xs text-subtle';

  return (
    <form id={formId} onSubmit={handleSubmit}>
      {error && (
        <Alert id={id} className="mb-4">
          {error.message}
        </Alert>
      )}
      <fieldset
        className="space-y-6"
        disabled={!canWrite || mutation.isPending}
      >
        {!application && (
          <div>
            <label htmlFor="slug" className={label}>
              {t('form.slug')}
            </label>
            <input
              id="slug"
              {...validation('slug', error?.kind === 'conflict')}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              required
              pattern={'[a-z0-9][a-z0-9\\-]*'}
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
        )}

        <div>
          <label htmlFor="app-name" className={label}>
            {t('form.name')}
          </label>
          <input
            id="app-name"
            {...validation('name')}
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
            disabled={!clients.length}
            {...validation(
              'clientId',
              error?.kind === 'notFound' &&
                error.message.startsWith("Client '"),
            )}
            value={clientId}
            onChange={(e) => setSelection(e.target.value)}
            required
            className={field}
          >
            <option value="">{t('create.selectClient')}</option>
            {originalClient &&
              !clients.some((c) => c.clientId === originalClient) && (
                <option value={originalClient}>{originalClient}</option>
              )}
            {clients.map((c) => (
              <option key={c.id} value={c.clientId}>
                {c.clientId}
                {c.name ? ` — ${c.name}` : ''}
              </option>
            ))}
          </select>
          <QueryState
            query={clientsQuery}
            loading={t('common:status.loading')}
            failed={t('common:errors.loadFailed')}
            empty={
              !clients.length && <EmptyState title={t('form.clientsEmpty')} />
            }
          >
            <p className={hint}>{t('create.clientHint')}</p>
          </QueryState>
        </div>

        <div>
          <label htmlFor="redirect-uris" className={label}>
            {t('form.redirectUris')}
          </label>
          <textarea
            id="redirect-uris"
            {...validation(
              'allowedRedirectUris',
              error?.message.includes('is not a valid absolute URL'),
            )}
            value={redirectUris}
            onChange={(e) => handleRedirectUrisChange(e.target.value)}
            required
            rows={3}
            placeholder={'https://grafana.example.com/*'}
            dir="ltr"
            className={`${field} font-mono`}
          />
          <p className={hint}>
            {rich('create.redirectUrisHint', { wildcard: <code>/*</code> })}
          </p>
        </div>

        <div>
          <label htmlFor="cookie-domain" className={label}>
            {t('form.cookieDomain')}
          </label>
          <input
            id="cookie-domain"
            {...validation(
              'cookieDomain',
              error?.message.startsWith('cookieDomain '),
            )}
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
          <p className={hint}>
            {t(application ? 'form.cookieHint' : 'create.cookieDomainHint')}
          </p>
        </div>

        <div>
          <label className={label} htmlFor="cookie-ttl">
            {t('form.cookieTtl')}
          </label>
          <input
            id="cookie-ttl"
            {...validation('cookieTtl')}
            className={field}
            type="number"
            dir="ltr"
            required
            min={60}
            max={86400}
            value={cookieTtl}
            onChange={(e) => setCookieTtl(e.target.value)}
          />
        </div>
        <fieldset>
          <legend className={label}>{t('detail.headers')}</legend>
          <p className={hint}>{t('detail.headersHint')}</p>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            {headers.map(([key, title]) => (
              <div key={key}>
                <label htmlFor={key} className={label}>
                  {t(title)}
                </label>
                <input
                  id={key}
                  {...validation(key)}
                  value={headerValues[key]}
                  onChange={(e) =>
                    setHeaderValues({ ...headerValues, [key]: e.target.value })
                  }
                  dir="ltr"
                  required
                  pattern={'[A-Za-z0-9\\-]+'}
                  className={field}
                />
              </div>
            ))}
          </div>
        </fieldset>
        {!application && (
          <AccessRuleFields
            validation={validation}
            roles={allowedRoles}
            groups={allowedGroups}
            onRolesChange={setAllowedRoles}
            onGroupsChange={setAllowedGroups}
            fieldClass={field}
            labelClass={label}
            hintClass={hint}
          />
        )}
      </fieldset>
      <div className="mt-6 flex gap-3">
        <Button
          type="submit"
          loading={mutation.isPending}
          disabled={!canSubmit}
        >
          {t(application ? 'detail.save' : 'create.submit')}
        </Button>
        <Button
          variant="secondary"
          onClick={onClose}
          disabled={mutation.isPending}
        >
          {t('common:actions.cancel')}
        </Button>
      </div>
    </form>
  );
}
