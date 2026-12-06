import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import {
  getRealmRoles,
  getUserRealmRoles,
  assignUserRealmRoles,
  removeUserRealmRoles,
  getClientRoles,
  getUserClientRoles,
  assignUserClientRoles,
  removeUserClientRoles,
  getUserEffectiveRoles,
} from '../../api/roles';
import { getClients } from '../../api/clients';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { Ltr } from '../ui';
import { useT } from '../../i18n';

type UserRolesSectionProps = {
  realmName: string;
  userId: string;
};

export default function UserRolesSection({ realmName, userId }: UserRolesSectionProps) {
  const { t, rich } = useT('users');
  const canWrite = useCanWriteRealm(realmName);
  const [selectedRole, setSelectedRole] = useState('');
  const [selectedClientId, setSelectedClientId] = useState('');
  const [selectedClientRole, setSelectedClientRole] = useState('');

  const { data: allRoles } = useQuery({
    queryKey: ['roles', realmName],
    queryFn: () => getRealmRoles(realmName),
  });

  const { data: userRoles, refetch: refetchUserRoles } = useQuery({
    queryKey: ['userRoles', realmName, userId],
    queryFn: () => getUserRealmRoles(realmName, userId),
  });

  const { data: effective, refetch: refetchEffective } = useQuery({
    queryKey: ['userEffectiveRoles', realmName, userId],
    queryFn: () => getUserEffectiveRoles(realmName, userId),
  });

  const assignRoleMutation = useMutation({
    mutationFn: (roleName: string) => assignUserRealmRoles(realmName, userId, [roleName]),
    onSuccess: () => {
      refetchUserRoles();
      refetchEffective();
      setSelectedRole('');
    },
  });

  const removeRoleMutation = useMutation({
    mutationFn: (roleName: string) => removeUserRealmRoles(realmName, userId, [roleName]),
    onSuccess: () => {
      refetchUserRoles();
      refetchEffective();
    },
  });

  const { data: allClients } = useQuery({
    queryKey: ['clients', realmName],
    queryFn: () => getClients(realmName),
  });

  const { data: clientRoles } = useQuery({
    queryKey: ['clientRoles', realmName, selectedClientId],
    queryFn: () => getClientRoles(realmName, selectedClientId),
    enabled: !!selectedClientId,
  });

  const { data: userClientRoles, refetch: refetchUserClientRoles } = useQuery({
    queryKey: ['userClientRoles', realmName, userId, selectedClientId],
    queryFn: () => getUserClientRoles(realmName, userId, selectedClientId),
    enabled: !!selectedClientId,
  });

  const assignClientRoleMutation = useMutation({
    mutationFn: (roleName: string) =>
      assignUserClientRoles(realmName, userId, selectedClientId, [roleName]),
    onSuccess: () => {
      refetchUserClientRoles();
      refetchEffective();
      setSelectedClientRole('');
    },
  });

  const removeClientRoleMutation = useMutation({
    mutationFn: (roleName: string) =>
      removeUserClientRoles(realmName, userId, selectedClientId, [roleName]),
    onSuccess: () => {
      refetchUserClientRoles();
      refetchEffective();
    },
  });

  const assignedRoleNames = new Set(userRoles?.map((r) => r.name) ?? []);
  const availableRoles = allRoles?.filter((r) => !assignedRoleNames.has(r.name)) ?? [];

  const assignedClientRoleNames = new Set(userClientRoles?.map((r) => r.name) ?? []);
  const availableClientRoles = clientRoles?.filter((r) => !assignedClientRoleNames.has(r.name)) ?? [];

  return (
    <>
      {/* Role Mappings */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('roles.title')}</h2>

        {/* Assigned roles */}
        <div>
          <h3 className="mb-2 text-sm font-medium text-muted">{t('roles.assigned')}</h3>
          {userRoles && userRoles.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {userRoles.map((role) => (
                <span
                  key={role.id}
                  className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-3 py-1 text-sm font-medium text-accent"
                >
                  {role.name}
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => removeRoleMutation.mutate(role.name)}
                      aria-label={t('roles.remove', { role: role.name })}
                      className="ms-1 text-accent hover:text-accent"
                    >
                      <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  )}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-sm text-subtle">{t('roles.none')}</p>
          )}
        </div>

        {/* Add role */}
        {canWrite && availableRoles.length > 0 && (
          <div className="flex items-end gap-3 border-t border-line pt-4">
            <div className="flex-1">
              <label htmlFor="field-user-addRole" className="mb-1.5 block text-sm font-medium text-muted">
                {t('roles.add')}
              </label>
              <select
                id="field-user-addRole"
                value={selectedRole}
                onChange={(e) => setSelectedRole(e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="">{t('roles.selectRole')}</option>
                {availableRoles.map((role) => (
                  <option key={role.id} value={role.name}>
                    {role.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => selectedRole && assignRoleMutation.mutate(selectedRole)}
              disabled={!selectedRole || assignRoleMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {t('roles.assign')}
            </button>
          </div>
        )}
      </div>

      {/* Client Role Mappings */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('clientRoles.title')}</h2>

        {/* Client selector */}
        <div>
          <label htmlFor="field-user-client" className="mb-1.5 block text-sm font-medium text-muted">{t('clientRoles.client')}</label>
          <select
            id="field-user-client"
            value={selectedClientId}
            onChange={(e) => {
              setSelectedClientId(e.target.value);
              setSelectedClientRole('');
            }}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          >
            <option value="">{t('clientRoles.selectClient')}</option>
            {allClients?.map((client) => (
              <option key={client.id} value={client.clientId}>
                {client.clientId}
              </option>
            ))}
          </select>
        </div>

        {/* Client roles (shown when a client is selected) */}
        {selectedClientId && (
          <>
            <div>
              <h3 className="mb-2 text-sm font-medium text-muted">
                {rich('clientRoles.assignedFor', {
                  b: (chunks) => <span className="font-semibold text-fg">{chunks}</span>,
                  clientId: <Ltr>{selectedClientId}</Ltr>,
                })}
              </h3>
              {userClientRoles && userClientRoles.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {userClientRoles.map((role) => (
                    <span
                      key={role.id}
                      className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-3 py-1 text-sm font-medium text-violet-700"
                    >
                      {role.name}
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => removeClientRoleMutation.mutate(role.name)}
                          aria-label={t('roles.remove', { role: role.name })}
                          className="ms-1 text-violet-400 hover:text-violet-600"
                        >
                          <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-subtle">{t('clientRoles.none')}</p>
              )}
            </div>

            {/* Add client role */}
            {canWrite && availableClientRoles.length > 0 && (
              <div className="flex items-end gap-3 border-t border-line pt-4">
                <div className="flex-1">
                  <label htmlFor="field-user-addClientRole" className="mb-1.5 block text-sm font-medium text-muted">
                    {t('clientRoles.add')}
                  </label>
                  <select
                    id="field-user-addClientRole"
                    value={selectedClientRole}
                    onChange={(e) => setSelectedClientRole(e.target.value)}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  >
                    <option value="">{t('roles.selectRole')}</option>
                    {availableClientRoles.map((role) => (
                      <option key={role.id} value={role.name}>
                        {role.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => selectedClientRole && assignClientRoleMutation.mutate(selectedClientRole)}
                  disabled={!selectedClientRole || assignClientRoleMutation.isPending}
                  className="rounded-md bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-50"
                >
                  {t('roles.assign')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
      {/* Effective roles */}
      <div className="space-y-3 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('effective.title')}</h2>
        <p className="text-sm text-subtle">
          {t('effective.description')}
        </p>
        {effective && (effective.realmRoles.length > 0 || Object.keys(effective.clientRoles).length > 0) ? (
          <div className="flex flex-wrap gap-2">
            {effective.realmRoles.map((role) => (
              <span key={role} className="rounded-full bg-sunken px-3 py-1 text-sm text-muted">
                {role}
              </span>
            ))}
            {Object.entries(effective.clientRoles).flatMap(([client, roles]) =>
              roles.map((role) => (
                <span key={client + '/' + role} className="rounded-full bg-sunken px-3 py-1 text-sm text-muted">
                  {client} / {role}
                </span>
              )),
            )}
          </div>
        ) : (
          <p className="text-sm text-subtle">{t('effective.none')}</p>
        )}
      </div>
    </>
  );
}
