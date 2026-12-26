import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getRealmRoles,
  createRealmRole,
  deleteRealmRole,
  setRealmRoleMfa,
} from '../../api/roles';
import ConfirmDialog from '../../components/ConfirmDialog';
import RoleCompositesPanel from '../../components/roles/RoleCompositesPanel';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import type { Role } from '../../types';
import RoleUsersPanel from '../../components/roles/RoleUsersPanel';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import {
  Alert,
  Button,
  EmptyState,
  Input,
  Ltr,
  QueryState,
} from '../../components/ui';
import { useFormat, useT } from '../../i18n';

const emptyRole = { name: '', description: '', requireMfa: false };

export default function RoleListPage() {
  const { t, rich } = useT('roles');
  const notify = useNotify();
  const form = useRef<HTMLFormElement>(null);
  const canWrite = useCanWriteRealm();
  const { name } = useParams<{ name: string }>();
  const queryClient = useQueryClient();

  const [showCreate, setShowCreate] = useState(false);
  const [newRole, setNewRole] = useState(emptyRole);
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['roles', name],
    queryFn: () => getRealmRoles(name!),
    enabled: !!name,
  });

  const createMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => createRealmRole(name!, newRole),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['roles', name] });
      notify('success', ['roles', 'form.created']);
      setNewRole(emptyRole);
      setShowCreate(false);
    },
  });

  const failure =
    createMutation.isError && !isAuthInterruption(createMutation.error)
      ? normalizeApiError(createMutation.error, {})
      : null;
  useEffect(() => {
    if (createMutation.isError)
      form.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [createMutation.error, createMutation.isError]);
  function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    if (canWrite) createMutation.mutate();
  }

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('list.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('list.hint', {
              realm: <Ltr className="font-medium">{name}</Ltr>,
            })}
          </p>
        </div>
        {canWrite && (
          <button
            onClick={() => setShowCreate(true)}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('list.create')}
          </button>
        )}
      </div>

      {/* Create role inline form */}
      {canWrite && showCreate && (
        <form
          ref={form}
          onSubmit={handleCreateSubmit}
          className="mb-6 space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
        >
          <h2 className="text-lg font-semibold text-fg">{t('form.title')}</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              id="new-role-name"
              required
              dir="ltr"
              label={t('form.name')}
              value={newRole.name}
              placeholder={t('form.namePlaceholder')}
              error={failure?.fieldErrors.name?.join(' ')}
              disabled={createMutation.isPending}
              onChange={(e) => setNewRole({ ...newRole, name: e.target.value })}
            />
            <Input
              id="new-role-description"
              label={t('form.description')}
              value={newRole.description}
              placeholder={t('form.descriptionPlaceholder')}
              error={failure?.fieldErrors.description?.join(' ')}
              disabled={createMutation.isPending}
              onChange={(e) =>
                setNewRole({ ...newRole, description: e.target.value })
              }
            />
          </div>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              id="new-role-requireMfa"
              disabled={createMutation.isPending}
              checked={newRole.requireMfa}
              onChange={(e) =>
                setNewRole({ ...newRole, requireMfa: e.target.checked })
              }
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <span className="text-sm font-medium text-muted">
              {t('form.requireMfa')}
            </span>
          </label>

          {failure && <Alert>{failure.message}</Alert>}
          <div className="flex justify-end gap-3">
            <Button
              variant="secondary"
              disabled={createMutation.isPending}
              onClick={() => {
                createMutation.reset();
                setShowCreate(false);
                setNewRole(emptyRole);
              }}
            >
              {t('common:actions.cancel')}
            </Button>
            <Button
              type="submit"
              loading={createMutation.isPending}
              loadingLabel={t('form.creating')}
            >
              {t('common:actions.create')}
            </Button>
          </div>
        </form>
      )}
      <QueryState
        query={query}
        loading={t('list.loading')}
        failed={t('list.loadFailed')}
        empty={!query.data?.length && <EmptyState title={t('list.empty')} />}
      >
        <div className="overflow-x-auto rounded-lg border border-line bg-surface shadow-sm">
          <table
            aria-label={t('list.tableLabel')}
            className="min-w-full divide-y divide-line"
          >
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.name')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.description')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.composite')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('form.requireMfa')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.created')}
                </th>
                <th className="px-6 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.actions')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {query.data?.map((role) => (
                <RoleRow
                  key={role.id}
                  role={role}
                  realmName={name!}
                  canWrite={canWrite}
                />
              ))}
            </tbody>
          </table>
        </div>
      </QueryState>
    </div>
  );
}

function RoleRow({
  role,
  realmName,
  canWrite,
}: {
  role: Role;
  realmName: string;
  canWrite: boolean;
}) {
  const { t } = useT('roles');
  const format = useFormat();
  const cache = useQueryClient();
  const notify = useNotify();
  const [panel, setPanel] = useState<'composites' | 'users' | null>(null);
  const [dialog, setDialog] = useState<'delete' | 'require' | 'relax' | null>(
    null,
  );
  const remove = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteRealmRole(realmName, role.name),
    onSuccess: () => {
      notify('success', ['roles', 'delete.success']);
      for (const key of [
        'roles',
        'roleUsers',
        'userRoles',
        'userEffectiveRoles',
        'roleComposites',
        'users',
      ]) {
        cache.invalidateQueries({ queryKey: [key, realmName] });
      }
    },
  });
  const mfa = useActionMutation({
    feedback: 'local',
    mutationFn: (required: boolean) =>
      setRealmRoleMfa(realmName, role.name, required),
    onSuccess: () => {
      notify('success', ['roles', 'list.mfaUpdated']);
      cache.invalidateQueries({ queryKey: ['roles', realmName] });
    },
  });
  return (
    <>
      <tr className="hover:bg-hover">
        <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-fg">
          {role.name}
        </td>
        <td className="px-6 py-4 text-sm text-muted">
          {role.description || '-'}
        </td>
        <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
          {role.composite ? t('common:status.yes') : t('common:status.no')}
        </td>
        <td className="px-6 py-4">
          <input
            type="checkbox"
            aria-label={t('list.requireMfaFor', { role: role.name })}
            checked={role.requireMfa ?? false}
            disabled={!canWrite || mfa.isPending}
            aria-busy={mfa.isPending}
            onChange={(e) => setDialog(e.target.checked ? 'require' : 'relax')}
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
        </td>
        <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
          {format.date(role.createdAt)}
        </td>
        <td className="whitespace-nowrap px-6 py-4 text-end">
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setPanel(panel === 'users' ? null : 'users')}
              aria-expanded={panel === 'users'}
            >
              {t('users.title')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setPanel(panel === 'composites' ? null : 'composites')
              }
              aria-expanded={panel === 'composites'}
            >
              {t('associatedRoles')}
            </Button>
            {canWrite && (
              <Button
                variant="danger"
                size="sm"
                loading={remove.isPending}
                onClick={() => setDialog('delete')}
              >
                {t('common:actions.delete')}
              </Button>
            )}
          </div>
          {canWrite && dialog && (
            <div className="text-start whitespace-normal">
              <ConfirmDialog
                isOpen
                title={
                  dialog === 'delete' ? t('delete.title') : t('form.requireMfa')
                }
                message={
                  dialog === 'delete'
                    ? t('delete.message', { role: role.name })
                    : t(dialog === 'require' ? 'list.require' : 'list.relax', {
                        role: role.name,
                      })
                }
                onClose={() => setDialog(null)}
                onConfirm={() =>
                  dialog === 'delete'
                    ? remove.mutateAsync()
                    : mfa.mutateAsync(dialog === 'require')
                }
              />
            </div>
          )}
        </td>
      </tr>
      {panel && (
        <tr>
          <td colSpan={6} className="bg-sunken px-6 py-4">
            {panel === 'users' ? (
              <RoleUsersPanel realmName={realmName} roleName={role.name} />
            ) : (
              <RoleCompositesPanel
                realmName={realmName}
                roleName={role.name}
                canWrite={canWrite}
              />
            )}
          </td>
        </tr>
      )}
    </>
  );
}
