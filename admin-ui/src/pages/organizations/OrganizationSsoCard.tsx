import { useState, type FormEvent } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  updateOrganization,
  getOrgSsoConnections,
  createOrgSsoConnection,
  updateOrgSsoConnection,
  deleteOrgSsoConnection,
} from '../../api/organizations';
import type { Organization } from '../../api/organizations';
import { getIdentityProviders } from '../../api/identityProviders';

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
export default function OrganizationSsoCard({ realmName, slug, org, canWrite }: Props) {
  const queryClient = useQueryClient();

  const { data: connections } = useQuery({
    queryKey: ['org-sso-connections', realmName, slug],
    queryFn: () => getOrgSsoConnections(realmName, slug),
  });
  const { data: idps } = useQuery({
    queryKey: ['identity-providers', realmName],
    queryFn: () => getIdentityProviders(realmName),
  });

  const [settings, setSettings] = useState({
    ssoRedirectByEmailDomain: org.ssoRedirectByEmailDomain ?? false,
    autoAssignMembers: org.autoAssignMembers ?? false,
  });
  const [seededOrg, setSeededOrg] = useState(org);
  if (org !== seededOrg) {
    setSeededOrg(org);
    setSettings({
      ssoRedirectByEmailDomain: org.ssoRedirectByEmailDomain ?? false,
      autoAssignMembers: org.autoAssignMembers ?? false,
    });
  }
  const [linkAlias, setLinkAlias] = useState('');

  const invalidateConnections = () =>
    queryClient.invalidateQueries({ queryKey: ['org-sso-connections', realmName, slug] });

  const settingsMutation = useMutation({
    mutationFn: () => updateOrganization(realmName, slug, settings),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['organization', realmName, slug] });
    },
  });

  const linkMutation = useMutation({
    mutationFn: () => {
      const idp = idps?.find((i) => i.alias === linkAlias);
      return createOrgSsoConnection(realmName, slug, {
        type: idp?.providerType === 'saml' ? 'saml' : 'oidc',
        name: idp?.displayName || linkAlias,
        config: {},
        identityProviderAlias: linkAlias,
      });
    },
    onSuccess: () => {
      setLinkAlias('');
      invalidateConnections();
    },
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      updateOrgSsoConnection(realmName, slug, id, { enabled }),
    onSuccess: invalidateConnections,
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => deleteOrgSsoConnection(realmName, slug, id),
    onSuccess: invalidateConnections,
  });

  function handleSettings(e: FormEvent) {
    e.preventDefault();
    settingsMutation.mutate();
  }

  function handleLink(e: FormEvent) {
    e.preventDefault();
    if (linkAlias) linkMutation.mutate();
  }

  const domains = org.verifiedDomains ?? [];
  const linked = (connections ?? []).filter((c) => c.identityProviderAlias);
  const routable = linked.some((c) => c.enabled);

  return (
    <div className="rounded-lg border border-line bg-surface shadow-sm" data-testid="org-sso-card">
      <div className="border-b border-line px-6 py-4">
        <h2 className="text-lg font-semibold text-fg">Single sign-on</h2>
        <p className="mt-1 text-sm text-subtle">
          Users whose email address is in a verified domain can be sent to the organization&apos;s
          identity provider instead of being asked for a password.
        </p>
      </div>

      <div className="space-y-4 px-6 py-4">
        <div>
          <h3 className="mb-1 text-sm font-semibold text-muted">Verified domains</h3>
          {domains.length > 0 ? (
            <ul className="flex flex-wrap gap-2" aria-label="Verified domains">
              {domains.map((d) => (
                <li key={d} className="rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-muted">
                  {d}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-subtle">
              No verified domains yet. Verify one with{' '}
              <code>POST /admin/realms/{realmName}/organizations/{slug}/verify-domain</code> (DNS TXT
              record).
            </p>
          )}
        </div>

        <div>
          <h3 className="mb-2 text-sm font-semibold text-muted">Identity providers</h3>
          {connections && connections.length > 0 ? (
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-3 py-2 text-start text-xs font-medium uppercase tracking-wider text-subtle">Connection</th>
                  <th className="px-3 py-2 text-start text-xs font-medium uppercase tracking-wider text-subtle">Identity provider</th>
                  <th className="px-3 py-2 text-start text-xs font-medium uppercase tracking-wider text-subtle">Enabled</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {connections.map((c) => (
                  <tr key={c.id}>
                    <td className="px-3 py-2 text-sm text-fg">{c.name}</td>
                    <td className="px-3 py-2 text-sm text-subtle">
                      {c.identityProviderAlias ?? 'Not linked'}
                    </td>
                    <td className="px-3 py-2 text-sm">
                      <input
                        type="checkbox"
                        aria-label={`Enable ${c.name}`}
                        checked={c.enabled}
                        disabled={!canWrite || toggleMutation.isPending}
                        onChange={(e) => toggleMutation.mutate({ id: c.id, enabled: e.target.checked })}
                        className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                      />
                    </td>
                    <td className="px-3 py-2 text-end">
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => removeMutation.mutate(c.id)}
                          className="rounded-md border border-danger-soft px-2 py-1 text-xs font-medium text-danger-fg hover:bg-danger-soft"
                        >
                          Remove
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-xs text-subtle">No SSO connection yet.</p>
          )}

          <form onSubmit={handleLink} className="mt-3 flex items-end gap-3">
            <div>
              <label htmlFor="field-org-link-idp" className="mb-1 block text-xs font-medium text-muted">
                Link an identity provider
              </label>
              <select
                id="field-org-link-idp"
                value={linkAlias}
                onChange={(e) => setLinkAlias(e.target.value)}
                className={SELECT_CLS}
              >
                <option value="">Select…</option>
                {(idps ?? []).map((idp) => (
                  <option key={idp.alias} value={idp.alias}>
                    {idp.displayName ? `${idp.displayName} (${idp.alias})` : idp.alias}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              disabled={!canWrite || !linkAlias || linkMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {linkMutation.isPending ? 'Linking...' : 'Link'}
            </button>
          </form>
          {linkMutation.isError && (
            <div className="mt-2 rounded-md bg-danger-soft p-2 text-xs text-danger-fg">
              Failed to link the identity provider.
            </div>
          )}
        </div>

        <form onSubmit={handleSettings} className="space-y-3 border-t border-line pt-4">
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              id="field-org-ssoRedirect"
              checked={settings.ssoRedirectByEmailDomain}
              onChange={(e) =>
                setSettings((s) => ({ ...s, ssoRedirectByEmailDomain: e.target.checked }))
              }
              className="mt-0.5 h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <span className="text-sm">
              <span className="font-medium text-muted">Redirect to SSO when the email domain matches</span>
              <span className="block text-xs text-subtle">
                On the sign-in page, an address in a verified domain goes to the linked identity
                provider; no password is asked for.
              </span>
            </span>
          </label>
          {settings.ssoRedirectByEmailDomain && (domains.length === 0 || !routable) && (
            <p className="text-xs text-warning-fg" role="note">
              Nothing is redirected until the organization has a verified domain and an enabled,
              linked identity provider.
            </p>
          )}
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              id="field-org-autoAssign"
              checked={settings.autoAssignMembers}
              onChange={(e) => setSettings((s) => ({ ...s, autoAssignMembers: e.target.checked }))}
              className="mt-0.5 h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <span className="text-sm">
              <span className="font-medium text-muted">Add users as members automatically</span>
              <span className="block text-xs text-subtle">
                Users with a verified email address in a verified domain, or who sign in through a
                linked identity provider, join as members.
              </span>
            </span>
          </label>
          {settingsMutation.isSuccess && (
            <div className="rounded-md bg-success-soft p-2 text-xs text-success-fg">Saved.</div>
          )}
          {settingsMutation.isError && (
            <div className="rounded-md bg-danger-soft p-2 text-xs text-danger-fg">
              Failed to save the single sign-on settings.
            </div>
          )}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!canWrite || settingsMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {settingsMutation.isPending ? 'Saving...' : 'Save single sign-on'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
