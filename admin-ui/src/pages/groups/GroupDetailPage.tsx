import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormFeedback } from '../registration/useFormFeedback';
import { QueryState, Button, Ltr, EmptyState } from '../../components/ui';
import { useState, type FormEvent } from 'react';
import { useParams, useNavigate, Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getGroupById,
  updateGroup,
  deleteGroup,
  getGroupMembers,
  removeUserFromGroup,
  getGroupRoles,
  assignGroupRoles,
  removeGroupRoles,
  getGroups,
  getGroupClientRoles,
  assignGroupClientRoles,
  removeGroupClientRoles,
} from '../../api/groups';
import { getRealmRoles, getClientRoles } from '../../api/roles';
import { getClients } from '../../api/clients';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT } from '../../i18n';

export default function GroupDetailPage() {
  const { t, rich } = useT('groups');
  const { t: clientsText } = useT('clients');
  const canWrite = useCanWriteRealm();
  const { name, groupId } = useParams<{ name: string; groupId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const [removal, setRemoval] = useState<{
    kind: 'member' | 'role' | 'clientRole';
    id: string;
    label: string;
  } | null>(null);
  const [showDelete, setShowDelete] = useState(false);
  const [selectedRole, setSelectedRole] = useState('');
  const [activeTab, setActiveTab] = useState<
    'settings' | 'members' | 'roles' | 'clientRoles'
  >('settings');
  const [selectedClientId, setSelectedClientId] = useState('');
  const [selectedClientRole, setSelectedClientRole] = useState('');

  const groupQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['group', name, groupId],
    queryFn: () => getGroupById(name!, groupId!),
    enabled: !!name && !!groupId,
  });
  const { data: group } = groupQuery;

  const groupsQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['groups', name],
    queryFn: () => getGroups(name!),
    enabled: !!name,
  });
  const { data: groups } = groupsQuery;

  const membersQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['groupMembers', name, groupId],
    queryFn: () => getGroupMembers(name!, groupId!),
    enabled: !!name && !!groupId && activeTab === 'members',
  });
  const { data: members, refetch: refetchMembers } = membersQuery;

  const groupRolesQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['groupRoles', name, groupId],
    queryFn: () => getGroupRoles(name!, groupId!),
    enabled: !!name && !!groupId && activeTab === 'roles',
  });
  const { data: groupRoles, refetch: refetchGroupRoles } = groupRolesQuery;

  const allRolesQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['roles', name],
    queryFn: () => getRealmRoles(name!),
    enabled: !!name && activeTab === 'roles',
  });
  const { data: allRoles } = allRolesQuery;

  const clientsQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['clients', name],
    queryFn: () => getClients(name!),
    enabled: !!name && activeTab === 'clientRoles',
  });
  const { data: clients } = clientsQuery;

  const clientRolesQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['clientRoles', name, selectedClientId],
    queryFn: () => getClientRoles(name!, selectedClientId),
    enabled: !!name && activeTab === 'clientRoles' && !!selectedClientId,
  });
  const { data: clientRoles } = clientRolesQuery;

  const groupClientRolesQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['groupClientRoles', name, groupId, selectedClientId],
    queryFn: () => getGroupClientRoles(name!, groupId!, selectedClientId),
    enabled:
      !!name && !!groupId && activeTab === 'clientRoles' && !!selectedClientId,
  });
  const { data: groupClientRoles, refetch: refetchGroupClientRoles } =
    groupClientRolesQuery;

  const assignClientRoleMutation = useActionMutation({
    success: ['groups', 'roles.assigned'],
    mutationFn: (roleName: string) =>
      assignGroupClientRoles(name!, groupId!, selectedClientId, [roleName]),
    onSuccess: () => {
      refetchGroupClientRoles();
      setSelectedClientRole('');
    },
  });

  const removeClientRoleMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (roleName: string) =>
      removeGroupClientRoles(name!, groupId!, selectedClientId, [roleName]),
    onSuccess: () => {
      notify('success', ['groups', 'roles.removed']);
      refetchGroupClientRoles();
    },
  });

  const [form, setForm] = useState({
    name: '',
    description: '',
    parentId: '',
    requireMfa: false,
  });

  // Seed the editable form from fetched data when the loaded group changes.
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededGroup, setSeededGroup] = useState<typeof group>(undefined);
  if (group && group !== seededGroup) {
    setSeededGroup(group);
    setForm({
      name: group.name,
      description: group.description ?? '',
      parentId: group.parentId ?? '',
      requireMfa: group.requireMfa ?? false,
    });
  }

  const updateMutation = useActionMutation({
    success: ['groups', 'detail.updated'],
    mutationFn: () =>
      updateGroup(name!, groupId!, {
        name: form.name,
        description: form.description || null,
        parentId: form.parentId || null,
        requireMfa: form.requireMfa,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['group', name, groupId] });
      queryClient.invalidateQueries({ queryKey: ['groups', name] });
    },
  });

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteGroup(name!, groupId!),
    onSuccess: () => {
      notify('success', ['groups', 'detail.deleted']);
      queryClient.invalidateQueries({ queryKey: ['groups', name] });
      navigate(`/console/realms/${name}/groups`);
    },
  });

  const removeMemberMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (userId: string) =>
      removeUserFromGroup(name!, userId, groupId!),
    onSuccess: () => {
      notify('success', ['groups', 'members.removed']);
      refetchMembers();
    },
  });

  const assignRoleMutation = useActionMutation({
    success: ['groups', 'roles.assigned'],
    mutationFn: (roleName: string) =>
      assignGroupRoles(name!, groupId!, [roleName]),
    onSuccess: () => {
      refetchGroupRoles();
      setSelectedRole('');
    },
  });

  const removeRoleMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (roleName: string) =>
      removeGroupRoles(name!, groupId!, [roleName]),
    onSuccess: () => {
      notify('success', ['groups', 'roles.removed']);
      refetchGroupRoles();
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (canWrite) updateMutation.mutate();
  }

  const byId = new Map(groups?.map((g) => [g.id, g]));
  const parts: string[] = [];
  const seen = new Set<string>();
  for (
    let node = group;
    node && !seen.has(node.id) && parts.length < 32;
    node = node.parentId ? byId.get(node.parentId) : undefined
  ) {
    parts.unshift(node.name);
    seen.add(node.id);
  }
  const availableParents = groups?.filter((g) => g.id !== groupId) ?? [];
  const assignedRoleNames = new Set(groupRoles?.map((r) => r.name) ?? []);
  const availableRoles =
    allRoles?.filter((r) => !assignedRoleNames.has(r.name)) ?? [];
  const assignedClientRoleNames = new Set(
    groupClientRoles?.map((r) => r.name) ?? [],
  );
  const availableClientRoles =
    clientRoles?.filter((r) => !assignedClientRoleNames.has(r.name)) ?? [];

  const tabs = [
    { key: 'settings' as const, label: t('detail.tabs.settings') },
    { key: 'members' as const, label: t('detail.tabs.members') },
    { key: 'roles' as const, label: t('detail.tabs.roles') },
    { key: 'clientRoles' as const, label: t('detail.tabs.clientRoles') },
  ];

  const roleFeedback = useFormFeedback(assignRoleMutation.error);
  const clientRoleFeedback = useFormFeedback(assignClientRoleMutation.error);
  const feedback = useFormFeedback(updateMutation.error);
  return (
    <QueryState
      query={groupQuery}
      loading={t('detail.loading')}
      failed={t('common:errors.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {group && (
        <div className="space-y-6">
          {/* Header */}
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-2xl font-bold text-fg">{group.name}</h1>
              {group.description && (
                <p className="mt-1 text-sm text-subtle">{group.description}</p>
              )}
            </div>
            {canWrite && (
              <button
                onClick={() => setShowDelete(true)}
                className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
              >
                {t('detail.delete')}
              </button>
            )}
          </div>

          {/* Tabs */}
          <div className="border-b border-line">
            <nav className="-mb-px flex gap-6">
              {tabs.map((tab) => (
                <button
                  key={tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  className={`border-b-2 py-3 text-sm font-medium ${
                    activeTab === tab.key
                      ? 'border-accent text-accent'
                      : 'border-transparent text-subtle hover:border-line-strong hover:text-fg'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </nav>
          </div>

          {/* Settings Tab */}
          {activeTab === 'settings' && (
            <QueryState
              query={groupsQuery}
              loading={t('list.loading')}
              failed={t('list.loadFailed')}
            >
              <form
                id={feedback.id}
                onSubmit={handleSubmit}
                className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
              >
                <div>
                  <p className="mb-2 text-sm text-subtle">
                    {t('detail.path')} <Ltr>/{parts.join('/')}</Ltr>
                  </p>
                  <label
                    htmlFor="field-group-name"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('form.name')}
                  </label>
                  <input
                    id="field-group-name"
                    type="text"
                    required
                    {...feedback.field('name')}
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="field-group-description"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('form.description')}
                  </label>
                  <textarea
                    id="field-group-description"
                    {...feedback.field('description')}
                    value={form.description}
                    onChange={(e) =>
                      setForm({ ...form, description: e.target.value })
                    }
                    rows={3}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="field-group-parentId"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('form.parent')}
                  </label>
                  <select
                    id="field-group-parentId"
                    {...feedback.field('parentId')}
                    value={form.parentId}
                    onChange={(e) =>
                      setForm({ ...form, parentId: e.target.value })
                    }
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  >
                    <option value="">{t('form.noParent')}</option>
                    {availableParents.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="field-group-requireMfa"
                    {...feedback.field('requireMfa')}
                    checked={form.requireMfa}
                    disabled={!canWrite}
                    onChange={(e) =>
                      setForm({ ...form, requireMfa: e.target.checked })
                    }
                    className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                  />
                  <span className="text-sm font-medium text-muted">
                    {t('form.requireMfa')}
                  </span>
                </label>

                {feedback.message}
                {!canWrite && (
                  <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
                )}
                <div className="flex justify-end border-t border-line pt-4">
                  <Button
                    type="submit"
                    loading={updateMutation.isPending}
                    disabled={!canWrite}
                  >
                    {t('common:actions.saveChanges')}
                  </Button>
                </div>
              </form>
            </QueryState>
          )}

          {/* Members Tab */}
          {activeTab === 'members' && (
            <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
              <h2 className="text-lg font-semibold text-fg">
                {t('members.title')}
              </h2>
              <QueryState
                query={membersQuery}
                empty={
                  members?.length === 0 && (
                    <EmptyState
                      title={t('members.empty')}
                      hint={t('members.hint')}
                    />
                  )
                }
              >
                {members && (
                  <div className="overflow-hidden rounded-md border border-line">
                    <table className="min-w-full divide-y divide-line">
                      <thead className="bg-sunken">
                        <tr>
                          <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                            {t('members.columns.username')}
                          </th>
                          <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                            {t('members.columns.email')}
                          </th>
                          <th className="px-4 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
                            {t('members.columns.actions')}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {members.map((user) => (
                          <tr key={user.id} className="hover:bg-hover">
                            <td className="px-4 py-3 text-sm">
                              <Link
                                to={`/console/realms/${name}/users/${user.id}`}
                                className="font-medium text-accent hover:text-accent"
                              >
                                {user.username}
                              </Link>
                            </td>
                            <td className="px-4 py-3 text-sm text-subtle">
                              {user.email ? <Ltr>{user.email}</Ltr> : '-'}
                            </td>
                            <td className="px-4 py-3 text-end">
                              {canWrite && (
                                <button
                                  onClick={() =>
                                    setRemoval({
                                      kind: 'member',
                                      id: user.id,
                                      label: user.username,
                                    })
                                  }
                                  className="text-sm text-danger hover:text-danger-fg"
                                >
                                  {t('common:actions.remove')}
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className="text-xs text-subtle">{t('members.hint')}</p>
              </QueryState>
            </div>
          )}

          {/* Roles Tab */}
          {activeTab === 'roles' && (
            <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
              <h2 className="text-lg font-semibold text-fg">
                {t('roles.title')}
              </h2>
              <p className="text-sm text-subtle">{t('roles.description')}</p>

              <QueryState query={groupRolesQuery}>
                {/* Assigned roles */}
                <div>
                  <h3 className="mb-2 text-sm font-medium text-muted">
                    {t('roles.assignedTitle')}
                  </h3>
                  {groupRoles && groupRoles.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {groupRoles.map((role) => (
                        <span
                          key={role.id}
                          className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-3 py-1 text-sm font-medium text-accent"
                        >
                          {role.name}
                          {canWrite && (
                            <button
                              type="button"
                              aria-label={t('roles.removeAria', {
                                name: role.name,
                              })}
                              onClick={() =>
                                setRemoval({
                                  kind: 'role',
                                  id: role.name,
                                  label: role.name,
                                })
                              }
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
                    <p className="text-sm text-subtle">{t('roles.empty')}</p>
                  )}
                </div>

                <QueryState
                  query={allRolesQuery}
                  empty={
                    availableRoles.length === 0 && (
                      <p className="text-sm text-subtle">
                        {t('roles.noneAvailable')}
                      </p>
                    )
                  }
                >
                  {/* Add role */}
                  {canWrite && availableRoles.length > 0 && (
                    <div
                      id={roleFeedback.id}
                      className="flex items-end gap-3 border-t border-line pt-4"
                    >
                      <div className="flex-1">
                        <label
                          htmlFor="field-group-addRole"
                          className="mb-1.5 block text-sm font-medium text-muted"
                        >
                          {t('roles.add')}
                        </label>
                        <select
                          id="field-group-addRole"
                          disabled={assignRoleMutation.isPending}
                          {...roleFeedback.field('roleNames')}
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
                        {roleFeedback.message}
                      </div>
                      <Button
                        type="button"
                        onClick={() =>
                          selectedRole &&
                          assignRoleMutation.mutate(selectedRole)
                        }
                        loading={assignRoleMutation.isPending}
                        disabled={!canWrite || !selectedRole}
                      >
                        {t('roles.assign')}
                      </Button>
                    </div>
                  )}
                </QueryState>
              </QueryState>
            </div>
          )}

          {/* Client Roles Tab */}
          {activeTab === 'clientRoles' && (
            <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
              <h2 className="text-lg font-semibold text-fg">
                {t('clientRoles.title')}
              </h2>
              <p className="text-sm text-subtle">
                {rich('clientRoles.description', {
                  claim: <code>resource_access</code>,
                })}
              </p>

              <QueryState
                query={clientsQuery}
                empty={
                  clients?.length === 0 && (
                    <EmptyState title={clientsText('list.empty')} />
                  )
                }
              >
                <div>
                  <label
                    htmlFor="field-group-client"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('clientRoles.client')}
                  </label>
                  <select
                    id="field-group-client"
                    disabled={assignClientRoleMutation.isPending}
                    value={selectedClientId}
                    onChange={(e) => {
                      assignClientRoleMutation.reset();
                      setSelectedClientId(e.target.value);
                      setSelectedClientRole('');
                    }}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  >
                    <option value="">{t('clientRoles.selectClient')}</option>
                    {clients?.map((client) => (
                      <option key={client.id} value={client.clientId}>
                        {client.clientId}
                      </option>
                    ))}
                  </select>
                </div>

                {selectedClientId && (
                  <QueryState query={groupClientRolesQuery}>
                    <div>
                      <h3 className="mb-2 text-sm font-medium text-muted">
                        {rich('clientRoles.assignedFor', {
                          client: (
                            <Ltr className="font-semibold text-fg">
                              {selectedClientId}
                            </Ltr>
                          ),
                        })}
                      </h3>
                      {groupClientRoles && groupClientRoles.length > 0 ? (
                        <div className="flex flex-wrap gap-2">
                          {groupClientRoles.map((role) => (
                            <span
                              key={role.id}
                              className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-3 py-1 text-sm font-medium text-accent"
                            >
                              {role.name}
                              {canWrite && (
                                <button
                                  type="button"
                                  aria-label={t('roles.removeAria', {
                                    name: role.name,
                                  })}
                                  onClick={() =>
                                    setRemoval({
                                      kind: 'clientRole',
                                      id: role.name,
                                      label: role.name,
                                    })
                                  }
                                  className="ms-1 text-violet-400 hover:text-violet-600"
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
                        <p className="text-sm text-subtle">
                          {t('clientRoles.empty')}
                        </p>
                      )}
                    </div>

                    <QueryState
                      query={clientRolesQuery}
                      empty={
                        availableClientRoles.length === 0 && (
                          <p className="text-sm text-subtle">
                            {t('roles.noneAvailable')}
                          </p>
                        )
                      }
                    >
                      {canWrite && availableClientRoles.length > 0 && (
                        <div
                          id={clientRoleFeedback.id}
                          className="flex items-end gap-3 border-t border-line pt-4"
                        >
                          <div className="flex-1">
                            <label
                              htmlFor="field-group-addClientRole"
                              className="mb-1.5 block text-sm font-medium text-muted"
                            >
                              {t('clientRoles.add')}
                            </label>
                            <select
                              id="field-group-addClientRole"
                              disabled={assignClientRoleMutation.isPending}
                              {...clientRoleFeedback.field('roleNames')}
                              value={selectedClientRole}
                              onChange={(e) =>
                                setSelectedClientRole(e.target.value)
                              }
                              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                            >
                              <option value="">{t('roles.selectRole')}</option>
                              {availableClientRoles.map((role) => (
                                <option key={role.id} value={role.name}>
                                  {role.name}
                                </option>
                              ))}
                            </select>
                            {clientRoleFeedback.message}
                          </div>
                          <Button
                            type="button"
                            onClick={() =>
                              selectedClientRole &&
                              assignClientRoleMutation.mutate(
                                selectedClientRole,
                              )
                            }
                            loading={assignClientRoleMutation.isPending}
                            disabled={!selectedClientRole}
                          >
                            {t('roles.assign')}
                          </Button>
                        </div>
                      )}
                    </QueryState>
                  </QueryState>
                )}
              </QueryState>
            </div>
          )}

          {/* Children */}
          {group.children && group.children.length > 0 && (
            <div className="space-y-3 rounded-lg border border-line bg-surface p-6 shadow-sm">
              <h2 className="text-lg font-semibold text-fg">
                {t('detail.subGroups')}
              </h2>
              <div className="space-y-1">
                {group.children.map((child) => (
                  <Link
                    key={child.id}
                    to={`/console/realms/${name}/groups/${child.id}`}
                    className="block rounded-md px-3 py-2 text-sm font-medium text-accent hover:bg-hover"
                  >
                    {child.name}
                  </Link>
                ))}
              </div>
            </div>
          )}

          {removal && (
            <ConfirmDialog
              open
              title={t('common:actions.remove')}
              confirmText={t('common:actions.remove')}
              message={t(
                removal.kind === 'member' ? 'members.confirm' : 'roles.confirm',
                { name: removal.label },
              )}
              onClose={() => setRemoval(null)}
              onConfirm={() =>
                (removal.kind === 'member'
                  ? removeMemberMutation
                  : removal.kind === 'role'
                    ? removeRoleMutation
                    : removeClientRoleMutation
                ).mutateAsync(removal.id)
              }
            />
          )}
          <ConfirmDialog
            isOpen={showDelete}
            title={t('detail.deleteTitle')}
            message={t('detail.deleteMessage', { name: group.name })}
            onConfirm={() => deleteMutation.mutateAsync()}
            onClose={() => setShowDelete(false)}
          />
        </div>
      )}
    </QueryState>
  );
}
