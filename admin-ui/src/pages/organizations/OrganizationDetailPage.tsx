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
import type { OrgMember } from '../../api/organizations';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';

type OrgRole = 'owner' | 'admin' | 'member';

function RoleBadge({ role }: { role: OrgRole }) {
  const classes: Record<OrgRole, string> = {
    owner: 'bg-purple-100 text-purple-700',
    admin: 'bg-info-soft text-info-fg',
    member: 'bg-sunken text-muted',
  };
  return (
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${classes[role]}`}
    >
      {role.charAt(0).toUpperCase() + role.slice(1)}
    </span>
  );
}

const INPUT_CLS =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

const ROLE_SELECT_CLS =
  'rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

export default function OrganizationDetailPage() {
  const canWrite = useCanWriteRealm();
  const { name, slug } = useParams<{ name: string; slug: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [showDelete, setShowDelete] = useState(false);
  const [removingMemberId, setRemovingMemberId] = useState<string | null>(null);
  const [pendingRoles, setPendingRoles] = useState<Record<string, OrgRole>>({});
  const [addForm, setAddForm] = useState({
    userId: '',
    role: 'member' as OrgRole,
  });
  const [inviteForm, setInviteForm] = useState({
    email: '',
    role: 'member' as OrgRole,
  });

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
    primaryColor: '#6366f1',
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
      primaryColor: org.primaryColor ?? '#6366f1',
      requireMfa: org.requireMfa,
      enabled: org.enabled,
    });
  }

  const [seededMembers, setSeededMembers] = useState<OrgMember[] | undefined>(
    members,
  );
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
        displayName: form.displayName || undefined,
        description: form.description || undefined,
        logoUrl: form.logoUrl || undefined,
        primaryColor: form.primaryColor || undefined,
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
      addOrgMember(name!, slug!, {
        userId: addForm.userId,
        role: addForm.role,
      }),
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
  const [revokingInvitationId, setRevokingInvitationId] = useState<
    string | null
  >(null);

  const revokeInvitationMutation = useMutation({
    mutationFn: (invitationId: string) =>
      revokeOrgInvitation(name!, slug!, invitationId),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['org-invitations', name, slug],
      });
      setRevokingInvitationId(null);
    },
  });
  const [inviteCopied, setInviteCopied] = useState(false);

  const inviteMutation = useMutation({
    mutationFn: () =>
      createOrgInvitation(name!, slug!, {
        email: inviteForm.email,
        role: inviteForm.role,
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({
        queryKey: ['org-invitations', name, slug],
      });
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
    addMemberMutation.mutate();
  }

  function handleInvite(e: FormEvent) {
    e.preventDefault();
    inviteMutation.mutate();
  }

  const set = (field: string, value: string | boolean) =>
    setForm((f) => ({ ...f, [field]: value }));

  if (isLoading) {
    return <div className="text-subtle">Loading organization...</div>;
  }

  if (!org) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        Organization not found.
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
            Delete
          </button>
        )}
      </div>

      {/* Settings */}
      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <h2 className="text-lg font-semibold text-fg">Settings</h2>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="field-org-slug"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              Slug
            </label>
            <input
              id="field-org-slug"
              type="text"
              value={org.slug}
              disabled
              className="w-full rounded-md border border-line bg-sunken px-3 py-2 text-sm text-subtle"
            />
          </div>
          <div>
            <label
              htmlFor="field-org-name"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              Name *
            </label>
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
            <label
              htmlFor="field-org-displayName"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              Display Name
            </label>
            <input
              id="field-org-displayName"
              type="text"
              value={form.displayName}
              onChange={(e) => set('displayName', e.target.value)}
              className={INPUT_CLS}
            />
          </div>
          <div>
            <label
              htmlFor="field-org-logoUrl"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              Logo URL
            </label>
            <input
              id="field-org-logoUrl"
              type="url"
              value={form.logoUrl}
              onChange={(e) => set('logoUrl', e.target.value)}
              className={INPUT_CLS}
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="field-org-description"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            Description
          </label>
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
            <label
              htmlFor="field-org-primaryColor"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              Primary Color
            </label>
            <input
              id="field-org-primaryColor"
              type="color"
              value={form.primaryColor}
              onChange={(e) => set('primaryColor', e.target.value)}
              className="h-10 w-full cursor-pointer rounded-md border border-line-strong px-1 py-1"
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
              <span className="text-sm font-medium text-muted">
                Require MFA
              </span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                id="field-org-enabled"
                checked={form.enabled}
                onChange={(e) => set('enabled', e.target.checked)}
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <span className="text-sm font-medium text-muted">Enabled</span>
            </label>
          </div>
        </div>

        {updateMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            Organization updated successfully.
          </div>
        )}
        {updateMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            Failed to update organization.
          </div>
        )}

        {!canWrite && (
          <p className="text-xs text-subtle">
            Read-only: your admin role can't change this realm.
          </p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <button
            type="submit"
            disabled={!canWrite || updateMutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>

      {/* Members */}
      <div className="rounded-lg border border-line bg-surface shadow-sm">
        <div className="border-b border-line px-6 py-4">
          <h2 className="text-lg font-semibold text-fg">Members</h2>
        </div>

        {members && members.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                    Username
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                    Email
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                    Role
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {members.map((member) => (
                  <tr key={member.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-fg">
                      {member.user?.username ?? member.userId}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {member.user?.email ?? '-'}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <RoleBadge role={member.role} />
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
                          <option value="member">Member</option>
                          <option value="admin">Admin</option>
                          <option value="owner">Owner</option>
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
                          Update
                        </button>
                        {canWrite && (
                          <button
                            type="button"
                            onClick={() => setRemovingMemberId(member.userId)}
                            className="rounded-md border border-danger-soft px-2 py-1 text-xs font-medium text-danger-fg hover:bg-danger-soft"
                          >
                            Remove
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
          <div className="px-6 py-8 text-center text-sm text-subtle">
            No members yet.
          </div>
        )}

        <div className="border-t border-line px-6 py-4">
          <h3 className="mb-3 text-sm font-semibold text-muted">Add Member</h3>
          <form onSubmit={handleAddMember} className="flex items-end gap-3">
            <div className="flex-1">
              <label
                htmlFor="field-add-userId"
                className="mb-1 block text-xs font-medium text-muted"
              >
                User ID
              </label>
              <input
                id="field-add-userId"
                type="text"
                required
                value={addForm.userId}
                onChange={(e) =>
                  setAddForm((f) => ({ ...f, userId: e.target.value }))
                }
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label
                htmlFor="field-add-role"
                className="mb-1 block text-xs font-medium text-muted"
              >
                Role
              </label>
              <select
                id="field-add-role"
                value={addForm.role}
                onChange={(e) =>
                  setAddForm((f) => ({ ...f, role: e.target.value as OrgRole }))
                }
                className={ROLE_SELECT_CLS}
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
                <option value="owner">Owner</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={!canWrite || addMemberMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {addMemberMutation.isPending ? 'Adding...' : 'Add'}
            </button>
          </form>
          {addMemberMutation.isError && (
            <div className="mt-2 rounded-md bg-danger-soft p-2 text-xs text-danger-fg">
              Failed to add member.
            </div>
          )}
        </div>
      </div>

      {/* Invitations */}
      <div className="rounded-lg border border-line bg-surface shadow-sm">
        <div className="border-b border-line px-6 py-4">
          <h2 className="text-lg font-semibold text-fg">Invitations</h2>
        </div>

        {invitations && invitations.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                    Email
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                    Role
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                    Status
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                    Created
                  </th>
                  <th className="px-6 py-3 text-right text-xs font-medium uppercase tracking-wider text-subtle">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {invitations.map((inv) => (
                  <tr key={inv.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-fg">
                      {inv.email}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <RoleBadge role={inv.role} />
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      {inv.acceptedAt ? (
                        <span className="inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">
                          Accepted
                        </span>
                      ) : (
                        <span className="inline-flex rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-fg">
                          Pending
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {new Date(inv.createdAt).toLocaleDateString()}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-right text-sm">
                      {!inv.acceptedAt && (
                        <button
                          type="button"
                          disabled={!canWrite}
                          onClick={() => setRevokingInvitationId(inv.id)}
                          aria-label={`Revoke the invitation for ${inv.email}`}
                          className="text-xs font-medium text-danger-fg hover:underline disabled:opacity-50"
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="px-6 py-8 text-center text-sm text-subtle">
            No invitations yet.
          </div>
        )}

        <div className="border-t border-line px-6 py-4">
          <h3 className="mb-3 text-sm font-semibold text-muted">Invite User</h3>
          <form onSubmit={handleInvite} className="flex items-end gap-3">
            <div className="flex-1">
              <label
                htmlFor="field-invite-email"
                className="mb-1 block text-xs font-medium text-muted"
              >
                Email
              </label>
              <input
                id="field-invite-email"
                type="email"
                required
                value={inviteForm.email}
                onChange={(e) =>
                  setInviteForm((f) => ({ ...f, email: e.target.value }))
                }
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label
                htmlFor="field-invite-role"
                className="mb-1 block text-xs font-medium text-muted"
              >
                Role
              </label>
              <select
                id="field-invite-role"
                value={inviteForm.role}
                onChange={(e) =>
                  setInviteForm((f) => ({
                    ...f,
                    role: e.target.value as OrgRole,
                  }))
                }
                className={ROLE_SELECT_CLS}
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
                <option value="owner">Owner</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={!canWrite || inviteMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {inviteMutation.isPending ? 'Creating...' : 'Create invitation'}
            </button>
          </form>
          {inviteMutation.isError && (
            <div className="mt-2 rounded-md bg-danger-soft p-2 text-xs text-danger-fg">
              Failed to create the invitation.
            </div>
          )}
          {createdInvite && (
            <div
              role="status"
              data-testid="created-invitation"
              className="mt-3 space-y-2 rounded-md border border-line bg-hover p-3 text-sm"
            >
              <p className="font-medium text-fg">
                Invitation created for {createdInvite.email}
              </p>
              <p className="text-xs text-muted">
                {createdInvite.emailSent
                  ? `An email with the link to accept was sent to ${createdInvite.email}. `
                  : 'No email was sent (the realm has no email set up, or sending failed): send this link to the invited user yourself. '}
                The user signs in, or registers, with that address and accepts
                the invitation themselves. The link is shown only once;
                Idenplane stores only a hash of its token. Expires{' '}
                {new Date(createdInvite.expiresAt).toLocaleString()}.
              </p>
              <div className="flex items-center gap-2">
                <input
                  id="field-invite-link"
                  aria-label="Invitation link"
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
                  {inviteCopied ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  onClick={() => setCreatedInvite(null)}
                  className="rounded-md px-3 py-2 text-xs text-muted hover:text-fg"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        isOpen={!!revokingInvitationId}
        title="Revoke Invitation"
        confirmText="Revoke"
        message="Revoke this invitation? Its link stops working; you can invite the address again."
        onConfirm={() =>
          revokingInvitationId &&
          revokeInvitationMutation.mutate(revokingInvitationId)
        }
        onCancel={() => setRevokingInvitationId(null)}
      />

      <ConfirmDialog
        isOpen={showDelete}
        title="Delete Organization"
        message={`Are you sure you want to delete organization "${org.name}"? This action cannot be undone.`}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDelete(false)}
      />

      <ConfirmDialog
        isOpen={!!removingMemberId}
        title="Remove Member"
        message={`Are you sure you want to remove ${memberToRemove?.user?.username ?? removingMemberId} from this organization?`}
        onConfirm={() => {
          if (removingMemberId) removeMemberMutation.mutate(removingMemberId);
        }}
        onCancel={() => setRemovingMemberId(null)}
      />
    </div>
  );
}
