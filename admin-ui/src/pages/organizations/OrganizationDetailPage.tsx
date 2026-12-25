import { useActionMutation } from '../../hooks/useActionMutation';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useFormFeedback } from '../identity-providers/useFormFeedback';
import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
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
import type { Organization, OrgMemberWithUser } from '../../api/organizations';
import { getUsers, type UserListFilters } from '../../api/users';
import UserSearchFilters from '../../components/users/UserSearchFilters';
import ActionConfirmDialog from '../identity-providers/ActionConfirmDialog';
import OrganizationSsoCard from './OrganizationSsoCard';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useNotify } from '../../hooks/useNotify';
import CopyValueButton from '../identity-providers/CopyValueButton';
import { Button, EmptyState, Ltr, QueryState } from '../../components/ui';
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
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${classes[role]}`}
    >
      {t(`roles.${role}` as const)}
    </span>
  );
}

const INPUT_CLS =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

const ROLE_SELECT_CLS =
  'rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

export default function OrganizationDetailPage() {
  const { t } = useT('organizations');
  const { name, slug } = useParams<{ name: string; slug: string }>();
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['organization', name, slug],
    queryFn: () => getOrganization(name!, slug!),
    enabled: !!name && !!slug,
  });
  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('detail.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {name && slug && query.data && (
        <OrganizationDetails
          key={`${name}/${slug}`}
          name={name}
          slug={slug}
          org={query.data}
        />
      )}
    </QueryState>
  );
}

function OrganizationDetails({
  name,
  slug,
  org,
}: {
  name: string;
  slug: string;
  org: Organization;
}) {
  const notify = useNotify();
  const { t, rich } = useT('organizations');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [showDelete, setShowDelete] = useState(false);
  const [addForm, setAddForm] = useState({
    userId: '',
    role: 'member' as OrgRole,
  });
  const [memberFilters, setMemberFilters] = useState<UserListFilters | null>(
    null,
  );
  const [inviteForm, setInviteForm] = useState({
    email: '',
    role: 'member' as OrgRole,
  });

  const membersQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['org-members', name, slug],
    queryFn: () => getOrgMembers(name, slug),
  });
  const members = membersQuery.data ?? [];

  const userResultsQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['org-member-users', name, memberFilters],
    queryFn: () => getUsers(name, 1, 20, memberFilters ?? {}),
    enabled: !!name && canWrite && memberFilters !== null,
  });
  const userResults =
    userResultsQuery.data?.users.filter(
      (user) => !members.some((member) => member.userId === user.id),
    ) ?? [];

  const invitationsQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['org-invitations', name, slug],
    queryFn: () => getOrgInvitations(name, slug),
  });
  const invitations = invitationsQuery.data ?? [];

  const initialForm = {
    name: org.name,
    displayName: org.displayName ?? '',
    description: org.description ?? '',
    logoUrl: org.logoUrl ?? '',
    primaryColor: org.primaryColor ?? '',
    requireMfa: org.requireMfa,
    enabled: org.enabled,
  };
  const [draft, setDraft] = useState<typeof initialForm>();
  const form = draft ?? initialForm;

  const updateMutation = useActionMutation({
    success: ['organizations', 'detail.updated'],
    onError: markInlineFeedback,
    mutationFn: () =>
      updateOrganization(name, slug, {
        name: form.name,
        displayName: form.displayName || null,
        description: form.description || null,
        logoUrl: form.logoUrl || null,
        ...((org.primaryColor ?? '') !== form.primaryColor
          ? { primaryColor: form.primaryColor || null }
          : {}),
        requireMfa: form.requireMfa,
        enabled: form.enabled,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['organization', name, slug],
      });
      setDraft(undefined);

      queryClient.invalidateQueries({ queryKey: ['organizations', name] });
    },
  });

  const feedback = useFormFeedback(
    updateMutation.error,
    t('detail.updateFailed'),
  );

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteOrganization(name, slug),
    onSuccess: () => {
      notify('success', ['organizations', 'detail.deleted']);
      queryClient.invalidateQueries({ queryKey: ['organizations', name] });
      navigate(`/console/realms/${name}/organizations`);
    },
  });

  const addMemberMutation = useActionMutation({
    success: ['organizations', 'members.added'],
    onError: markInlineFeedback,
    mutationFn: () =>
      addOrgMember(name, slug, { userId: addForm.userId, role: addForm.role }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['organizations', name] });
      queryClient.invalidateQueries({ queryKey: ['org-members', name, slug] });
      setAddForm({ userId: '', role: 'member' });
    },
  });

  const memberFeedback = useFormFeedback(
    addMemberMutation.error,
    t('members.addFailed'),
  );

  const inviteMutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: async (invite: typeof inviteForm) => {
      const { id, acceptUrl, expiresAt, emailSent } = await createOrgInvitation(
        name,
        slug,
        invite,
      );
      return { id, email: invite.email, acceptUrl, expiresAt, emailSent };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['org-invitations', name, slug],
      });
      setInviteForm({ email: '', role: 'member' });
    },
  });
  const createdInvite = inviteMutation.data;
  const inviteFeedback = useFormFeedback(
    inviteMutation.error,
    t('invitations.createFailed'),
  );
  const [revokingInvitationId, setRevokingInvitationId] = useState<
    string | null
  >(null);
  const revokeInvitationMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (invitationId: string) =>
      revokeOrgInvitation(name, slug, invitationId),
    onSuccess: (_, id) => {
      if (createdInvite?.id === id) inviteMutation.reset();
      notify('success', ['organizations', 'invitations.revoked']);
      queryClient.invalidateQueries({
        queryKey: ['org-invitations', name, slug],
      });
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (canWrite) updateMutation.mutate();
  }

  function handleAddMember(e: FormEvent) {
    e.preventDefault();
    if (canWrite && addForm.userId) addMemberMutation.mutate();
  }

  function handleInvite(e: FormEvent) {
    e.preventDefault();
    if (canWrite && !createdInvite) inviteMutation.mutate(inviteForm);
  }

  const set = (field: string, value: string | boolean) =>
    setDraft({ ...form, [field]: value });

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
            disabled={updateMutation.isPending}
            onClick={() => setShowDelete(true)}
            className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
          >
            {t('common:actions.delete')}
          </button>
        )}
      </div>

      {/* Settings */}
      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <fieldset
          disabled={!canWrite || updateMutation.isPending}
          className="min-w-0 space-y-6"
        >
          <h2 className="text-lg font-semibold text-fg">
            {t('detail.settings')}
          </h2>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="field-org-slug"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.slug')}
              </label>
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
              <label
                htmlFor="field-org-name"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.nameRequired')}
              </label>
              <input
                {...feedback.field('name')}
                id="field-org-name"
                type="text"
                required
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
                className={INPUT_CLS}
              />
              {feedback.message('name')}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="field-org-displayName"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.displayName')}
              </label>
              <input
                {...feedback.field('displayName')}
                id="field-org-displayName"
                type="text"
                value={form.displayName}
                onChange={(e) => set('displayName', e.target.value)}
                className={INPUT_CLS}
              />
              {feedback.message('displayName')}
            </div>
            <div>
              <label
                htmlFor="field-org-logoUrl"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.logoUrl')}
              </label>
              <input
                {...feedback.field('logoUrl')}
                id="field-org-logoUrl"
                dir="ltr"
                type="url"
                value={form.logoUrl}
                onChange={(e) => set('logoUrl', e.target.value)}
                className={INPUT_CLS}
              />
              {feedback.message('logoUrl')}
            </div>
          </div>

          <div>
            <label
              htmlFor="field-org-description"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('form.description')}
            </label>
            <textarea
              {...feedback.field('description')}
              id="field-org-description"
              rows={3}
              value={form.description}
              onChange={(e) => set('description', e.target.value)}
              className={INPUT_CLS}
            />
            {feedback.message('description')}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="field-org-primaryColor"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.primaryColor')}
              </label>
              <input
                {...feedback.field('primaryColor')}
                id="field-org-primaryColor"
                type="text"
                dir="ltr"
                pattern={
                  form.primaryColor === org.primaryColor
                    ? undefined
                    : '#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})'
                }
                placeholder={t('form.primaryColorPlaceholder')}
                value={form.primaryColor}
                onChange={(e) => set('primaryColor', e.target.value)}
                className={INPUT_CLS}
              />
              {feedback.message('primaryColor')}
            </div>
            <div className="space-y-3 pt-6">
              <label className="flex items-center gap-2">
                <input
                  {...feedback.field('requireMfa')}
                  type="checkbox"
                  id="field-org-requireMfa"
                  checked={form.requireMfa}
                  onChange={(e) => set('requireMfa', e.target.checked)}
                  className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                />
                {feedback.message('requireMfa')}
                <span className="text-sm font-medium text-muted">
                  {t('form.requireMfa')}
                </span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  {...feedback.field('enabled')}
                  type="checkbox"
                  id="field-org-enabled"
                  checked={form.enabled}
                  onChange={(e) => set('enabled', e.target.checked)}
                  className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                />
                {feedback.message('enabled')}
                <span className="text-sm font-medium text-muted">
                  {t('common:status.enabled')}
                </span>
              </label>
            </div>
          </div>
        </fieldset>
        {feedback.summary}

        {!canWrite && (
          <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <Button
            type="submit"
            disabled={!canWrite}
            loading={updateMutation.isPending}
            loadingLabel={t('detail.saving')}
          >
            {t('common:actions.saveChanges')}
          </Button>
        </div>
      </form>

      <OrganizationSsoCard
        realmName={name}
        slug={slug}
        org={org}
        canWrite={canWrite}
      />

      {/* Members */}
      <div className="rounded-lg border border-line bg-surface shadow-sm">
        <div className="border-b border-line px-6 py-4">
          <h2 className="text-lg font-semibold text-fg">
            {t('members.title')}
          </h2>
        </div>

        <QueryState
          query={membersQuery}
          loading={t('common:status.loading')}
          failed={t('members.loadFailed')}
          empty={
            members.length === 0 && <EmptyState title={t('members.empty')} />
          }
        >
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('members.columns.username')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('columns.email')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('columns.role')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('members.columns.joinedAt')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('columns.actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {members.map((member) => (
                  <tr key={member.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-fg">
                      <Ltr>{member.user?.username ?? member.userId}</Ltr>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {member.user?.email ? (
                        <Ltr>{member.user.email}</Ltr>
                      ) : (
                        '-'
                      )}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <RoleBadge role={member.role} />
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {format.date(member.joinedAt)}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4">
                      <MemberActions
                        name={name}
                        slug={slug}
                        member={member}
                        canWrite={canWrite}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </QueryState>

        {canWrite && (
          <div className="border-t border-line px-6 py-4">
            <h3 className="mb-3 text-sm font-semibold text-muted">
              {t('members.addTitle')}
            </h3>
            <fieldset
              aria-busy={userResultsQuery.isFetching}
              disabled={
                userResultsQuery.isFetching || addMemberMutation.isPending
              }
            >
              <UserSearchFilters
                realmName={name}
                onApply={(filters) => {
                  addMemberMutation.reset();
                  setMemberFilters(filters);
                  setAddForm((f) => ({ ...f, userId: '' }));
                }}
              />
            </fieldset>
            {memberFilters && (
              <QueryState
                query={userResultsQuery}
                loading={t('common:status.loading')}
                failed={t('members.searchFailed')}
                empty={
                  userResults.length === 0 && (
                    <EmptyState title={t('members.noResults')} />
                  )
                }
              >
                <form onSubmit={handleAddMember}>
                  <fieldset
                    disabled={addMemberMutation.isPending}
                    className="flex flex-wrap items-end gap-3"
                  >
                    <div className="flex-1">
                      <label
                        htmlFor="field-add-userId"
                        className="mb-1 block text-xs font-medium text-muted"
                      >
                        {t('members.columns.username')}
                      </label>
                      <select
                        {...memberFeedback.field('userId')}
                        id="field-add-userId"
                        dir="ltr"
                        required
                        value={addForm.userId}
                        onChange={(e) =>
                          setAddForm((f) => ({ ...f, userId: e.target.value }))
                        }
                        className={INPUT_CLS}
                      >
                        <option value="">{t('members.selectUser')}</option>
                        {userResults.map((user) => (
                          <option key={user.id} value={user.id}>
                            {user.email
                              ? `${user.username} (${user.email})`
                              : user.username}
                          </option>
                        ))}
                      </select>
                      {memberFeedback.message('userId')}
                    </div>
                    <div>
                      <label
                        htmlFor="field-add-role"
                        className="mb-1 block text-xs font-medium text-muted"
                      >
                        {t('columns.role')}
                      </label>
                      <select
                        {...memberFeedback.field('role')}
                        id="field-add-role"
                        value={addForm.role}
                        onChange={(e) =>
                          setAddForm((f) => ({
                            ...f,
                            role: e.target.value as OrgRole,
                          }))
                        }
                        className={ROLE_SELECT_CLS}
                      >
                        <option value="member">{t('roles.member')}</option>
                        <option value="admin">{t('roles.admin')}</option>
                        <option value="owner">{t('roles.owner')}</option>
                      </select>
                      {memberFeedback.message('role')}
                    </div>
                    <Button
                      type="submit"
                      disabled={!addForm.userId}
                      loading={addMemberMutation.isPending}
                      loadingLabel={t('members.adding')}
                    >
                      {t('common:actions.add')}
                    </Button>
                  </fieldset>
                </form>
                {memberFeedback.summary}
              </QueryState>
            )}
          </div>
        )}
      </div>

      {/* Invitations */}
      <div className="rounded-lg border border-line bg-surface shadow-sm">
        <div className="border-b border-line px-6 py-4">
          <h2 className="text-lg font-semibold text-fg">
            {t('invitations.title')}
          </h2>
        </div>

        <QueryState
          query={invitationsQuery}
          loading={t('common:status.loading')}
          failed={t('invitations.loadFailed')}
          empty={
            invitations.length === 0 && (
              <EmptyState title={t('invitations.empty')} />
            )
          }
        >
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('columns.email')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('columns.role')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('columns.status')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('columns.created')}
                  </th>
                  <th className="px-6 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
                    <span className="sr-only">{t('columns.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {invitations.map((inv) => (
                  <tr key={inv.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-fg">
                      <Ltr>{inv.email}</Ltr>
                    </td>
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
                          aria-label={t('invitations.revokeLabel', {
                            email: inv.email,
                          })}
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
        </QueryState>

        <div className="border-t border-line px-6 py-4">
          <h3 className="mb-3 text-sm font-semibold text-muted">
            {t('invitations.inviteTitle')}
          </h3>
          <form onSubmit={handleInvite}>
            <fieldset
              disabled={
                !canWrite || inviteMutation.isPending || !!createdInvite
              }
              className="flex flex-wrap items-end gap-3"
            >
              <div className="flex-1">
                <label
                  htmlFor="field-invite-email"
                  className="mb-1 block text-xs font-medium text-muted"
                >
                  {t('columns.email')}
                </label>
                <input
                  {...inviteFeedback.field('email')}
                  id="field-invite-email"
                  dir="ltr"
                  type="email"
                  required
                  value={inviteForm.email}
                  onChange={(e) =>
                    setInviteForm((f) => ({ ...f, email: e.target.value }))
                  }
                  className={INPUT_CLS}
                />
                {inviteFeedback.message('email')}
              </div>
              <div>
                <label
                  htmlFor="field-invite-role"
                  className="mb-1 block text-xs font-medium text-muted"
                >
                  {t('columns.role')}
                </label>
                <select
                  {...inviteFeedback.field('role')}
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
                  <option value="member">{t('roles.member')}</option>
                  <option value="admin">{t('roles.admin')}</option>
                  <option value="owner">{t('roles.owner')}</option>
                </select>
                {inviteFeedback.message('role')}
              </div>
              <Button
                type="submit"
                loading={inviteMutation.isPending}
                loadingLabel={t('invitations.creating')}
              >
                {t('invitations.create')}
              </Button>
            </fieldset>
          </form>
          {inviteFeedback.summary}
          {canWrite && createdInvite && (
            <div
              data-testid="created-invitation"
              className="mt-3 space-y-2 rounded-md border border-line bg-hover p-3 text-sm"
            >
              <p role="status" className="font-medium text-fg">
                {rich('invitations.createdFor', {
                  email: <Ltr>{createdInvite.email}</Ltr>,
                })}
              </p>
              <p className="text-xs text-muted">
                {createdInvite.emailSent
                  ? rich('invitations.emailSent', {
                      email: <Ltr>{createdInvite.email}</Ltr>,
                    })
                  : t('invitations.noEmailSent')}{' '}
                {t('invitations.createdHint', {
                  expires: format.dateTime(createdInvite.expiresAt),
                })}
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
                <CopyValueButton
                  value={createdInvite.acceptUrl}
                  failed={t('copyFailed')}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={inviteMutation.reset}
                >
                  {t('invitations.done')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      <ActionConfirmDialog
        isOpen={!!revokingInvitationId}
        title={t('invitations.revokeTitle')}
        confirmText={t('invitations.revoke')}
        message={t('invitations.revokeMessage')}
        onConfirm={() =>
          revokeInvitationMutation.mutateAsync(revokingInvitationId!)
        }
        onClose={() => setRevokingInvitationId(null)}
      />

      <ActionConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteTitle')}
        message={t('detail.deleteMessage', { name: org.name })}
        onConfirm={() => deleteMutation.mutateAsync()}
        onClose={() => setShowDelete(false)}
      />
    </div>
  );
}

function MemberActions({
  name,
  slug,
  member,
  canWrite,
}: {
  name: string;
  slug: string;
  member: OrgMemberWithUser;
  canWrite: boolean;
}) {
  const { t } = useT('organizations');
  const client = useQueryClient();
  const notify = useNotify();
  const [removing, setRemoving] = useState(false);
  const [draft, setDraft] = useState<OrgRole>();
  const role = draft ?? member.role;
  const refresh = () =>
    client.invalidateQueries({ queryKey: ['org-members', name, slug] });
  const update = useActionMutation({
    success: ['organizations', 'members.updated'],
    onError: markInlineFeedback,
    mutationFn: () => updateOrgMember(name, slug, member.userId, { role }),
    onSuccess: async () => {
      await refresh();
      setDraft(undefined);
    },
  });
  const feedback = useFormFeedback(update.error);
  const remove = useActionMutation({
    feedback: 'local',
    mutationFn: () => removeOrgMember(name, slug, member.userId),
    onSuccess: () => {
      notify('success', ['organizations', 'members.removed']);
      client.invalidateQueries({ queryKey: ['organizations', name] });
      return refresh();
    },
  });

  return (
    <>
      <div className="flex items-center gap-2">
        <select
          className={ROLE_SELECT_CLS}
          aria-label={t('columns.role')}
          value={role}
          disabled={!canWrite || update.isPending || remove.isPending}
          {...feedback.field('role')}
          onChange={(e) => setDraft(e.target.value as OrgRole)}
        >
          <option value="member">{t('roles.member')}</option>
          <option value="admin">{t('roles.admin')}</option>
          <option value="owner">{t('roles.owner')}</option>
        </select>
        <Button
          size="xs"
          disabled={!canWrite || member.role === role || remove.isPending}
          loading={update.isPending}
          onClick={() => update.mutate()}
        >
          {t('members.update')}
        </Button>
        {canWrite && (
          <Button
            size="xs"
            variant="danger"
            disabled={update.isPending}
            loading={remove.isPending}
            onClick={() => setRemoving(true)}
          >
            {t('common:actions.remove')}
          </Button>
        )}
      </div>
      {feedback.message('role')}
      {feedback.summary}
      <ActionConfirmDialog
        isOpen={removing}
        title={t('members.removeTitle')}
        message={t('members.removeMessage', {
          name: member.user?.username ?? member.userId,
        })}
        onConfirm={() => remove.mutateAsync()}
        onClose={() => setRemoving(false)}
      />
    </>
  );
}
