import { Fragment, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getClientById } from '../../api/clients';
import {
  getClientRoles,
  createClientRole,
  updateClientRole,
  deleteClientRole,
} from '../../api/roles';
import ConfirmDialog from '../../components/ConfirmDialog';
import RoleCompositesPanel from '../../components/roles/RoleCompositesPanel';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useCanWriteRealm } from '../../hooks/usePermissions';

const inputClass =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

/**
 * The roles of one client (Keycloak's client roles): create, rename or
 * describe, delete, and make composite. They are assigned on the user and
 * group pages, and carried in tokens as `resource_access.<clientId>.roles`.
 */
export default function ClientRolesPage() {
  const canWrite = useCanWriteRealm();
  const { name, id } = useParams<{ name: string; id: string }>();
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

  const { data: client } = useQuery({
    queryKey: ['client', name, id],
    queryFn: () => getClientById(name!, id!),
    enabled: !!name && !!id,
  });

  const rolesKey = ['clientRoles', name, id];
  const {
    data: roles,
    isLoading,
    error,
  } = useQuery({
    queryKey: rolesKey,
    queryFn: () => getClientRoles(name!, id!),
    enabled: !!name && !!id,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['clientRoles', name] });
  };

  const createMutation = useMutation({
    mutationFn: () =>
      createClientRole(name!, id!, {
        name: newRole.name.trim(),
        ...(newRole.description.trim()
          ? { description: newRole.description.trim() }
          : {}),
      }),
    onSuccess: () => {
      refresh();
      setNewRole({ name: '', description: '' });
      setShowCreate(false);
    },
  });

  const updateMutation = useMutation({
    mutationFn: (edit: {
      original: string;
      name: string;
      description: string;
    }) =>
      updateClientRole(name!, id!, edit.original, {
        ...(edit.name.trim() !== edit.original
          ? { name: edit.name.trim() }
          : {}),
        description: edit.description,
      }),
    onSuccess: () => {
      refresh();
      setEditing(null);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (roleName: string) => deleteClientRole(name!, id!, roleName),
    onSuccess: () => {
      refresh();
      setDeleteTarget(null);
    },
  });

  function handleCreate(e: FormEvent) {
    e.preventDefault();
    createMutation.mutate();
  }

  function handleUpdate(e: FormEvent) {
    e.preventDefault();
    if (editing) updateMutation.mutate(editing);
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">Loading client roles...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        {getErrorMessage(error, 'Failed to load the client roles.')}
      </div>
    );
  }

  const clientLabel = client?.clientId ?? '';

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">Client roles</h1>
          <p className="mt-1 text-sm text-subtle">
            Roles of the client{' '}
            <Link
              to={`/console/realms/${name}/clients/${id}`}
              className="font-medium text-accent hover:text-accent-hover"
            >
              {clientLabel || id}
            </Link>
            . Tokens carry them in{' '}
            <code>resource_access.{clientLabel || '<clientId>'}.roles</code>;
            assign them on a user&apos;s or a group&apos;s page.
          </p>
        </div>
        {canWrite && (
          <button
            onClick={() => setShowCreate(true)}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            Create Role
          </button>
        )}
      </div>

      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="mb-6 space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
        >
          <h2 className="text-lg font-semibold text-fg">New client role</h2>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="new-client-role-name"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                Role Name
              </label>
              <input
                id="new-client-role-name"
                type="text"
                required
                minLength={2}
                value={newRole.name}
                onChange={(e) =>
                  setNewRole({ ...newRole, name: e.target.value })
                }
                placeholder="e.g. invoice:read"
                className={inputClass}
              />
            </div>
            <div>
              <label
                htmlFor="new-client-role-description"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                Description
              </label>
              <input
                id="new-client-role-description"
                type="text"
                value={newRole.description}
                onChange={(e) =>
                  setNewRole({ ...newRole, description: e.target.value })
                }
                placeholder="Optional description"
                className={inputClass}
              />
            </div>
          </div>
          {createMutation.isError && (
            <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
              {getErrorMessage(
                createMutation.error,
                'Failed to create the role.',
              )}
            </div>
          )}
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => {
                setShowCreate(false);
                setNewRole({ name: '', description: '' });
              }}
              className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {createMutation.isPending ? 'Creating...' : 'Create'}
            </button>
          </div>
        </form>
      )}

      <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
        <table
          aria-label="Client roles"
          className="min-w-full divide-y divide-line"
        >
          <thead className="bg-sunken">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                Name
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                Description
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                Composite
              </th>
              <th className="px-6 py-3 text-right text-xs font-medium uppercase tracking-wider text-subtle">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {roles && roles.length > 0 ? (
              roles.map((role) => (
                <Fragment key={role.id}>
                  {editing?.original === role.name ? (
                    <tr>
                      <td colSpan={4} className="px-6 py-4">
                        <form
                          onSubmit={handleUpdate}
                          className="grid grid-cols-1 items-end gap-3 md:grid-cols-[1fr_2fr_auto]"
                        >
                          <div>
                            <label
                              htmlFor="edit-client-role-name"
                              className="mb-1.5 block text-sm font-medium text-muted"
                            >
                              Role Name
                            </label>
                            <input
                              id="edit-client-role-name"
                              type="text"
                              required
                              minLength={2}
                              value={editing.name}
                              onChange={(e) =>
                                setEditing({ ...editing, name: e.target.value })
                              }
                              className={inputClass}
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="edit-client-role-description"
                              className="mb-1.5 block text-sm font-medium text-muted"
                            >
                              Description
                            </label>
                            <input
                              id="edit-client-role-description"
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
                              onClick={() => setEditing(null)}
                              className="rounded-md border border-line-strong bg-surface px-3 py-2 text-sm font-medium text-muted hover:bg-hover"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={updateMutation.isPending}
                              className="rounded-md bg-accent px-3 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                            >
                              Save
                            </button>
                          </div>
                        </form>
                        {updateMutation.isError && (
                          <div className="mt-3 rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
                            {getErrorMessage(
                              updateMutation.error,
                              'Failed to update the role.',
                            )}
                          </div>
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
                        {role.composite ? 'Yes' : 'No'}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-right">
                        <button
                          onClick={() =>
                            setExpanded(
                              expanded === role.name ? null : role.name,
                            )
                          }
                          aria-expanded={expanded === role.name}
                          className="mr-4 text-sm font-medium text-accent hover:text-accent-hover"
                        >
                          Associated roles
                        </button>
                        {canWrite && (
                          <>
                            <button
                              onClick={() => {
                                updateMutation.reset();
                                setEditing({
                                  original: role.name,
                                  name: role.name,
                                  description: role.description ?? '',
                                });
                              }}
                              aria-label={`Edit ${role.name}`}
                              className="mr-4 text-sm font-medium text-accent hover:text-accent-hover"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => setDeleteTarget(role.name)}
                              aria-label={`Delete ${role.name}`}
                              className="text-sm font-medium text-danger hover:text-danger-fg"
                            >
                              Delete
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
                          realmName={name!}
                          roleName={role.name}
                          canWrite={canWrite}
                          owner={{ id: id!, clientId: client.clientId }}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))
            ) : (
              <tr>
                <td
                  colSpan={4}
                  className="px-6 py-8 text-center text-sm text-subtle"
                >
                  This client has no roles yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {deleteMutation.isError && (
        <div className="mt-4 rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {getErrorMessage(deleteMutation.error, 'Failed to delete the role.')}
        </div>
      )}

      <ConfirmDialog
        isOpen={!!deleteTarget}
        title="Delete Client Role"
        message={`Are you sure you want to delete the role "${deleteTarget}"? Users and groups with this role will lose it.`}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget)}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
