import { useActionMutation } from '../../hooks/useActionMutation';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useFormFeedback } from '../identity-providers/useFormFeedback';
import OrganizationDomains from './OrganizationDomains';
import OrganizationConnectionRow from './OrganizationConnectionRow';
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  updateOrganization,
  getOrgSsoConnections,
  createOrgSsoConnection,
} from '../../api/organizations';
import type { Organization } from '../../api/organizations';
import { getIdentityProviders } from '../../api/identityProviders';
import { Button, EmptyState, QueryState } from '../../components/ui';
import { useT } from '../../i18n';

const SELECT_CLS =
  'rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

interface Props {
  realmName: string;
  slug: string;
  org: Organization;
  canWrite: boolean;
}

/**
 * Single sign-on for an organization: its verified domains, the SSO
 * connections (each linked to a realm identity provider), home-realm
 * discovery and automatic membership.
 */
export default function OrganizationSsoCard({
  realmName,
  slug,
  org,
  canWrite,
}: Props) {
  const { t } = useT('organizations');
  const queryClient = useQueryClient();

  const connectionsQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['org-sso-connections', realmName, slug],
    queryFn: () => getOrgSsoConnections(realmName, slug),
  });
  const providersQuery = useQuery({
    enabled: canWrite,
    meta: { feedback: 'local' },
    queryKey: ['identity-providers', realmName],
    queryFn: () => getIdentityProviders(realmName),
  });

  const connections = connectionsQuery.data ?? [];
  const idps = providersQuery.data ?? [];
  const initialSettings = {
    ssoRedirectByEmailDomain: org.ssoRedirectByEmailDomain ?? false,
    autoAssignMembers: org.autoAssignMembers ?? false,
  };
  const [draft, setSettings] = useState<typeof initialSettings>();
  const settings = draft ?? initialSettings;
  const [linkAlias, setLinkAlias] = useState('');

  const settingsMutation = useActionMutation({
    success: ['organizations', 'sso.saved'],
    onError: markInlineFeedback,
    mutationFn: () => updateOrganization(realmName, slug, settings),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['organization', realmName, slug],
      });
      setSettings(undefined);
    },
  });
  const settingsFeedback = useFormFeedback(
    settingsMutation.error,
    t('sso.saveFailed'),
  );
  const selected = idps.find((i) => i.alias === linkAlias);
  const linkMutation = useActionMutation({
    success: ['organizations', 'sso.linked'],
    onError: markInlineFeedback,
    mutationFn: () =>
      createOrgSsoConnection(realmName, slug, {
        type: selected?.providerType.toLowerCase() === 'saml' ? 'saml' : 'oidc',
        name: selected?.displayName || linkAlias,
        config: {},
        identityProviderAlias: linkAlias,
      }),
    onSuccess: () => {
      setLinkAlias('');
      return queryClient.invalidateQueries({
        queryKey: ['org-sso-connections', realmName, slug],
      });
    },
  });
  const linkFeedback = useFormFeedback(linkMutation.error, t('sso.linkFailed'));

  function handleSettings(e: FormEvent) {
    e.preventDefault();
    if (canWrite) settingsMutation.mutate();
  }

  function handleLink(e: FormEvent) {
    e.preventDefault();
    if (canWrite && selected) linkMutation.mutate();
  }

  const domains = org.verifiedDomains ?? [];
  const routable = connections.some(
    (c) =>
      c.enabled &&
      c.identityProviderAlias &&
      (!providersQuery.isSuccess ||
        idps.some((p) => p.alias === c.identityProviderAlias && p.enabled)),
  );

  return (
    <div
      className="rounded-lg border border-line bg-surface shadow-sm"
      data-testid="org-sso-card"
    >
      <div className="border-b border-line px-6 py-4">
        <h2 className="text-lg font-semibold text-fg">{t('sso.title')}</h2>
        <p className="mt-1 text-sm text-subtle">{t('sso.description')}</p>
      </div>

      <div className="space-y-4 px-6 py-4">
        <OrganizationDomains
          realmName={realmName}
          slug={slug}
          domains={domains}
          canWrite={canWrite}
        />

        <div>
          <h3 className="mb-2 text-sm font-semibold text-muted">
            {t('sso.identityProviders')}
          </h3>
          <QueryState
            query={connectionsQuery}
            loading={t('common:status.loading')}
            failed={t('sso.loadFailed')}
            empty={
              connections.length === 0 && (
                <EmptyState title={t('sso.noConnection')} />
              )
            }
          >
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-line">
                <thead className="bg-sunken">
                  <tr>
                    <th className="px-3 py-2 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                      {t('sso.columns.connection')}
                    </th>
                    <th className="px-3 py-2 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                      {t('sso.columns.identityProvider')}
                    </th>
                    <th className="px-3 py-2 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                      {t('sso.columns.enabled')}
                    </th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {connections.map((c) => (
                    <OrganizationConnectionRow
                      key={c.id}
                      connection={c}
                      canWrite={canWrite}
                      realmName={realmName}
                      slug={slug}
                      providers={providersQuery.isSuccess ? idps : undefined}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </QueryState>
          {canWrite && (
            <QueryState
              query={providersQuery}
              loading={t('common:status.loading')}
              failed={t('sso.providersFailed')}
              empty={
                idps.length === 0 && <EmptyState title={t('sso.noProviders')} />
              }
            >
              <form
                onSubmit={handleLink}
                className="mt-3 flex flex-wrap items-end gap-3"
              >
                <div>
                  <label
                    htmlFor="field-org-link-idp"
                    className="mb-1 block text-xs font-medium text-muted"
                  >
                    {t('sso.linkIdp')}
                  </label>
                  <select
                    {...linkFeedback.field('identityProviderAlias')}
                    id="field-org-link-idp"
                    disabled={linkMutation.isPending}
                    value={linkAlias}
                    onChange={(e) => setLinkAlias(e.target.value)}
                    className={SELECT_CLS}
                  >
                    <option value="">{t('sso.select')}</option>
                    {idps.map((idp) => (
                      <option key={idp.alias} value={idp.alias}>
                        {idp.displayName
                          ? `${idp.displayName} (${idp.alias})`
                          : idp.alias}
                      </option>
                    ))}
                  </select>
                  {linkFeedback.message('identityProviderAlias')}
                </div>
                <Button
                  type="submit"
                  disabled={!selected}
                  loading={linkMutation.isPending}
                  loadingLabel={t('sso.linking')}
                >
                  {t('sso.link')}
                </Button>
              </form>
              {linkFeedback.summary}
            </QueryState>
          )}
        </div>

        <form
          onSubmit={handleSettings}
          className="space-y-3 border-t border-line pt-4"
        >
          <label className="flex items-start gap-2">
            <input
              {...settingsFeedback.field('ssoRedirectByEmailDomain')}
              type="checkbox"
              disabled={!canWrite || settingsMutation.isPending}
              id="field-org-ssoRedirect"
              checked={settings.ssoRedirectByEmailDomain}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  ssoRedirectByEmailDomain: e.target.checked,
                })
              }
              className="mt-0.5 h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            {settingsFeedback.message('ssoRedirectByEmailDomain')}
            <span className="text-sm">
              <span className="font-medium text-muted">
                {t('sso.redirect.label')}
              </span>
              <span className="block text-xs text-subtle">
                {t('sso.redirect.hint')}
              </span>
            </span>
          </label>
          {settings.ssoRedirectByEmailDomain &&
            (domains.length === 0 ||
              (connectionsQuery.isSuccess && !routable)) && (
              <p className="text-xs text-warning-fg" role="note">
                {t('sso.redirect.notRoutable')}
              </p>
            )}
          <label className="flex items-start gap-2">
            <input
              {...settingsFeedback.field('autoAssignMembers')}
              type="checkbox"
              disabled={!canWrite || settingsMutation.isPending}
              id="field-org-autoAssign"
              checked={settings.autoAssignMembers}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  autoAssignMembers: e.target.checked,
                })
              }
              className="mt-0.5 h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            {settingsFeedback.message('autoAssignMembers')}
            <span className="text-sm">
              <span className="font-medium text-muted">
                {t('sso.autoAssign.label')}
              </span>
              <span className="block text-xs text-subtle">
                {t('sso.autoAssign.hint')}
              </span>
            </span>
          </label>
          {settingsFeedback.summary}
          <div className="flex justify-end">
            <Button
              type="submit"
              disabled={!canWrite}
              loading={settingsMutation.isPending}
              loadingLabel={t('sso.saving')}
            >
              {t('sso.save')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
