import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getUserById,
  deleteUser,
  impersonateUser,
  getActiveImpersonations,
  endImpersonation,
  type ActiveImpersonation,
} from '../../api/users';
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
  const [endSessionId, setEndSessionId] = useState<string | null>(null);
  const { known, canManageServer, canWriteRealm, isApiKey, username: admin } = usePermissions();
  const canImpersonate = known && canWriteRealm(name) && !isApiKey;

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

  const impersonationsKey = ['impersonations', name, id, admin];
  const impersonations = useQuery({
    queryKey: impersonationsKey,
    queryFn: () => getActiveImpersonations(name!, id!),
    enabled: canImpersonate && !!user,
    refetchInterval: (query) => query.state.data?.length ? 30_000 : false,
    gcTime: 0,
  });

  function refreshSessions() {
    queryClient.invalidateQueries({ queryKey: ['userSessions', name, id] });
    queryClient.invalidateQueries({ queryKey: ['sessions', name] });
  }

  const impersonateMutation = useMutation({
    mutationKey: ['start', ...impersonationsKey],
    gcTime: 0,
    mutationFn: () => impersonateUser(name!, id!),
    onSuccess: async ({ impersonationSessionId, expiresIn }) => {
      // Only session metadata belongs in the list. Dismissing tokens must leave End available.
      await queryClient.cancelQueries({ queryKey: impersonationsKey });
      const now = Date.now();
      queryClient.setQueryData<ActiveImpersonation[]>(impersonationsKey, (sessions = []) => [
        {
          impersonationSessionId,
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + expiresIn * 1000).toISOString(),
        },
        ...sessions.filter((s) => s.impersonationSessionId !== impersonationSessionId),
      ]);
      refreshSessions();
    },
  });

  const endMutation = useMutation({
    mutationKey: ['end', ...impersonationsKey],
    mutationFn: (sessionId: string) => endImpersonation(name!, sessionId),
    onSuccess: async (_, sessionId) => {
      if (impersonateMutation.data?.impersonationSessionId === sessionId) {
        impersonateMutation.reset();
      }
      await queryClient.cancelQueries({ queryKey: impersonationsKey });
      queryClient.setQueryData<ActiveImpersonation[]>(impersonationsKey, (sessions) =>
        sessions?.filter((s) => s.impersonationSessionId !== sessionId),
      );
      refreshSessions();
    },
  });

  const active = canImpersonate ? impersonations.data ?? [] : [];
  const impersonationResult = active.some(
    (s) => s.impersonationSessionId === impersonateMutation.data?.impersonationSessionId,
  ) ? impersonateMutation.data : undefined;
  const selected = active.find((s) => s.impersonationSessionId === endSessionId);
  const busy = impersonateMutation.isPending || endMutation.isPending;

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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-fg">{user.username}</h1>
          <p className="mt-1 text-sm text-subtle">{user.email}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canImpersonate && (
            <button
              onClick={() => {
                endMutation.reset();
                impersonateMutation.mutate();
              }}
              disabled={busy || impersonations.isLoading}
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
              <p className="break-all text-xs text-warning-fg">
                {rich('detail.impersonation.session', { id: <Ltr>{impersonationResult.impersonationSessionId}</Ltr> })}
              </p>
              <p role="status" className="mt-0.5 text-xs text-warning-fg">
                {rich('detail.impersonation.description', {
                  b: (chunks) => <span className="font-medium">{chunks}</span>,
                  username: <Ltr>{user.username}</Ltr>,
                  expiresIn: format.duration(impersonationResult.expiresIn),
                })}
              </p>
            </div>
            <button
              onClick={() => impersonateMutation.reset()}
              aria-label={t('common:actions.close')}
              className="text-warning-fg hover:text-warning"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          <div className="mt-3 space-y-2">
            <div>
              <span className="text-xs font-medium text-warning-fg">{t('detail.impersonation.accessToken')}</span>
              <div className="mt-1 flex items-center gap-2">
                <code dir="ltr" className="flex-1 truncate rounded bg-warning-soft px-2 py-1 text-xs text-warning-fg">{impersonationResult.accessToken}</code>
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
                  <code dir="ltr" className="flex-1 truncate rounded bg-warning-soft px-2 py-1 text-xs text-warning-fg">{impersonationResult.refreshToken}</code>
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
        <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {t('detail.impersonateFailed')}
        </div>
      )}

      {impersonations.isLoading && (
        <p role="status" className="text-sm text-subtle">{t('common:status.loading')}</p>
      )}
      {active.length > 0 && (
        <section className="space-y-3 rounded-lg border border-line bg-surface p-4 shadow-sm">
          <h2 className="text-lg font-semibold text-fg">{t('detail.impersonation.active')}</h2>
          {active.map(({ impersonationSessionId, expiresAt }) => (
            <div key={impersonationSessionId} className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm text-fg">
                <p className="break-all">
                  {rich('detail.impersonation.session', { id: <Ltr>{impersonationSessionId}</Ltr> })}
                </p>
                <p className="text-xs text-subtle">
                  {t('detail.impersonation.expires', { date: format.dateTime(expiresAt) })}
                </p>
              </div>
              <button
                onClick={() => {
                  endMutation.reset();
                  setEndSessionId(impersonationSessionId);
                }}
                disabled={busy}
                className="rounded-md border border-danger-soft px-3 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft disabled:opacity-50"
              >
                {endMutation.isPending && endMutation.variables === impersonationSessionId
                  ? t('detail.impersonation.ending') : t('detail.impersonation.end')}
              </button>
            </div>
          ))}
        </section>
      )}
      {canImpersonate && impersonations.isError && (
        <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {t('detail.impersonation.loadFailed')}
        </div>
      )}
      {endMutation.isSuccess && (
        <div role="status" className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
          {t('detail.impersonation.ended')}
        </div>
      )}
      {endMutation.isError && (
        <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {t('detail.impersonation.endFailed')}
        </div>
      )}
      {selected && (
        <ConfirmDialog
          isOpen
          title={t('detail.impersonation.end')}
          message={rich('detail.impersonation.confirm', {
            username: <Ltr>{user.username}</Ltr>,
            id: <Ltr>{selected.impersonationSessionId}</Ltr>,
          })}
          confirmText={t('detail.impersonation.end')}
          onCancel={() => setEndSessionId(null)}
          onConfirm={() => {
            setEndSessionId(null);
            endMutation.mutate(selected.impersonationSessionId);
          }}
        />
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
