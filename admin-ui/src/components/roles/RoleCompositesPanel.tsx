import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getRealmRoles,
  getClientRoles,
  getRoleComposites,
  addRoleComposites,
  removeRoleComposites,
  type ContainedRole,
} from '../../api/roles';
import { getClients } from '../../api/clients';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { Switch } from '../ui';
import { useT } from '../../i18n';

type RoleCompositesPanelProps = {
  realmName: string;
  roleName: string;
  canWrite: boolean;
  /** Set for a client role: the client it belongs to (its id and client_id). */
  owner?: { id: string; clientId: string };
};

const selectClass =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

const label = (r: ContainedRole) =>
  r.client ? `${r.client.clientId} / ${r.name}` : r.name;

/**
 * A realm or client role's composite settings: the "Composite role" switch
 * and the roles it contains (realm roles and client roles), which its
 * holders get too, transitively.
 */
export default function RoleCompositesPanel({
  realmName,
  roleName,
  canWrite,
  owner,
}: RoleCompositesPanelProps) {
  const { t } = useT('roles');
  const queryClient = useQueryClient();
  const [turnedOn, setTurnedOn] = useState(false);
  const [source, setSource] = useState('');
  const [selected, setSelected] = useState('');
  const compositesKey = [
    'roleComposites',
    realmName,
    owner?.id ?? '',
    roleName,
  ];

  const { data: contained, isLoading } = useQuery({
    queryKey: compositesKey,
    queryFn: () => getRoleComposites(realmName, roleName, owner?.id),
  });
  const composite = (contained?.length ?? 0) > 0;
  const showPicker = composite || turnedOn;

  const { data: realmRoles } = useQuery({
    queryKey: ['roles', realmName],
    queryFn: () => getRealmRoles(realmName),
    enabled: showPicker && canWrite && !source,
  });
  const { data: clients } = useQuery({
    queryKey: ['clients', realmName],
    queryFn: () => getClients(realmName),
    enabled: showPicker && canWrite,
  });
  const { data: clientRoles } = useQuery({
    queryKey: ['clientRoles', realmName, source],
    queryFn: () => getClientRoles(realmName, source),
    enabled: showPicker && canWrite && !!source,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: compositesKey });
    queryClient.invalidateQueries({
      queryKey: owner ? ['clientRoles', realmName] : ['roles', realmName],
    });
  };

  const body = (name: string, clientId: string) =>
    clientId
      ? { clientRoles: [{ clientId, roles: [name] }] }
      : { realmRoles: [name] };

  const addMutation = useMutation({
    mutationFn: () =>
      addRoleComposites(realmName, roleName, body(selected, source), owner?.id),
    onSuccess: () => {
      setSelected('');
      refresh();
    },
  });
  const removeMutation = useMutation({
    mutationFn: (role: ContainedRole) =>
      removeRoleComposites(
        realmName,
        roleName,
        body(role.name, role.client?.clientId ?? ''),
        owner?.id,
      ),
    onSuccess: refresh,
  });

  const containedKeys = new Set(
    contained?.map((r) => `${r.client?.clientId ?? ''}/${r.name}`) ?? [],
  );
  // Never the role itself.
  const ownSource = owner?.clientId ?? '';
  const options = (source ? clientRoles : realmRoles)?.filter(
    (r) =>
      !(source === ownSource && r.name === roleName) &&
      !containedKeys.has(`${source}/${r.name}`),
  );

  if (isLoading)
    return <p className="text-sm text-subtle">{t('composites.loading')}</p>;

  return (
    <div className="space-y-4">
      <Switch
        checked={showPicker}
        onChange={setTurnedOn}
        disabled={!canWrite || composite}
        label={t('composites.switch')}
        hint={
          composite
            ? t('composites.hintOn', { role: roleName })
            : t('composites.hintOff', { role: roleName })
        }
      />

      {showPicker && (
        <>
          <div>
            <h3 className="mb-2 text-sm font-medium text-muted">
              {t('associatedRoles')}
            </h3>
            {composite ? (
              <div className="flex flex-wrap gap-2">
                {contained!.map((role) => (
                  <span
                    key={role.id}
                    className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-3 py-1 text-sm font-medium text-accent"
                  >
                    {label(role)}
                    {canWrite && (
                      <button
                        type="button"
                        aria-label={t('composites.remove', {
                          role: label(role),
                        })}
                        onClick={() => removeMutation.mutate(role)}
                        className="ms-1 text-accent hover:text-accent"
                      >
                        <svg
                          className="h-3.5 w-3.5"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          strokeWidth={2}
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M6 18L18 6M6 6l12 12"
                          />
                        </svg>
                      </button>
                    )}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-sm text-subtle">{t('composites.none')}</p>
            )}
          </div>

          {canWrite && (
            <div className="grid grid-cols-1 items-end gap-3 border-t border-line pt-4 md:grid-cols-[1fr_1fr_auto]">
              <div>
                <label
                  htmlFor={`composite-source-${roleName}`}
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('composites.rolesOf')}
                </label>
                <select
                  id={`composite-source-${roleName}`}
                  value={source}
                  onChange={(e) => {
                    setSource(e.target.value);
                    setSelected('');
                  }}
                  className={selectClass}
                >
                  <option value="">{t('composites.theRealm')}</option>
                  {clients?.map((c) => (
                    <option key={c.id} value={c.clientId}>
                      {t('composites.clientOption', { clientId: c.clientId })}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor={`composite-role-${roleName}`}
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('composites.roleToAdd')}
                </label>
                <select
                  id={`composite-role-${roleName}`}
                  value={selected}
                  onChange={(e) => setSelected(e.target.value)}
                  className={selectClass}
                >
                  <option value="">{t('composites.selectRole')}</option>
                  {options?.map((r) => (
                    <option key={r.id} value={r.name}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={() => addMutation.mutate()}
                disabled={!selected || addMutation.isPending}
                className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {t('common:actions.add')}
              </button>
            </div>
          )}

          {(addMutation.isError || removeMutation.isError) && (
            <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
              {getErrorMessage(
                addMutation.error ?? removeMutation.error,
                t('composites.updateFailed'),
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
