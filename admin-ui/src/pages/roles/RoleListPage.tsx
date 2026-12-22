import { Fragment, useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getRealmRoles, createRealmRole, deleteRealmRole, setRealmRoleMfa } from '../../api/roles';
import ConfirmDialog from '../../components/ConfirmDialog';
import RoleCompositesPanel from '../../components/roles/RoleCompositesPanel';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { Ltr } from '../../components/ui';
import { useFormat, useT } from '../../i18n';

const emptyRole = { name: '', description: '', requireMfa: false };

export default function RoleListPage() {
  const { t, rich } = useT('roles');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const { name } = useParams<{ name: string }>();
  const queryClient = useQueryClient();

  const [showCreate, setShowCreate] = useState(false);
  const [newRole, setNewRole] = useState(emptyRole);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const { data: roles, isLoading, error } = useQuery({
    queryKey: ['roles', name],
    queryFn: () => getRealmRoles(name!),
    enabled: !!name,
  });

  const createMutation = useMutation({
    mutationFn: () => createRealmRole(name!, newRole),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['roles', name] });
      setNewRole(emptyRole);
      setShowCreate(false);
    },
  });

  const mfaMutation = useMutation({
    mutationFn: ({ role, required }: { role: string; required: boolean }) =>
      setRealmRoleMfa(name!, role, required),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['roles', name] }),
  });

  const deleteMutation = useMutation({
    mutationFn: (roleName: string) => deleteRealmRole(name!, roleName),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['roles', name] });
      setDeleteTarget(null);
    },
  });

  function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    createMutation.mutate();
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">{t('list.loading')}</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        {getErrorMessage(error, t('list.loadFailed'))}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('list.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('list.hint', { realm: <Ltr className="font-medium">{name}</Ltr> })}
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
      {showCreate && (
        <form
          onSubmit={handleCreateSubmit}
          className="mb-6 space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
        >
          <h2 className="text-lg font-semibold text-fg">{t('form.title')}</h2>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="new-role-name" className="mb-1.5 block text-sm font-medium text-muted">
                {t('form.name')}
              </label>
              <input
                id="new-role-name"
                type="text"
                required
                value={newRole.name}
                onChange={(e) => setNewRole({ ...newRole, name: e.target.value })}
                placeholder={t('form.namePlaceholder')}
                dir="ltr"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="new-role-description" className="mb-1.5 block text-sm font-medium text-muted">
                {t('form.description')}
              </label>
              <input
                id="new-role-description"
                type="text"
                value={newRole.description}
                onChange={(e) => setNewRole({ ...newRole, description: e.target.value })}
                placeholder={t('form.descriptionPlaceholder')}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              id="new-role-requireMfa"
              checked={newRole.requireMfa}
              onChange={(e) => setNewRole({ ...newRole, requireMfa: e.target.checked })}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <span className="text-sm font-medium text-muted">{t('form.requireMfa')}</span>
          </label>

          {createMutation.isError && (
            <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
              {getErrorMessage(createMutation.error, t('form.createFailed'))}
            </div>
          )}

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => {
                setShowCreate(false);
                setNewRole(emptyRole);
              }}
              className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
            >
              {t('common:actions.cancel')}
            </button>
            <button
              type="submit"
              disabled={!canWrite || createMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {createMutation.isPending ? t('form.creating') : t('common:actions.create')}
            </button>
          </div>
        </form>
      )}

      {/* Role table */}
      {mfaMutation.isError && (
        <div role="alert" className="mb-4 rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {getErrorMessage(mfaMutation.error, t('list.mfaFailed'))}
        </div>
      )}
      <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
        <table aria-label={t('list.tableLabel')} className="min-w-full divide-y divide-line">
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
            {roles && roles.length > 0 ? (
              roles.map((role) => (
                <Fragment key={role.id}>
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
                      disabled={!canWrite || mfaMutation.isPending}
                      onChange={(e) => mfaMutation.mutate({ role: role.name, required: e.target.checked })}
                      className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                    />
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.date(role.createdAt)}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-end">
                    <button
                      onClick={() => setExpanded(expanded === role.name ? null : role.name)}
                      aria-expanded={expanded === role.name}
                      className="me-4 text-sm font-medium text-accent hover:text-accent-hover"
                    >
                      {t('associatedRoles')}
                    </button>
                    {canWrite && (
                      <button
                        onClick={() => setDeleteTarget(role.name)}
                        className="text-sm font-medium text-danger hover:text-danger-fg"
                      >
                        {t('common:actions.delete')}
                      </button>
                    )}
                  </td>
                </tr>
                {expanded === role.name && (
                  <tr>
                    <td colSpan={6} className="bg-sunken px-6 py-4">
                      <RoleCompositesPanel realmName={name!} roleName={role.name} canWrite={canWrite} />
                    </td>
                  </tr>
                )}
                </Fragment>
              ))
            ) : (
              <tr>
                <td colSpan={6} className="px-6 py-8 text-center text-sm text-subtle">
                  {t('list.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {deleteMutation.isError && (
          <div className="mb-4 rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {getErrorMessage(deleteMutation.error, t('list.deleteFailed'))}
          </div>
        )}

      <ConfirmDialog
        isOpen={!!deleteTarget}
        title={t('delete.title')}
        message={t('delete.message', { role: deleteTarget ?? '' })}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget)}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
