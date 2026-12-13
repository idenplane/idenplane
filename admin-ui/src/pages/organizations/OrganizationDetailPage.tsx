import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getOrganization,
  updateOrganization,
  deleteOrganization,
  getOrgMembers,
  addOrgMember,
  updateOrgMember,
  removeOrgMember,
  getOrgInvitations,
  createOrgInvitation,
  revokeOrgInvitation,
} from '../../api/organizations';
import type { OrgMemberWithUser } from '../../api/organizations';
import { getUsers, type UserListFilters } from '../../api/users';
import UserSearchFilters from '../../components/users/UserSearchFilters';
import ConfirmDialog from '../../components/ConfirmDialog';
import OrganizationSsoCard from './OrganizationSsoCard';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { Ltr } from '../../components/ui';
import { useFormat, useT } from '../../i18n';

type OrgRole = 'owner' | 'admin' | 'member';

function RoleBadge({ role }: { role: OrgRole }) {
  const { t } = useT('organizations');
  const classes: Record<OrgRole, string> = {
    owner: 'bg-purple-100 text-purple-700',
    admin: 'bg-info-soft text-info-fg',
    member: 'bg-sunken text-muted',
  };
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${classes[role]}`}>
      {t(`roles.${role}` as const)}
    </span>
  );
}

const INPUT_CLS =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

const ROLE_SELECT_CLS =
  'rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

export default function OrganizationDetailPage() {
  const { t, rich } = useT('organizations');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const { name, slug } = useParams<{ name: string; slug: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [showDelete, setShowDelete] = useState(false);
  const [removingMemberId, setRemovingMemberId] = useState<string | null>(null);
  const [pendingRoles, setPendingRoles] = useState<Record<string, OrgRole>>({});
  const [addForm, setAddForm] = useState({ userId: '', role: 'member' as OrgRole });
  const [memberFilters, setMemberFilters] = useState<UserListFilters | null>(null);
  const [inviteForm, setInviteForm] = useState({ email: '', role: 'member' as OrgRole });

  const { data: org, isLoading } = useQuery({
    queryKey: ['organization', name, slug],
    queryFn: () => getOrganization(name!, slug!),
    enabled: !!name && !!slug,
  });

  const { data: members } = useQuery({
    queryKey: ['org-members', name, slug],
    queryFn: () => getOrgMembers(name!, slug!),
    enabled: !!name && !!slug,
  });

  const { data: userResults } = useQuery({
    queryKey: ['org-member-users', name, memberFilters],
    queryFn: () => getUsers(name!, 1, 20, memberFilters ?? {}),
    enabled: !!name && canWrite && memberFilters !== null,
  });

  const { data: invitations } = useQuery({
    queryKey: ['org-invitations', name, slug],
    queryFn: () => getOrgInvitations(name!, slug!),
    enabled: !!name && !!slug,
  });

  const [form, setForm] = useState({
    name: '',
    displayName: '',
    description: '',
    logoUrl: '',
    primaryColor: '',
    requireMfa: false,
    enabled: true,
  });

  const [seededOrg, setSeededOrg] = useState(org);
  if (org && org !== seededOrg) {
    setSeededOrg(org);
    setForm({
      name: org.name,
      displayName: org.displayName ?? '',
      description: org.description ?? '',
      logoUrl: org.logoUrl ?? '',
      primaryColor: org.primaryColor ?? '',
      requireMfa: org.requireMfa,
      enabled: org.enabled,
    });
  }

  const [seededMembers, setSeededMembers] = useState<OrgMemberWithUser[] | undefined>(members);
  if (members && members !== seededMembers) {
    setSeededMembers(members);
    const roles: Record<string, OrgRole> = {};
    for (const m of members) {
      roles[m.userId] = m.role;
    }
    setPendingRoles(roles);
  }

  const updateMutation = useMutation({
    mutationFn: () =>
      updateOrganization(name!, slug!, {
        name: form.name,
        displayName: form.displayName || null,
        description: form.description || null,
        logoUrl: form.logoUrl || null,
        ...((org?.primaryColor ?? '') !== form.primaryColor
          ? { primaryColor: form.primaryColor || null }
          : {}),
        requireMfa: form.requireMfa,
        enabled: form.enabled,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['organization', name, slug] });
      queryClient.invalidateQueries({ queryKey: ['organizations', name] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteOrganization(name!, slug!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['organizations', name] });
      navigate(`/console/realms/${name}/organizations`);
    },
  });

  const addMemberMutation = useMutation({
    mutationFn: () =>
      addOrgMember(name!, slug!, { userId: addForm.userId, role: addForm.role }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['org-members', name, slug] });
      setAddForm({ userId: '', role: 'member' });
    },
  });

  const updateMemberMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: OrgRole }) =>
      updateOrgMember(name!, slug!, userId, { role }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['org-members', name, slug] });
    },
  });

  const removeMemberMutation = useMutation({
    mutationFn: (userId: string) => removeOrgMember(name!, slug!, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['org-members', name, slug] });
      setRemovingMemberId(null);
    },
  });

  // The token is returned once, by the create call; the server keeps only its
  // hash. Keep it on screen until the admin dismisses it.
  const [createdInvite, setCreatedInvite] = useState<{
    email: string;
    token: string;
    acceptUrl: string;
    expiresAt: string;
    emailSent: boolean;
  } | null>(null);
  const [revokingInvitationId, setRevokingInvitationId] = useState<string | null>(null);

  const revokeInvitationMutation = useMutation({
    mutationFn: (invitationId: string) => revokeOrgInvitation(name!, slug!, invitationId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['org-invitations', name, slug] });
      setRevokingInvitationId(null);
    },
  });
  const [inviteCopied, setInviteCopied] = useState(false);

  const inviteMutation = useMutation({
    mutationFn: () =>
      createOrgInvitation(name!, slug!, { email: inviteForm.email, role: inviteForm.role }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['org-invitations', name, slug] });
      setCreatedInvite({ email: inviteForm.email, ...created });
      setInviteCopied(false);
      setInviteForm({ email: '', role: 'member' });
    },
  });

  async function copyInviteToken() {
    if (!createdInvite) return;
    try {
      await navigator.clipboard.writeText(createdInvite.acceptUrl);
      setInviteCopied(true);
    } catch {
      setInviteCopied(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    updateMutation.mutate();
  }

  function handleAddMember(e: FormEvent) {
    e.preventDefault();
    if (addForm.userId) addMemberMutation.mutate();
  }

  function handleInvite(e: FormEvent) {
    e.preventDefault();
    inviteMutation.mutate();
  }

  const set = (field: string, value: string | boolean) =>
    setForm((f) => ({ ...f, [field]: value }));

  if (isLoading) {
    return <div className="text-subtle">{t('detail.loading')}</div>;
  }

  if (!org) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        {t('detail.notFound')}
      </div>
    );
  }

  const memberToRemove = members?.find((m) => m.userId === removingMemberId);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{org.name}</h1>
          {org.displayName && (
            <p className="mt-1 text-sm text-subtle">{org.displayName}</p>
          )}
        </div>
        {canWrite && (
          <button
            onClick={() => setShowDelete(true)}
            className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
          >
            {t('common:actions.delete')}
          </button>
        )}
      </div>

      {/* Settings */}
      <form onSubmit={handleSubmit} className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('detail.settings')}</h2>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="field-org-slug" className="mb-1.5 block text-sm font-medium text-muted">{t('form.slug')}</label>
            <input
              id="field-org-slug"
              dir="ltr"
              type="text"
              value={org.slug}
              disabled
              className="w-full rounded-md border border-line bg-sunken px-3 py-2 text-sm text-subtle"
            />
          </div>
          <div>
            <label htmlFor="field-org-name" className="mb-1.5 block text-sm font-medium text-muted">{t('form.nameRequired')}</label>
            <input
              id="field-org-name"
              type="text"
              required
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              className={INPUT_CLS}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="field-org-displayName" className="mb-1.5 block text-sm font-medium text-muted">{t('form.displayName')}</label>
            <input
              id="field-org-displayName"
              type="text"
              value={form.displayName}
              onChange={(e) => set('displayName', e.target.value)}
              className={INPUT_CLS}
            />
          </div>
          <div>
            <label htmlFor="field-org-logoUrl" className="mb-1.5 block text-sm font-medium text-muted">{t('form.logoUrl')}</label>
            <input
              id="field-org-logoUrl"
              dir="ltr"
              type="url"
              value={form.logoUrl}
              onChange={(e) => set('logoUrl', e.target.value)}
              className={INPUT_CLS}
            />
          </div>
        </div>

        <div>
          <label htmlFor="field-org-description" className="mb-1.5 block text-sm font-medium text-muted">{t('form.description')}</label>
          <textarea
            id="field-org-description"
            rows={3}
            value={form.description}
            onChange={(e) => set('description', e.target.value)}
            className={INPUT_CLS}
          />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="field-org-primaryColor" className="mb-1.5 block text-sm font-medium text-muted">{t('form.primaryColor')}</label>
            <input
              id="field-org-primaryColor"
              type="text"
              dir="ltr"
              pattern={form.primaryColor === org.primaryColor
                ? undefined
                : '#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})'}
              placeholder={t('form.primaryColorPlaceholder')}
              value={form.primaryColor}
              onChange={(e) => set('primaryColor', e.target.value)}
              className={INPUT_CLS}
            />
          </div>
          <div className="space-y-3 pt-6">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                id="field-org-requireMfa"
                checked={form.requireMfa}
                onChange={(e) => set('requireMfa', e.target.checked)}
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <span className="text-sm font-medium text-muted">{t('form.requireMfa')}</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                id="field-org-enabled"
                checked={form.enabled}
                onChange={(e) => set('enabled', e.target.checked)}
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <span className="text-sm font-medium text-muted">{t('common:status.enabled')}</span>
            </label>
          </div>
        </div>

        {updateMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            {t('detail.updated')}
          </div>
        )}
        {updateMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {t('detail.updateFailed')}
          </div>
        )}

        {!canWrite && (
          <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <button
            type="submit"
            disabled={!canWrite || updateMutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {updateMutation.isPending ? t('detail.saving') : t('common:actions.saveChanges')}
          </button>
        </div>
      </form>

      <OrganizationSsoCard realmName={name!} slug={slug!} org={org} canWrite={canWrite} />

      {/* Members */}
      <div className="rounded-lg border border-line bg-surface shadow-sm">
        <div className="border-b border-line px-6 py-4">
          <h2 className="text-lg font-semibold text-fg">{t('members.title')}</h2>
        </div>

        {members && members.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('members.columns.username')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.email')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.role')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('members.columns.joinedAt')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {members.map((member) => (
                  <tr key={member.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-fg">
                      <Ltr>{member.user?.username ?? member.userId}</Ltr>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {member.user?.email ? <Ltr>{member.user.email}</Ltr> : '-'}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <RoleBadge role={member.role} />
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {format.date(member.joinedAt)}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4">
                      <div className="flex items-center gap-2">
                        <select
                          value={pendingRoles[member.userId] ?? member.role}
                          onChange={(e) =>
                            setPendingRoles((r) => ({
                              ...r,
                              [member.userId]: e.target.value as OrgRole,
                            }))
                          }
                          className={ROLE_SELECT_CLS}
                        >
                          <option value="member">{t('roles.member')}</option>
                          <option value="admin">{t('roles.admin')}</option>
                          <option value="owner">{t('roles.owner')}</option>
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            updateMemberMutation.mutate({
                              userId: member.userId,
                              role: pendingRoles[member.userId] ?? member.role,
                            })
                          }
                          disabled={!canWrite || updateMemberMutation.isPending}
                          className="rounded-md bg-accent px-2 py-1 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                        >
                          {t('members.update')}
                        </button>
                        {canWrite && (
                          <button
                            type="button"
                            onClick={() => setRemovingMemberId(member.userId)}
                            className="rounded-md border border-danger-soft px-2 py-1 text-xs font-medium text-danger-fg hover:bg-danger-soft"
                          >
                            {t('common:actions.remove')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="px-6 py-8 text-center text-sm text-subtle">{t('members.empty')}</div>
        )}

        {canWrite && (
          <div className="border-t border-line px-6 py-4">
            <h3 className="mb-3 text-sm font-semibold text-muted">{t('members.addTitle')}</h3>
            <UserSearchFilters realmName={name!} onApply={(filters) => {
              setMemberFilters(filters);
              setAddForm((f) => ({ ...f, userId: '' }));
            }} />
            <form onSubmit={handleAddMember} className="flex items-end gap-3">
              <div className="flex-1">
                <label htmlFor="field-add-userId" className="mb-1 block text-xs font-medium text-muted">
                  {t('members.columns.username')}
                </label>
                <select
                  id="field-add-userId"
                  dir="ltr"
                  required
                  value={addForm.userId}
                  onChange={(e) => setAddForm((f) => ({ ...f, userId: e.target.value }))}
                  className={INPUT_CLS}
                >
                  <option value="">{t('members.selectUser')}</option>
                  {userResults?.users.filter((user) => !members?.some((member) => member.userId === user.id)).map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.email ? `${user.username} (${user.email})` : user.username}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="field-add-role" className="mb-1 block text-xs font-medium text-muted">
                  {t('columns.role')}
                </label>
                <select
                  id="field-add-role"
                  value={addForm.role}
                  onChange={(e) => setAddForm((f) => ({ ...f, role: e.target.value as OrgRole }))}
                  className={ROLE_SELECT_CLS}
                >
                  <option value="member">{t('roles.member')}</option>
                  <option value="admin">{t('roles.admin')}</option>
                  <option value="owner">{t('roles.owner')}</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={!addForm.userId || addMemberMutation.isPending}
                className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {addMemberMutation.isPending ? t('members.adding') : t('common:actions.add')}
              </button>
            </form>
            {addMemberMutation.isError && (
              <div className="mt-2 rounded-md bg-danger-soft p-2 text-xs text-danger-fg">
                {t('members.addFailed')}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Invitations */}
      <div className="rounded-lg border border-line bg-surface shadow-sm">
        <div className="border-b border-line px-6 py-4">
          <h2 className="text-lg font-semibold text-fg">{t('invitations.title')}</h2>
        </div>

        {invitations && invitations.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.email')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.role')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.status')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('columns.created')}</th>
                  <th className="px-6 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
                    <span className="sr-only">{t('columns.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {invitations.map((inv) => (
                  <tr key={inv.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-fg"><Ltr>{inv.email}</Ltr></td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <RoleBadge role={inv.role} />
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      {inv.acceptedAt ? (
                        <span className="inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">
                          {t('invitations.accepted')}
                        </span>
                      ) : (
                        <span className="inline-flex rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-fg">
                          {t('invitations.pending')}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {format.date(inv.createdAt)}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-end text-sm">
                      {!inv.acceptedAt && (
                        <button
                          type="button"
                          disabled={!canWrite}
                          onClick={() => setRevokingInvitationId(inv.id)}
                          aria-label={t('invitations.revokeLabel', { email: inv.email })}
                          className="text-xs font-medium text-danger-fg hover:underline disabled:opacity-50"
                        >
                          {t('invitations.revoke')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="px-6 py-8 text-center text-sm text-subtle">{t('invitations.empty')}</div>
        )}

        <div className="border-t border-line px-6 py-4">
          <h3 className="mb-3 text-sm font-semibold text-muted">{t('invitations.inviteTitle')}</h3>
          <form onSubmit={handleInvite} className="flex items-end gap-3">
            <div className="flex-1">
              <label htmlFor="field-invite-email" className="mb-1 block text-xs font-medium text-muted">
                {t('columns.email')}
              </label>
              <input
                id="field-invite-email"
                dir="ltr"
                type="email"
                required
                value={inviteForm.email}
                onChange={(e) => setInviteForm((f) => ({ ...f, email: e.target.value }))}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label htmlFor="field-invite-role" className="mb-1 block text-xs font-medium text-muted">
                {t('columns.role')}
              </label>
              <select
                id="field-invite-role"
                value={inviteForm.role}
                onChange={(e) => setInviteForm((f) => ({ ...f, role: e.target.value as OrgRole }))}
                className={ROLE_SELECT_CLS}
              >
                <option value="member">{t('roles.member')}</option>
                <option value="admin">{t('roles.admin')}</option>
                <option value="owner">{t('roles.owner')}</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={!canWrite || inviteMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {inviteMutation.isPending ? t('invitations.creating') : t('invitations.create')}
            </button>
          </form>
          {inviteMutation.isError && (
            <div className="mt-2 rounded-md bg-danger-soft p-2 text-xs text-danger-fg">
              {t('invitations.createFailed')}
            </div>
          )}
          {createdInvite && (
            <div
              role="status"
              data-testid="created-invitation"
              className="mt-3 space-y-2 rounded-md border border-line bg-hover p-3 text-sm"
            >
              <p className="font-medium text-fg">
                {rich('invitations.createdFor', { email: <Ltr>{createdInvite.email}</Ltr> })}
              </p>
              <p className="text-xs text-muted">
                {createdInvite.emailSent
                  ? rich('invitations.emailSent', { email: <Ltr>{createdInvite.email}</Ltr> })
                  : t('invitations.noEmailSent')}{' '}
                {t('invitations.createdHint', { expires: format.dateTime(createdInvite.expiresAt) })}
              </p>
              <div className="flex items-center gap-2">
                <input
                  id="field-invite-link"
                  dir="ltr"
                  aria-label={t('invitations.link')}
                  readOnly
                  value={createdInvite.acceptUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  className={`${INPUT_CLS} font-mono text-xs`}
                />
                <button
                  type="button"
                  onClick={copyInviteToken}
                  className="rounded-md border border-line px-3 py-2 text-xs font-medium text-fg hover:bg-surface"
                >
                  {inviteCopied ? t('common:status.copied') : t('common:actions.copy')}
                </button>
                <button
                  type="button"
                  onClick={() => setCreatedInvite(null)}
                  className="rounded-md px-3 py-2 text-xs text-muted hover:text-fg"
                >
                  {t('invitations.done')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        isOpen={!!revokingInvitationId}
        title={t('invitations.revokeTitle')}
        confirmText={t('invitations.revoke')}
        message={t('invitations.revokeMessage')}
        onConfirm={() => revokingInvitationId && revokeInvitationMutation.mutate(revokingInvitationId)}
        onCancel={() => setRevokingInvitationId(null)}
      />

      <ConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteTitle')}
        message={t('detail.deleteMessage', { name: org.name })}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDelete(false)}
      />

      <ConfirmDialog
        isOpen={!!removingMemberId}
        title={t('members.removeTitle')}
        message={t('members.removeMessage', { name: memberToRemove?.user?.username ?? removingMemberId ?? '' })}
        onConfirm={() => {
          if (removingMemberId) removeMemberMutation.mutate(removingMemberId);
        }}
        onCancel={() => setRemovingMemberId(null)}
      />
    </div>
  );
}
