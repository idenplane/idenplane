import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getUserById, deleteUser, impersonateUser, type ImpersonationResult } from '../../api/users';
import ConfirmDialog from '../../components/ConfirmDialog';
import UserProfileSection from '../../components/users/UserProfileSection';
import UserSecuritySection from '../../components/users/UserSecuritySection';
import UserRolesSection from '../../components/users/UserRolesSection';
import UserGroupsSection from '../../components/users/UserGroupsSection';
import UserSessionsSection from '../../components/users/UserSessionsSection';
import { Ltr } from '../../components/ui';
import { usePermissions } from '../../hooks/usePermissions';
import { useFormat, useT } from '../../i18n';

export default function UserDetailPage() {
  const { t, rich } = useT('users');
  const format = useFormat();
  const { name, id } = useParams<{ name: string; id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showDelete, setShowDelete] = useState(false);
  const [impersonationResult, setImpersonationResult] = useState<ImpersonationResult | null>(null);
  const { canManageServer, canWriteRealm } = usePermissions();
  const canWrite = canWriteRealm(name);

  const { data: user, isLoading } = useQuery({
    queryKey: ['user', name, id],
    queryFn: () => getUserById(name!, id!),
    enabled: !!name && !!id,
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteUser(name!, id!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users', name] });
      navigate(`/console/realms/${name}/users`);
    },
  });

  const impersonateMutation = useMutation({
    mutationFn: () => impersonateUser(name!, id!),
    onSuccess: (result) => setImpersonationResult(result),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">{t('detail.loading')}</div>
      </div>
    );
  }

  if (!user || !name || !id) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        {t('detail.notFound')}
      </div>
    );
  }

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
            <button
              onClick={() => impersonateMutation.mutate()}
              disabled={impersonateMutation.isPending}
              className="rounded-md border border-warning-soft bg-warning-soft px-4 py-2 text-sm font-medium text-warning-fg hover:bg-warning-soft disabled:opacity-50"
            >
              {impersonateMutation.isPending ? t('detail.generating') : t('detail.impersonate')}
            </button>
          )}
          {canManageServer && (
            <button
              onClick={() => setShowDelete(true)}
              className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
            >
              {t('detail.delete')}
            </button>
          )}
        </div>
      </div>

      {impersonationResult && (
        <div className="rounded-lg border border-warning-soft bg-warning-soft p-4">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="text-sm font-semibold text-warning-fg">{t('detail.impersonation.title')}</h3>
              <p className="mt-0.5 text-xs text-warning">
                {rich('detail.impersonation.description', {
                  b: (chunks) => <span className="font-medium">{chunks}</span>,
                  username: <Ltr>{user.username}</Ltr>,
                  expiresIn: format.duration(impersonationResult.expiresIn),
                })}
              </p>
            </div>
            <button
              onClick={() => setImpersonationResult(null)}
              aria-label={t('common:actions.close')}
              className="text-amber-400 hover:text-warning"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          <div className="mt-3 space-y-2">
            <div>
              <span className="text-xs font-medium text-warning-fg">{t('detail.impersonation.accessToken')}</span>
              <div className="mt-1 flex items-center gap-2">
                <code className="flex-1 truncate rounded bg-warning-soft px-2 py-1 text-xs text-amber-900">{impersonationResult.accessToken}</code>
                <button
                  onClick={() => navigator.clipboard.writeText(impersonationResult.accessToken)}
                  className="shrink-0 rounded border border-warning-soft px-2 py-1 text-xs text-warning-fg hover:bg-warning-soft"
                >{t('common:actions.copy')}</button>
              </div>
            </div>
            {impersonationResult.refreshToken && (
              <div>
                <span className="text-xs font-medium text-warning-fg">{t('detail.impersonation.refreshToken')}</span>
                <div className="mt-1 flex items-center gap-2">
                  <code className="flex-1 truncate rounded bg-warning-soft px-2 py-1 text-xs text-amber-900">{impersonationResult.refreshToken}</code>
                  <button
                    onClick={() => navigator.clipboard.writeText(impersonationResult.refreshToken)}
                    className="shrink-0 rounded border border-warning-soft px-2 py-1 text-xs text-warning-fg hover:bg-warning-soft"
                  >{t('common:actions.copy')}</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {impersonateMutation.isError && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {t('detail.impersonateFailed')}
        </div>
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
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDelete(false)}
      />
    </div>
  );
}
