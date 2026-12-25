import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT } from '../../i18n';
import ConfirmDialog from '../ConfirmDialog';
import { Alert, Button, Icons, QueryState } from '../ui';

type Item = { id: string; name: string };
interface Props {
  realmName: string;
  userId: string;
  kind: 'groups' | 'roles' | 'clientRoles';
  assignedKey: string[];
  availableKey: string[];
  getAssigned: () => Promise<Item[]>;
  getAvailable: () => Promise<Item[]>;
  add: (value: string) => Promise<void>;
  remove: (value: string) => Promise<void>;
}

export default function UserAssignments({
  realmName,
  userId,
  kind,
  assignedKey,
  availableKey,
  getAssigned,
  getAvailable,
  add,
  remove,
}: Props) {
  const { t } = useT('users');
  const canWrite = useCanWriteRealm(realmName);
  const cache = useQueryClient();
  const notify = useNotify();
  const [selected, setSelected] = useState('');
  const [target, setTarget] = useState<Item | null>(null);
  const assigned = useQuery({
    queryKey: assignedKey,
    queryFn: getAssigned,
    meta: { feedback: 'local' },
  });
  const available = useQuery({
    queryKey: availableKey,
    queryFn: getAvailable,
    enabled: canWrite,
    meta: { feedback: 'local' },
  });

  const group = kind === 'groups';
  const id = group
    ? 'field-user-addToGroup'
    : kind === 'roles'
      ? 'field-user-addRole'
      : 'field-user-addClientRole';
  const valueOf = (row: Item) => (group ? row.id : row.name);
  const existing = new Set(assigned.data?.map(valueOf));
  const choices =
    available.data?.filter((row) => !existing.has(valueOf(row))) ?? [];
  const valid = choices.some((row) => valueOf(row) === selected);

  function refresh(value: string) {
    cache.invalidateQueries({ queryKey: assignedKey });
    cache.invalidateQueries({
      queryKey: ['userEffectiveRoles', realmName, userId],
    });
    cache.invalidateQueries({ queryKey: ['users', realmName] });
    if (group)
      cache.invalidateQueries({ queryKey: ['groupMembers', realmName, value] });
    if (kind === 'roles')
      cache.invalidateQueries({ queryKey: ['roleUsers', realmName, value] });
  }
  const assign = useActionMutation({
    feedback: 'local',
    mutationFn: add,
    onSuccess: (_, value) => {
      refresh(value);
      setSelected('');
      notify('success', ['users', group ? 'groups.added' : 'roles.added']);
    },
  });
  const unassign = useActionMutation({
    feedback: 'local',
    mutationFn: remove,
    onSuccess: (_, value) => {
      refresh(value);
      notify('success', ['users', group ? 'groups.removed' : 'roles.removed']);
    },
  });
  const failure =
    assign.isError && !isAuthInterruption(assign.error)
      ? normalizeApiError(assign.error, {})
      : null;
  useEffect(() => {
    if (assign.isError && !isAuthInterruption(assign.error))
      document.getElementById(id)?.focus();
  }, [assign.isError, assign.error, id]);

  return (
    <>
      <QueryState
        query={assigned}
        loading={t('common:status.loading')}
        failed={t(`${kind}.loadFailed`)}
        empty={
          !assigned.data?.length && (
            <p className="text-sm text-subtle">{t(`${kind}.none`)}</p>
          )
        }
      >
        <div className="flex flex-wrap gap-2">
          {assigned.data?.map((item) => (
            <span
              key={item.id}
              className="inline-flex items-center gap-1 rounded-full bg-active px-3 py-1 text-sm font-medium text-fg"
            >
              <bdi>{item.name}</bdi>
              {canWrite && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="px-1"
                  icon={Icons.X}
                  aria-label={
                    group
                      ? t('groups.remove', { group: item.name })
                      : t('roles.remove', { role: item.name })
                  }
                  loading={unassign.isPending && target?.id === item.id}
                  onClick={() => setTarget(item)}
                />
              )}
            </span>
          ))}
        </div>
      </QueryState>
      {canWrite && assigned.isSuccess && (
        <QueryState
          query={available}
          loading={t('common:status.loading')}
          failed={group ? t('groups.optionsFailed') : t('roles.optionsFailed')}
          empty={
            !choices.length && (
              <p className="text-sm text-subtle">
                {group ? t('groups.noOptions') : t('roles.noOptions')}
              </p>
            )
          }
        >
          <form
            className="flex items-end gap-3 border-t border-line pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (valid) assign.mutate(selected);
            }}
          >
            <div className="min-w-0 flex-1">
              <label
                htmlFor={id}
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {group
                  ? t('groups.addTo')
                  : kind === 'roles'
                    ? t('roles.add')
                    : t('clientRoles.add')}
              </label>
              <select
                id={id}
                value={valid ? selected : ''}
                disabled={assign.isPending}
                aria-invalid={!!failure}
                aria-describedby={failure ? id + '-error' : undefined}
                onChange={(e) => {
                  setSelected(e.target.value);
                  assign.reset();
                }}
                className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-fg"
              >
                <option value="">
                  {group ? t('groups.select') : t('roles.selectRole')}
                </option>
                {choices.map((row) => (
                  <option key={row.id} value={valueOf(row)}>
                    {row.name}
                  </option>
                ))}
              </select>
            </div>
            <Button type="submit" loading={assign.isPending} disabled={!valid}>
              {group ? t('common:actions.add') : t('roles.assign')}
            </Button>
          </form>
          {failure && <Alert id={id + '-error'}>{failure.message}</Alert>}
        </QueryState>
      )}
      {canWrite && target && (
        <ConfirmDialog
          isOpen
          title={
            group
              ? t('groups.remove', { group: target.name })
              : t('roles.remove', { role: target.name })
          }
          message={
            group
              ? t('groups.confirmRemove', { group: target.name })
              : t('roles.confirmRemove', { role: target.name })
          }
          onClose={() => setTarget(null)}
          onConfirm={() => unassign.mutateAsync(valueOf(target))}
        />
      )}
    </>
  );
}
