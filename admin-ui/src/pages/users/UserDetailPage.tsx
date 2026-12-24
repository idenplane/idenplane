import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getUserById, deleteUser, impersonateUser } from '../../api/users';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import type { User } from '../../types';
import ConfirmDialog from '../../components/ConfirmDialog';
import UserProfileSection from '../../components/users/UserProfileSection';
import UserSecuritySection from '../../components/users/UserSecuritySection';
import UserRolesSection from '../../components/users/UserRolesSection';
import UserGroupsSection from '../../components/users/UserGroupsSection';
import UserSessionsSection from '../../components/users/UserSessionsSection';
import { Alert, Button, Ltr, QueryState } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { usePermissions } from '../../hooks/usePermissions';
import { useFormat, useT } from '../../i18n';

export default function UserDetailPage() {
  const { t } = useT('users');
  const { name, id } = useParams<{ name: string; id: string }>();
  const query = useQuery({
    queryKey: ['user', name, id],
    queryFn: () => getUserById(name!, id!),
    enabled: !!name && !!id,
    meta: { feedback: 'local' },
  });

  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('detail.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {name && id && query.data && (
        <UserDetails key={`${name}/${id}`} name={name} id={id} user={query.data} />
      )}
    </QueryState>
  );
}

function TokenValue({ label, value }: { label: string; value: string }) {
  const { t } = useT('users');
  const copy = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    networkMode: 'always',
    mutationFn: async () => navigator.clipboard.writeText(value),
  });
  return (
    <div>
      <span className="text-xs font-medium text-warning-fg">{label}</span>
      <div className="mt-1 flex items-center gap-2">
        <code dir="ltr" className="flex-1 truncate rounded bg-warning-soft px-2 py-1 text-xs text-warning-fg">{value}</code>
        <Button variant="secondary" size="xs" loading={copy.isPending} onClick={() => copy.mutate()}>
          {t('common:actions.copy')}
        </Button>
      </div>
      {copy.isSuccess && <p role="status">{t('common:status.copied')}</p>}
      {copy.isError && <Alert>{t('detail.copyFailed')}</Alert>}
    </div>
  );
}

function UserDetails({ name, id, user }: { name: string; id: string; user: User }) {
  const { t, rich } = useT('users');
  const format = useFormat();
  const notify = useNotify();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showDelete, setShowDelete] = useState(false);
  const { canManageServer, canWriteRealm } = usePermissions();
  const canWrite = canWriteRealm(name);

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteUser(name, id),
    onSuccess: () => {
      notify('success', ['users', 'detail.deleted']);
      queryClient.invalidateQueries({ queryKey: ['users', name] });
      navigate(`/console/realms/${name}/users`);
    },
  });

  const impersonateMutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => impersonateUser(name, id),
  });
  const impersonationResult = impersonateMutation.data;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{user.username}</h1>
          <p className="mt-1 text-sm text-subtle">{user.email}</p>
        </div>
        <div className="flex items-center gap-2">
          {canWrite && (
            <Button
              variant="secondary"
              onClick={() => impersonateMutation.mutate()}
              loading={impersonateMutation.isPending}
              loadingLabel={t('detail.generating')}
            >
              {t('detail.impersonate')}
            </Button>
          )}
          {canManageServer && (
            <Button
              variant="danger"
              onClick={() => setShowDelete(true)}
            >
              {t('detail.delete')}
            </Button>
          )}
        </div>
      </div>

      {impersonationResult && (
        <div className="rounded-lg border border-warning-soft bg-warning-soft p-4">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="text-sm font-semibold text-warning-fg"><span role="status">{t('detail.impersonation.title')}</span></h3>
              <p className="mt-0.5 text-xs text-warning">
                {rich('detail.impersonation.description', {
                  b: (chunks) => <span className="font-medium">{chunks}</span>,
                  username: <Ltr>{user.username}</Ltr>,
                  expiresIn: format.duration(impersonationResult.expiresIn),
                })}
              </p>
            </div>
            <button
              onClick={impersonateMutation.reset}
              aria-label={t('common:actions.close')}
              className="text-amber-400 hover:text-warning"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          <div className="mt-3 space-y-2">
            <TokenValue label={t('detail.impersonation.accessToken')} value={impersonationResult.accessToken} />
            {impersonationResult.refreshToken && (
              <TokenValue label={t('detail.impersonation.refreshToken')} value={impersonationResult.refreshToken} />
            )}
          </div>
        </div>
      )}

      {impersonateMutation.isError && !isAuthInterruption(impersonateMutation.error) && (
        <Alert title={t('detail.impersonateFailed')}>
          {normalizeApiError(impersonateMutation.error).message}
        </Alert>
      )}

      <UserProfileSection realmName={name} userId={id} user={user} />
      <UserSecuritySection realmName={name} userId={id} username={user.username} />
      <UserRolesSection realmName={name} userId={id} />
      <UserGroupsSection realmName={name} userId={id} />
      <UserSessionsSection realmName={name} userId={id} />

      <ConfirmDialog
        isOpen={showDelete}
        title={t('detail.delete')}
        message={t('detail.deleteMessage', { username: user.username })}
        onConfirm={() => deleteMutation.mutateAsync()}
        onClose={() => setShowDelete(false)}
      />
    </div>
  );
}
