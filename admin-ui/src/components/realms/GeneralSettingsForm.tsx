import { useFormSeed } from '../../hooks/useFormSeed';
import { useRealmSettings } from './useRealmSettings';
import { QueryState } from '../ui';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import type { Realm } from '../../types';
import { getUsers } from '../../api/users';
import { getClients } from '../../api/clients';
import { getRealmRoles } from '../../api/roles';
import { getGroups } from '../../api/groups';
import { getClientScopes } from '../../api/clientScopes';
import { getRealmSessions } from '../../api/sessions';
import { getIdentityProviders } from '../../api/identityProviders';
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

export default function GeneralSettingsForm({
  realm,
}: GeneralSettingsFormProps) {
  const { t } = useT('realms');
  const format = useFormat();
  const name = realm.name;

  const users = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['users', name],
    queryFn: () => getUsers(name),
  });

  const clients = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['clients', name],
    queryFn: () => getClients(name),
  });

  const roles = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['roles', name],
    queryFn: () => getRealmRoles(name),
  });

  const groups = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['groups', name],
    queryFn: () => getGroups(name),
  });

  const clientScopes = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['clientScopes', name],
    queryFn: () => getClientScopes(name),
  });

  const sessions = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['sessions', name],
    queryFn: () => getRealmSessions(name),
  });

  const identityProviders = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['identity-providers', name],
    queryFn: () => getIdentityProviders(name),
  });

  const [form, setForm] = useFormSeed(realm, seedFromRealm);

  const { formProps, field, footer } = useRealmSettings(
    realm.name,
    'general',
    form,
  );

  const quickLinks = [
    {
      to: `/console/realms/${name}/users`,
      label: t('general.links.users'),
      query: users,
      count: users.data?.total,
    },
    {
      to: `/console/realms/${name}/clients`,
      label: t('general.links.clients'),
      query: clients,
      count: clients.data?.length,
    },
    {
      to: `/console/realms/${name}/roles`,
      label: t('general.links.roles'),
      query: roles,
      count: roles.data?.length,
    },
    {
      to: `/console/realms/${name}/groups`,
      label: t('general.links.groups'),
      query: groups,
      count: groups.data?.length,
    },
    {
      to: `/console/realms/${name}/client-scopes`,
      label: t('general.links.clientScopes'),
      query: clientScopes,
      count: clientScopes.data?.length,
    },
    {
      to: `/console/realms/${name}/sessions`,
      label: t('general.links.sessions'),
      query: sessions,
      count: sessions.data?.length,
    },
    {
      to: `/console/realms/${name}/identity-providers`,
      label: t('general.links.identityProviders'),
      query: identityProviders,
      count: identityProviders.data?.length,
    },
  ];

  return (
    <div className="space-y-8">
      {/* Quick links */}
      <div className="grid gap-4 sm:grid-cols-3">
        {quickLinks.map((link) => (
          <div
            key={link.to}
            className="relative [&_[role=status]]:py-2 [&_button]:relative rounded-lg border border-line bg-surface p-4 shadow-sm transition-shadow hover:shadow-md"
          >
            <Link
              to={link.to}
              className="flex items-center justify-between gap-2 text-sm font-medium text-muted hover:text-accent after:absolute after:inset-0"
            >
              {link.label}
              <svg
                className="h-5 w-5 text-subtle rtl:-scale-x-100"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M9 5l7 7-7 7"
                />
              </svg>
            </Link>
            <QueryState
              query={link.query}
              loading={t('general.countLoading', { label: link.label })}
              failed={t('general.countFailed')}
            >
              <p className="text-2xl font-bold text-fg">
                {format.number(link.count ?? 0)}
              </p>
            </QueryState>
          </div>
        ))}
      </div>

      {/* General settings form */}
      <form
        {...formProps}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <h2 className="text-lg font-semibold text-fg">{t('general.title')}</h2>

        <div>
          <label
            htmlFor="realm-name"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('general.name')}
          </label>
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
          <label
            htmlFor="realm-display-name"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('general.displayName')}
          </label>
          <input
            id="realm-display-name"
            type="text"
            {...field('displayName')}
            value={form.displayName}
            onChange={(e) => setForm({ ...form, displayName: e.target.value })}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="enabled"
            {...field('enabled')}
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
              {...field('registrationAllowed')}
              checked={form.registrationAllowed}
              onChange={(e) =>
                setForm({ ...form, registrationAllowed: e.target.checked })
              }
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label
              htmlFor="registrationAllowed"
              className="text-sm font-medium text-muted"
            >
              {t('general.registration')}
            </label>
          </div>
          <p className="mt-1 ms-6 text-xs text-subtle">
            {t('general.registrationHint')}
          </p>
        </div>

        {footer}
      </form>
    </div>
  );
}
