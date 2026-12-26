import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getUserById,
  deleteUser,
  impersonateUser,
  getActiveImpersonations,
  endImpersonation,
  type ActiveImpersonation,
} from '../../api/users';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import type { User } from '../../types';
import ConfirmDialog from '../../components/ConfirmDialog';
import UserConsentPanel from '../../components/consent/UserConsentPanel';
import UserAttributesSection from '../../components/users/UserAttributesSection';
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
        <UserDetails
          key={`${name}/${id}`}
          name={name}
          id={id}
          user={query.data}
        />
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
        <code
          dir="ltr"
          className="flex-1 truncate rounded bg-warning-soft px-2 py-1 text-xs text-warning-fg"
        >
          {value}
        </code>
        <Button
          variant="secondary"
          size="xs"
          loading={copy.isPending}
          onClick={() => copy.mutate()}
        >
          {t('common:actions.copy')}
        </Button>
      </div>
      {copy.isSuccess && <p role="status">{t('common:status.copied')}</p>}
      {copy.isError && <Alert>{t('detail.copyFailed')}</Alert>}
    </div>
  );
}

function UserDetails({
  name,
  id,
  user,
}: {
  name: string;
  id: string;
  user: User;
}) {
  const { t, rich } = useT('users');
  const format = useFormat();
  const notify = useNotify();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showDelete, setShowDelete] = useState(false);
  const [endSessionId, setEndSessionId] = useState<string | null>(null);
  const {
    known,
    canManageServer,
    canWriteRealm,
    isApiKey,
    username: admin,
  } = usePermissions();
  const canImpersonate = known && canWriteRealm(name) && !isApiKey;

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteUser(name, id),
    onSuccess: () => {
      notify('success', ['users', 'detail.deleted']);
      queryClient.invalidateQueries({ queryKey: ['users', name] });
      queryClient.invalidateQueries({ queryKey: ['roleUsers', name] });
      queryClient.invalidateQueries({ queryKey: ['lockedUsers', name] });
      navigate(`/console/realms/${name}/users`);
    },
  });

  const impersonationsKey = ['impersonations', name, id, admin];
  const impersonations = useQuery({
    queryKey: impersonationsKey,
    queryFn: () => getActiveImpersonations(name, id),
    enabled: canImpersonate,
    refetchInterval: (query) => (query.state.data?.length ? 30_000 : false),
    gcTime: 0,
    meta: { feedback: 'local' },
  });

  function refreshSessions() {
    queryClient.invalidateQueries({ queryKey: ['userSessions', name, id] });
    queryClient.invalidateQueries({ queryKey: ['sessions', name] });
  }

  const impersonateMutation = useActionMutation({
    feedback: 'local',
    mutationKey: ['start', ...impersonationsKey],
    gcTime: 0,
    mutationFn: () => impersonateUser(name, id),
    onSuccess: async ({ impersonationSessionId, expiresIn }) => {
      // Only session metadata belongs in the list. Dismissing tokens must leave End available.
      await queryClient.cancelQueries({ queryKey: impersonationsKey });
      const now = Date.now();
      queryClient.setQueryData<ActiveImpersonation[]>(
        impersonationsKey,
        (sessions = []) => [
          {
            impersonationSessionId,
            createdAt: new Date(now).toISOString(),
            expiresAt: new Date(now + expiresIn * 1000).toISOString(),
          },
          ...sessions.filter(
            (s) => s.impersonationSessionId !== impersonationSessionId,
          ),
        ],
      );
      refreshSessions();
    },
  });

  const endMutation = useActionMutation({
    feedback: 'local',
    mutationKey: ['end', ...impersonationsKey],
    mutationFn: (sessionId: string) => endImpersonation(name, sessionId),
    onSuccess: async (_, sessionId) => {
      if (impersonateMutation.data?.impersonationSessionId === sessionId) {
        impersonateMutation.reset();
      }
      await queryClient.cancelQueries({ queryKey: impersonationsKey });
      queryClient.setQueryData<ActiveImpersonation[]>(
        impersonationsKey,
        (sessions) =>
          sessions?.filter((s) => s.impersonationSessionId !== sessionId),
      );
      refreshSessions();
    },
  });

  const active = canImpersonate ? (impersonations.data ?? []) : [];
  const impersonationResult = active.some(
    (s) =>
      s.impersonationSessionId ===
      impersonateMutation.data?.impersonationSessionId,
  )
    ? impersonateMutation.data
    : undefined;
  const selected = active.find(
    (s) => s.impersonationSessionId === endSessionId,
  );
  const busy = impersonateMutation.isPending || endMutation.isPending;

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
            <Button
              variant="secondary"
              onClick={() => {
                endMutation.reset();
                impersonateMutation.mutate();
              }}
              loading={impersonateMutation.isPending}
              loadingLabel={t('detail.generating')}
              disabled={busy || impersonations.isLoading}
            >
              {t('detail.impersonate')}
            </Button>
          )}
          {canManageServer && (
            <Button
              variant="danger"
              loading={deleteMutation.isPending}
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
              <h3 className="text-sm font-semibold text-warning-fg">
                {t('detail.impersonation.title')}
              </h3>
              <p className="break-all text-xs text-warning-fg">
                {rich('detail.impersonation.session', {
                  id: <Ltr>{impersonationResult.impersonationSessionId}</Ltr>,
                })}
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
              onClick={impersonateMutation.reset}
              aria-label={t('common:actions.close')}
              className="text-warning-fg hover:text-warning"
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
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
          </div>
          <div className="mt-3 space-y-2">
            <TokenValue
              label={t('detail.impersonation.accessToken')}
              value={impersonationResult.accessToken}
            />
            {impersonationResult.refreshToken && (
              <TokenValue
                label={t('detail.impersonation.refreshToken')}
                value={impersonationResult.refreshToken}
              />
            )}
          </div>
        </div>
      )}

      {impersonateMutation.isError &&
        !isAuthInterruption(impersonateMutation.error) && (
          <Alert title={t('detail.impersonateFailed')}>
            {normalizeApiError(impersonateMutation.error).message}
          </Alert>
        )}

      {canImpersonate && (
        <QueryState
          query={impersonations}
          loading={t('common:status.loading')}
          failed={t('detail.impersonation.loadFailed')}
          empty={
            !active.length && (
              <p className="text-sm text-muted">
                {t('detail.impersonation.none')}
              </p>
            )
          }
        >
          <section className="space-y-3 rounded-lg border border-line bg-surface p-4 shadow-sm">
            <h2 className="text-lg font-semibold text-fg">
              {t('detail.impersonation.active')}
            </h2>
            {active.map(({ impersonationSessionId, expiresAt }) => (
              <div
                key={impersonationSessionId}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <div className="text-sm text-fg">
                  <p className="break-all">
                    {rich('detail.impersonation.session', {
                      id: <Ltr>{impersonationSessionId}</Ltr>,
                    })}
                  </p>
                  <p className="text-xs text-subtle">
                    {t('detail.impersonation.expires', {
                      date: format.dateTime(expiresAt),
                    })}
                  </p>
                </div>
                <Button
                  variant="danger"
                  loading={
                    endMutation.isPending &&
                    endMutation.variables === impersonationSessionId
                  }
                  loadingLabel={t('detail.impersonation.ending')}
                  onClick={() => {
                    endMutation.reset();
                    setEndSessionId(impersonationSessionId);
                  }}
                  disabled={busy}
                >
                  {t('detail.impersonation.end')}
                </Button>
              </div>
            ))}
          </section>
        </QueryState>
      )}
      {endMutation.isSuccess && (
        <div
          role="status"
          className="rounded-md bg-success-soft p-3 text-sm text-success-fg"
        >
          {t('detail.impersonation.ended')}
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
          onClose={() => setEndSessionId(null)}
          onConfirm={() =>
            endMutation.mutateAsync(selected.impersonationSessionId)
          }
        />
      )}

      <UserProfileSection realmName={name} userId={id} user={user} />
      <UserSecuritySection
        realmName={name}
        userId={id}
        username={user.username}
      />
      <UserAttributesSection realmName={name} userId={id} />
      <UserConsentPanel realmName={name} userId={id} username={user.username} />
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
