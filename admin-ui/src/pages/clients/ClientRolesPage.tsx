import { Fragment, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getClientById } from '../../api/clients';
import {
  getClientRoles,
  createClientRole,
  updateClientRole,
  deleteClientRole,
} from '../../api/roles';
import ConfirmDialog from '../../components/ConfirmDialog';
import RoleCompositesPanel from '../../components/roles/RoleCompositesPanel';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormError } from './useFormError';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import {
  Ltr,
  QueryState,
  EmptyState,
  Button,
  Alert,
} from '../../components/ui';
import { useT } from '../../i18n';

const inputClass =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

/**
 * The roles of one client (Keycloak's client roles): create, rename or
 * describe, delete, and make composite. They are assigned on the user and
 * group pages, and carried in tokens as `resource_access.<clientId>.roles`.
 */
export default function ClientRolesPage() {
  const { name, id } = useParams<{ name: string; id: string }>();
  return name && id ? (
    <ClientRoles key={name + '/' + id} name={name} id={id} />
  ) : null;
}

function ClientRoles({ name, id }: { name: string; id: string }) {
  const { t, rich } = useT('clients');
  const canWrite = useCanWriteRealm(name);
  const queryClient = useQueryClient();

  const [showCreate, setShowCreate] = useState(false);
  const [newRole, setNewRole] = useState({ name: '', description: '' });
  const [editing, setEditing] = useState<{
    original: string;
    name: string;
    description: string;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const notify = useNotify();
  const clientQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['client', name, id],
    queryFn: () => getClientById(name, id),
  });

  const rolesKey = ['clientRoles', name, id];
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: rolesKey,
    queryFn: () => getClientRoles(name, id),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['clientRoles', name] });
  };

  const createMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      createClientRole(name, id, {
        name: newRole.name.trim(),
        ...(newRole.description.trim()
          ? { description: newRole.description.trim() }
          : {}),
      }),
    onSuccess: () => {
      notify('success', ['clients', 'roles.created']);
      refresh();
      setNewRole({ name: '', description: '' });
      setShowCreate(false);
    },
  });

  const updateMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (edit: {
      original: string;
      name: string;
      description: string;
    }) =>
      updateClientRole(name, id, edit.original, {
        ...(edit.name.trim() !== edit.original
          ? { name: edit.name.trim() }
          : {}),
        description: edit.description,
      }),
    onSuccess: () => {
      notify('success', ['clients', 'roles.updated']);
      refresh();
      setEditing(null);
    },
  });

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (roleName: string) => deleteClientRole(name, id, roleName),
    onSuccess: () => {
      refresh();
      notify('success', ['clients', 'roles.deleted']);
    },
  });

  function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (canWrite) createMutation.mutate();
  }

  function handleUpdate(e: FormEvent) {
    e.preventDefault();
    if (canWrite && editing) updateMutation.mutate(editing);
  }

  const createFeedback = useFormError(createMutation.error);
  const updateFeedback = useFormError(updateMutation.error);
  const client = clientQuery.data;
  const roles = query.data ?? [];
  const clientLabel = client?.clientId ?? '';

  return (
    <QueryState
      query={clientQuery}
      loading={t('roles.loading')}
      failed={t('common:errors.loadFailed')}
      notFound={t('detail.notFound')}
    >
      <div>
        <div className="mb-6 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-fg">{t('roles.title')}</h1>
            <p className="mt-1 text-sm text-subtle">
              {rich('roles.subtitle', {
                client: (
                  <Link
                    to={`/console/realms/${name}/clients/${id}`}
                    className="font-medium text-accent hover:text-accent-hover"
                  >
                    <Ltr>{clientLabel || id}</Ltr>
                  </Link>
                ),
                claim: (
                  <code>
                    resource_access.{clientLabel || '<clientId>'}.roles
                  </code>
                ),
              })}
            </p>
          </div>
          {canWrite && (
            <button
              disabled={showCreate}
              onClick={() => {
                createMutation.reset();
                setShowCreate(true);
              }}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
            >
              {t('roles.create')}
            </button>
          )}
        </div>

        {canWrite && showCreate && (
          <form
            id={createFeedback.formId}
            onSubmit={handleCreate}
            className="mb-6 space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
          >
            <h2 className="text-lg font-semibold text-fg">
              {t('roles.newTitle')}
            </h2>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="new-client-role-name"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('roles.fields.name')}
                </label>
                <input
                  id="new-client-role-name"
                  disabled={createMutation.isPending}
                  {...createFeedback.field(
                    'name',
                    createFeedback.error?.kind === 'conflict',
                  )}
                  dir="ltr"
                  type="text"
                  required
                  minLength={2}
                  value={newRole.name}
                  onChange={(e) =>
                    setNewRole({ ...newRole, name: e.target.value })
                  }
                  placeholder={t('roles.fields.namePlaceholder')}
                  className={inputClass}
                />
              </div>
              <div>
                <label
                  htmlFor="new-client-role-description"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('roles.fields.description')}
                </label>
                <input
                  id="new-client-role-description"
                  disabled={createMutation.isPending}
                  {...createFeedback.field('description')}
                  type="text"
                  value={newRole.description}
                  onChange={(e) =>
                    setNewRole({ ...newRole, description: e.target.value })
                  }
                  placeholder={t('roles.fields.descriptionPlaceholder')}
                  className={inputClass}
                />
              </div>
            </div>
            {createFeedback.error && (
              <Alert id={createFeedback.id}>
                {createFeedback.error.message}
              </Alert>
            )}
            <div className="flex justify-end gap-3">
              <button
                type="button"
                disabled={createMutation.isPending}
                onClick={() => {
                  createMutation.reset();
                  setShowCreate(false);
                  setNewRole({ name: '', description: '' });
                }}
                className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
              >
                {t('common:actions.cancel')}
              </button>
              <Button type="submit" loading={createMutation.isPending}>
                {t('common:actions.create')}
              </Button>
            </div>
          </form>
        )}

        <QueryState
          query={query}
          loading={t('roles.loading')}
          failed={t('roles.loadFailed')}
          empty={!roles.length && <EmptyState title={t('roles.empty')} />}
        >
          <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
            <table
              aria-label={t('roles.title')}
              className="min-w-full divide-y divide-line"
            >
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('roles.columns.name')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('roles.columns.description')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('roles.columns.composite')}
                  </th>
                  <th className="px-6 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('roles.columns.actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {roles.map((role) => (
                  <Fragment key={role.id}>
                    {editing?.original === role.name ? (
                      <tr>
                        <td colSpan={4} className="px-6 py-4">
                          <form
                            id={updateFeedback.formId}
                            onSubmit={handleUpdate}
                            className="grid grid-cols-1 items-end gap-3 md:grid-cols-[1fr_2fr_auto]"
                          >
                            <div>
                              <label
                                htmlFor="edit-client-role-name"
                                className="mb-1.5 block text-sm font-medium text-muted"
                              >
                                {t('roles.fields.name')}
                              </label>
                              <input
                                id="edit-client-role-name"
                                disabled={!canWrite || updateMutation.isPending}
                                {...updateFeedback.field(
                                  'name',
                                  updateFeedback.error?.kind === 'conflict',
                                )}
                                dir="ltr"
                                type="text"
                                required
                                minLength={2}
                                value={editing.name}
                                onChange={(e) =>
                                  setEditing({
                                    ...editing,
                                    name: e.target.value,
                                  })
                                }
                                className={inputClass}
                              />
                            </div>
                            <div>
                              <label
                                htmlFor="edit-client-role-description"
                                className="mb-1.5 block text-sm font-medium text-muted"
                              >
                                {t('roles.fields.description')}
                              </label>
                              <input
                                id="edit-client-role-description"
                                disabled={!canWrite || updateMutation.isPending}
                                {...updateFeedback.field('description')}
                                type="text"
                                value={editing.description}
                                onChange={(e) =>
                                  setEditing({
                                    ...editing,
                                    description: e.target.value,
                                  })
                                }
                                className={inputClass}
                              />
                            </div>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={updateMutation.isPending}
                                onClick={() => setEditing(null)}
                                className="rounded-md border border-line-strong bg-surface px-3 py-2 text-sm font-medium text-muted hover:bg-hover"
                              >
                                {t('common:actions.cancel')}
                              </button>
                              <Button
                                type="submit"
                                loading={updateMutation.isPending}
                              >
                                {t('common:actions.save')}
                              </Button>
                            </div>
                          </form>
                          {updateFeedback.error && (
                            <Alert id={updateFeedback.id}>
                              {updateFeedback.error.message}
                            </Alert>
                          )}
                        </td>
                      </tr>
                    ) : (
                      <tr className="hover:bg-hover">
                        <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-fg">
                          {role.name}
                        </td>
                        <td className="px-6 py-4 text-sm text-muted">
                          {role.description || '-'}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                          {role.composite
                            ? t('common:status.yes')
                            : t('common:status.no')}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-end">
                          <button
                            onClick={() =>
                              setExpanded(
                                expanded === role.name ? null : role.name,
                              )
                            }
                            aria-expanded={expanded === role.name}
                            className="me-4 text-sm font-medium text-accent hover:text-accent-hover"
                          >
                            {t('roles.associated')}
                          </button>
                          {canWrite && (
                            <>
                              <button
                                disabled={updateMutation.isPending}
                                onClick={() => {
                                  updateMutation.reset();
                                  setEditing({
                                    original: role.name,
                                    name: role.name,
                                    description: role.description ?? '',
                                  });
                                }}
                                aria-label={t('roles.editRole', {
                                  name: role.name,
                                })}
                                className="me-4 text-sm font-medium text-accent hover:text-accent-hover"
                              >
                                {t('common:actions.edit')}
                              </button>
                              <button
                                onClick={() => setDeleteTarget(role.name)}
                                aria-label={t('roles.deleteRole', {
                                  name: role.name,
                                })}
                                className="text-sm font-medium text-danger hover:text-danger-fg"
                              >
                                {t('common:actions.delete')}
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    )}
                    {expanded === role.name && client && (
                      <tr>
                        <td colSpan={4} className="bg-sunken px-6 py-4">
                          <RoleCompositesPanel
                            realmName={name}
                            roleName={role.name}
                            canWrite={canWrite}
                            owner={{ id, clientId: client.clientId }}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </QueryState>

        <ConfirmDialog
          isOpen={!!deleteTarget}
          title={t('roles.deleteDialog.title')}
          message={rich('roles.deleteDialog.message', {
            name: <Ltr>{deleteTarget}</Ltr>,
          })}

          onConfirm={() => deleteMutation.mutateAsync(deleteTarget!)}
          onClose={() => setDeleteTarget(null)}
        />
      </div>
    </QueryState>
  );
}
