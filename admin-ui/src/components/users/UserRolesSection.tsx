import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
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
import UserAssignments from './UserAssignments';
import { Ltr, QueryState, EmptyState } from '../ui';
import { useT } from '../../i18n';

type UserRolesSectionProps = {
  realmName: string;
  userId: string;
};

export default function UserRolesSection({
  realmName,
  userId,
}: UserRolesSectionProps) {
  const { t, rich } = useT('users');
  const [selectedClientId, setSelectedClientId] = useState('');
  const clients = useQuery({
    queryKey: ['clients', realmName],
    queryFn: () => getClients(realmName),
    meta: { feedback: 'local' },
  });
  const allClients = clients.data;
  const query = useQuery({
    queryKey: ['userEffectiveRoles', realmName, userId],
    queryFn: () => getUserEffectiveRoles(realmName, userId),
    meta: { feedback: 'local' },
  });
  const effective = query.data;
  return (
    <>
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('roles.title')}</h2>
        <h3 className="text-sm font-medium text-muted">
          {t('roles.assigned')}
        </h3>
        <UserAssignments
          kind="roles"
          realmName={realmName}
          userId={userId}
          assignedKey={['userRoles', realmName, userId]}
          availableKey={['roles', realmName]}
          getAssigned={() => getUserRealmRoles(realmName, userId)}
          getAvailable={() => getRealmRoles(realmName)}
          add={(role) => assignUserRealmRoles(realmName, userId, [role])}
          remove={(role) => removeUserRealmRoles(realmName, userId, [role])}
        />
      </div>
      {/* Client Role Mappings */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">
          {t('clientRoles.title')}
        </h2>

        <QueryState
          query={clients}
          loading={t('common:status.loading')}
          failed={t('clientRoles.clientsFailed')}
          empty={
            !allClients?.length && (
              <EmptyState title={t('clientRoles.noClients')} />
            )
          }
        >
          <div>
            <label
              htmlFor="field-user-client"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('clientRoles.client')}
            </label>
            <select
              id="field-user-client"
              value={selectedClientId}
              onChange={(e) => {
                setSelectedClientId(e.target.value);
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

          {selectedClientId && (
            <>
              <h3 className="text-sm font-medium text-muted">
                {rich('clientRoles.assignedFor', {
                  b: (chunks) => (
                    <span className="font-semibold">{chunks}</span>
                  ),
                  clientId: <Ltr>{selectedClientId}</Ltr>,
                })}
              </h3>
              <UserAssignments
                key={selectedClientId}
                kind="clientRoles"
                realmName={realmName}
                userId={userId}
                assignedKey={[
                  'userClientRoles',
                  realmName,
                  userId,
                  selectedClientId,
                ]}
                availableKey={['clientRoles', realmName, selectedClientId]}
                getAssigned={() =>
                  getUserClientRoles(realmName, userId, selectedClientId)
                }
                getAvailable={() => getClientRoles(realmName, selectedClientId)}
                add={(role) =>
                  assignUserClientRoles(realmName, userId, selectedClientId, [
                    role,
                  ])
                }
                remove={(role) =>
                  removeUserClientRoles(realmName, userId, selectedClientId, [
                    role,
                  ])
                }
              />
            </>
          )}
        </QueryState>
      </div>
      {/* Effective roles */}
      <div className="space-y-3 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">
          {t('effective.title')}
        </h2>
        <p className="text-sm text-subtle">{t('effective.description')}</p>
        <QueryState
          query={query}
          loading={t('common:status.loading')}
          failed={t('effective.loadFailed')}
          empty={
            !effective?.realmRoles.length &&
            !Object.keys(effective?.clientRoles ?? {}).length && (
              <p className="text-sm text-subtle">{t('effective.none')}</p>
            )
          }
        >
          {effective && (
            <div className="flex flex-wrap gap-2">
              {effective.realmRoles.map((role) => (
                <span
                  key={role}
                  className="rounded-full bg-sunken px-3 py-1 text-sm text-muted"
                >
                  {role}
                </span>
              ))}
              {Object.entries(effective.clientRoles).flatMap(
                ([client, roles]) =>
                  roles.map((role) => (
                    <span
                      key={client + '/' + role}
                      className="rounded-full bg-sunken px-3 py-1 text-sm text-muted"
                    >
                      {client} / {role}
                    </span>
                  )),
              )}
            </div>
          )}
        </QueryState>
      </div>
    </>
  );
}
