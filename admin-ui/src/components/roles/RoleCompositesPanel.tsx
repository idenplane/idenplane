import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getRealmRoles,
  getClientRoles,
  getRoleComposites,
  addRoleComposites,
  removeRoleComposites,
  type ContainedRole,
} from '../../api/roles';
import { getClients } from '../../api/clients';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import ConfirmDialog from '../ConfirmDialog';
import { Alert, Button, Icons, QueryState, Switch } from '../ui';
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
  const notify = useNotify();
  const [target, setTarget] = useState<ContainedRole | null>(null);
  const [turnedOn, setTurnedOn] = useState(false);
  const [source, setSource] = useState('');
  const [selected, setSelected] = useState('');
  const compositesKey = [
    'roleComposites',
    realmName,
    owner?.id ?? '',
    roleName,
  ];

  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: compositesKey,
    queryFn: () => getRoleComposites(realmName, roleName, owner?.id),
  });
  const contained = query.data;
  const composite = (contained?.length ?? 0) > 0;
  const showPicker = composite || turnedOn;

  const realmRoles = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['roles', realmName],
    queryFn: () => getRealmRoles(realmName),
    enabled: showPicker && canWrite && !source,
  });
  const clients = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['clients', realmName],
    queryFn: () => getClients(realmName),
    enabled: showPicker && canWrite,
  });
  const clientRoles = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['clientRoles', realmName, source],
    queryFn: () => getClientRoles(realmName, source),
    enabled: showPicker && canWrite && !!source,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: compositesKey });
    queryClient.invalidateQueries({
      queryKey: ['userEffectiveRoles', realmName],
    });
    queryClient.invalidateQueries({ queryKey: ['users', realmName] });
    queryClient.invalidateQueries({
      queryKey: owner ? ['clientRoles', realmName] : ['roles', realmName],
    });
  };

  const body = (name: string, clientId: string) =>
    clientId
      ? { clientRoles: [{ clientId, roles: [name] }] }
      : { realmRoles: [name] };

  const addMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      addRoleComposites(realmName, roleName, body(selected, source), owner?.id),
    onSuccess: () => {
      notify('success', ['roles', 'composites.added']);
      setSelected('');
      refresh();
    },
  });
  const removeMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (role: ContainedRole) =>
      removeRoleComposites(
        realmName,
        roleName,
        body(role.name, role.client?.clientId ?? ''),
        owner?.id,
      ),
    onSuccess: () => {
      notify('success', ['roles', 'composites.removed']);
      refresh();
    },
  });

  const containedKeys = new Set(
    contained?.map((r) => `${r.client?.clientId ?? ''}/${r.name}`) ?? [],
  );
  // Never the role itself.
  const ownSource = owner?.clientId ?? '';
  const roles = source ? clientRoles : realmRoles;
  const options = roles.data?.filter(
    (r) =>
      !(source === ownSource && r.name === roleName) &&
      !containedKeys.has(`${source}/${r.name}`),
  );

  const failure =
    addMutation.isError && !isAuthInterruption(addMutation.error)
      ? normalizeApiError(addMutation.error, {})
      : null;
  useEffect(() => {
    if (addMutation.isError && !isAuthInterruption(addMutation.error))
      document.getElementById('composite-role-' + roleName)?.focus();
  }, [addMutation.isError, addMutation.error, roleName]);
  return (
    <QueryState
      query={query}
      loading={t('composites.loading')}
      failed={t('composites.loadFailed')}
      notFound={t('users.notFound')}
    >
      <div className="space-y-4">
        <Switch
          checked={showPicker}
          onChange={setTurnedOn}
          disabled={!canWrite || composite || addMutation.isPending}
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
                  {contained?.map((role) => (
                    <span
                      key={role.id}
                      className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-3 py-1 text-sm font-medium text-accent"
                    >
                      {label(role)}
                      {canWrite && (
                        <Button
                          variant="ghost"
                          size="xs"
                          icon={Icons.X}
                          aria-label={t('composites.remove', {
                            role: label(role),
                          })}
                          loading={
                            removeMutation.isPending && target?.id === role.id
                          }
                          onClick={() => setTarget(role)}
                        />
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
                <QueryState
                  query={clients}
                  loading={t('common:status.loading')}
                  failed={t('composites.clientsFailed')}
                >
                  <div>
                    <label
                      htmlFor={`composite-source-${roleName}`}
                      className="mb-1.5 block text-sm font-medium text-muted"
                    >
                      {t('composites.rolesOf')}
                    </label>
                    <select
                      id={`composite-source-${roleName}`}
                      disabled={addMutation.isPending}
                      value={source}
                      onChange={(e) => {
                        addMutation.reset();
                        setSource(e.target.value);
                        setSelected('');
                      }}
                      className={selectClass}
                    >
                      <option value="">{t('composites.theRealm')}</option>
                      {clients.data?.map((c) => (
                        <option key={c.id} value={c.clientId}>
                          {t('composites.clientOption', {
                            clientId: c.clientId,
                          })}
                        </option>
                      ))}
                    </select>
                  </div>
                </QueryState>
                <QueryState
                  query={roles}
                  loading={t('list.loading')}
                  failed={t('list.loadFailed')}
                  empty={
                    !options?.length && (
                      <p className="text-sm text-muted">
                        {t('composites.noOptions')}
                      </p>
                    )
                  }
                >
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
                      disabled={addMutation.isPending}
                      aria-invalid={!!failure}
                      aria-describedby={
                        failure ? 'composite-error-' + roleName : undefined
                      }
                      onChange={(e) => {
                        setSelected(e.target.value);
                        addMutation.reset();
                      }}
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
                </QueryState>
                <Button
                  loading={addMutation.isPending}
                  onClick={() => addMutation.mutate()}
                  disabled={
                    !roles.isSuccess ||
                    !options?.some((role) => role.name === selected)
                  }
                >
                  {t('common:actions.add')}
                </Button>
              </div>
            )}
            {failure && (
              <Alert id={'composite-error-' + roleName}>
                {failure.message}
              </Alert>
            )}
          </>
        )}
        {canWrite && target && (
          <ConfirmDialog
            isOpen
            title={t('composites.remove', { role: label(target) })}
            message={t('composites.confirmRemove', {
              role: label(target),
              owner: roleName,
            })}
            onClose={() => setTarget(null)}
            onConfirm={() => removeMutation.mutateAsync(target)}
          />
        )}
      </div>
    </QueryState>
  );
}
