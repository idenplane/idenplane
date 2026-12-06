import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Realm } from '../../types';
import { updateRealm } from '../../api/realms';
import { getUsers } from '../../api/users';
import { getClients } from '../../api/clients';
import { getRealmRoles } from '../../api/roles';
import { getGroups } from '../../api/groups';
import { getClientScopes } from '../../api/clientScopes';
import { getRealmSessions } from '../../api/sessions';
import { getIdentityProviders } from '../../api/identityProviders';
import { usePermissions } from '../../hooks/usePermissions';
import { useT, useFormat } from '../../i18n';

type GeneralSettingsFormProps = {
  realm: Realm;
};

function seedFromRealm(realm: Realm) {
  return {
    displayName: realm.displayName ?? '',
    enabled: realm.enabled,
    registrationAllowed: realm.registrationAllowed ?? true,
  };
}

export default function GeneralSettingsForm({ realm }: GeneralSettingsFormProps) {
  const { t } = useT('realms');
  const format = useFormat();
  const { canManageServer } = usePermissions();
  const queryClient = useQueryClient();
  const name = realm.name;

  const { data: users } = useQuery({
    queryKey: ['users', name],
    queryFn: () => getUsers(name),
  });

  const { data: clients } = useQuery({
    queryKey: ['clients', name],
    queryFn: () => getClients(name),
  });

  const { data: roles } = useQuery({
    queryKey: ['roles', name],
    queryFn: () => getRealmRoles(name),
  });

  const { data: groups } = useQuery({
    queryKey: ['groups', name],
    queryFn: () => getGroups(name),
  });

  const { data: clientScopes } = useQuery({
    queryKey: ['clientScopes', name],
    queryFn: () => getClientScopes(name),
  });

  const { data: sessions } = useQuery({
    queryKey: ['sessions', name],
    queryFn: () => getRealmSessions(name),
  });

  const { data: identityProviders } = useQuery({
    queryKey: ['identity-providers', name],
    queryFn: () => getIdentityProviders(name),
  });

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
        displayName: form.displayName,
        enabled: form.enabled,
        registrationAllowed: form.registrationAllowed,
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

  const quickLinks = [
    { to: `/console/realms/${name}/users`, label: t('general.links.users'), count: users?.total },
    { to: `/console/realms/${name}/clients`, label: t('general.links.clients'), count: clients?.length },
    { to: `/console/realms/${name}/roles`, label: t('general.links.roles'), count: roles?.length },
    { to: `/console/realms/${name}/groups`, label: t('general.links.groups'), count: groups?.length },
    { to: `/console/realms/${name}/client-scopes`, label: t('general.links.clientScopes'), count: clientScopes?.length },
    { to: `/console/realms/${name}/sessions`, label: t('general.links.sessions'), count: sessions?.length },
    { to: `/console/realms/${name}/identity-providers`, label: t('general.links.identityProviders'), count: identityProviders?.length },
  ];

  return (
    <div className="space-y-8">
      {/* Quick links */}
      <div className="grid gap-4 sm:grid-cols-3">
        {quickLinks.map((link) => (
          <Link
            key={link.to}
            to={link.to}
            className="flex items-center justify-between rounded-lg border border-line bg-surface p-4 shadow-sm hover:shadow-md transition-shadow"
          >
            <div>
              <p className="text-sm font-medium text-subtle">{link.label}</p>
              <p className="text-2xl font-bold text-fg">
                {link.count !== undefined ? format.number(link.count) : '-'}
              </p>
            </div>
            <svg className="h-5 w-5 text-subtle rtl:-scale-x-100" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>
        ))}
      </div>

      {/* General settings form */}
      <form onSubmit={handleSubmit} className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('general.title')}</h2>

        <div>
          <label htmlFor="realm-name" className="mb-1.5 block text-sm font-medium text-muted">{t('general.name')}</label>
          <input
            id="realm-name"
            type="text"
            value={realm.name}
            disabled
            dir="ltr"
            className="w-full rounded-md border border-line bg-sunken px-3 py-2 text-sm text-subtle"
          />
          <p className="mt-1 text-xs text-subtle">{t('general.nameHint')}</p>
        </div>

        <div>
          <label htmlFor="realm-display-name" className="mb-1.5 block text-sm font-medium text-muted">{t('general.displayName')}</label>
          <input
            id="realm-display-name"
            type="text"
            value={form.displayName}
            onChange={(e) => setForm({ ...form, displayName: e.target.value })}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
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
            {t('common:status.enabled')}
          </label>
        </div>

        <div>
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="registrationAllowed"
              checked={form.registrationAllowed}
              onChange={(e) => setForm({ ...form, registrationAllowed: e.target.checked })}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label htmlFor="registrationAllowed" className="text-sm font-medium text-muted">
              {t('general.registration')}
            </label>
          </div>
          <p className="mt-1 ms-6 text-xs text-subtle">{t('general.registrationHint')}</p>
        </div>

        {updateMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            {t('general.saved')}
          </div>
        )}
        {updateMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {t('general.saveFailed')}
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
    </div>
  );
}
