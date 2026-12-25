import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AdminMe } from '../../api/adminAccess';
import { getLockedUsers } from '../../api/bruteForce';
import {
  ADMIN_MFA_EVENT,
  isAuthInterruption,
  waitForStepUp,
} from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import {
  getMfaStatus,
  getPasskeys,
  removePasskey,
  resetMfa,
  resetTotpMfa,
  resetSmsMfa,
  resetEmailMfa,
  resetPassword,
  unlockUser,
  type UserPasskey,
} from '../../api/users';
import { useAuthContext } from '../../context/AuthContext';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { usePermissions } from '../../hooks/usePermissions';
import { useFormat, useT, type TranslationKey } from '../../i18n';
import { withStepUp } from '../../utils/stepUp';
import ConfirmDialog from '../ConfirmDialog';
import PasswordInput from '../PasswordInput';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  QueryState,
  Switch,
} from '../ui';
import { invalidateUserSessions } from './invalidateUserSessions';

type UserSecuritySectionProps = {
  realmName: string;
  userId: string;
  username: string;
};

const METHOD_LABELS: Record<string, TranslationKey<'users'>> = {
  totp: 'security.methods.totp',
  sms: 'security.methods.sms',
  email: 'security.methods.email',
  webauthn: 'security.methods.webauthn',
};

type SecurityAction =
  | 'unlock'
  | 'resetMfa'
  | 'removeTotp'
  | 'removePhone'
  | 'turnOffEmail'
  | 'removePasskey';

// These controllers can return a session-ending 401 for an old MFA proof.
// Let the shared prompt finish before opening a second modal.
async function ensureRecentMfa(proof: NonNullable<AdminMe['mfa']>) {
  if (
    proof.verified &&
    proof.authTime &&
    proof.authTime > Date.now() / 1000 - 15 * 60
  )
    return true;
  const verified = proof.enrolled && waitForStepUp();
  window.dispatchEvent(
    new CustomEvent(ADMIN_MFA_EVENT, {
      detail: {
        code: proof.enrolled
          ? 'admin_recent_mfa_required'
          : 'admin_mfa_enrolment_required',
      },
    }),
  );
  return verified;
}

function PasswordForm({
  realmName,
  userId,
  username,
}: UserSecuritySectionProps) {
  const { t } = useT('users');
  const canWrite = usePermissions().canWriteRealm(realmName);
  const queryClient = useQueryClient();
  const notify = useNotify();
  const [newPassword, setNewPassword] = useState('');
  const [temporary, setTemporary] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const reset = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => resetPassword(realmName, userId, newPassword, temporary),
    onSuccess: () => {
      setNewPassword('');
      setTemporary(false);
      queryClient.invalidateQueries({ queryKey: ['user', realmName, userId] });
      invalidateUserSessions(queryClient, realmName, userId);
      notify('success', ['users', 'password.success']);
    },
  });
  const failure =
    reset.isError && !isAuthInterruption(reset.error)
      ? normalizeApiError(reset.error)
      : null;
  const error = failure?.fieldErrors.password?.join(' ');
  useEffect(() => {
    if (!confirm && error)
      document.getElementById('field-user-newPassword')?.focus();
  }, [confirm, error]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (canWrite && newPassword) setConfirm(true);
  }

  return (
    <>
      <form
        onSubmit={submit}
        className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <h2 className="text-lg font-semibold text-fg">{t('password.title')}</h2>
        <div>
          <label
            htmlFor="field-user-newPassword"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('password.new')}
          </label>
          <PasswordInput
            id="field-user-newPassword"
            required
            value={newPassword}
            disabled={!canWrite || reset.isPending}
            aria-invalid={!!error}
            aria-describedby={error ? 'reset-password-error' : undefined}
            onChange={(e) => {
              setNewPassword(e.target.value);
              if (reset.isError) reset.reset();
            }}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          {error && (
            <p id="reset-password-error" className="text-sm text-danger-fg">
              {error}
            </p>
          )}
        </div>
        <Switch
          label={t('password.temporary')}
          checked={temporary}
          onChange={setTemporary}
          disabled={!canWrite || reset.isPending}
        />
        {!confirm && failure && !error && <Alert>{failure.message}</Alert>}
        {!canWrite && <p className="text-xs text-subtle">{t('readOnly')}</p>}
        <div className="flex justify-end">
          <Button
            type="submit"
            variant="danger"
            disabled={!canWrite}
            loading={reset.isPending}
            loadingLabel={t('password.resetting')}
          >
            {t('password.reset')}
          </Button>
        </div>
      </form>
      <ConfirmDialog
        isOpen={confirm && canWrite}
        title={t('password.reset')}
        message={
          <>
            {t('password.confirm', { username })}
            {error && (
              <span className="mt-2 block text-danger-fg">{error}</span>
            )}
          </>
        }
        onClose={() => setConfirm(false)}
        onConfirm={() => reset.mutateAsync()}
      />
    </>
  );
}

export default function UserSecuritySection(props: UserSecuritySectionProps) {
  const { realmName, userId, username } = props;
  const { t } = useT('users');
  const format = useFormat();
  const { canWriteRealm, isApiKey, known } = usePermissions();
  const { token, apiKey } = useAuthContext();
  const canManage =
    canWriteRealm(realmName) && !isApiKey && !apiKey && (!token || known);
  const queryClient = useQueryClient();
  const notify = useNotify();
  const [action, setAction] = useState<SecurityAction | null>(null);
  const [keepPasskeys, setKeepPasskeys] = useState(false);
  const [passkey, setPasskey] = useState<UserPasskey | null>(null);

  const locks = useQuery({
    queryKey: ['lockedUsers', realmName],
    queryFn: () => getLockedUsers(realmName),
    refetchInterval: 30_000,
    meta: { feedback: 'local' },
  });
  const lock = locks.data?.find(
    (row) =>
      row.id === userId && Date.parse(row.lockedUntil) > locks.dataUpdatedAt,
  );
  const mfa = useQuery({
    queryKey: ['mfaStatus', realmName, userId],
    queryFn: () => getMfaStatus(realmName, userId),
    meta: { feedback: 'local' },
  });
  const methods = mfa.data?.methods ?? [];
  const passkeyCount = mfa.data?.passkeys ?? 0;
  const passkeys = useQuery({
    queryKey: ['userPasskeys', realmName, userId],
    queryFn: () => getPasskeys(realmName, userId),
    enabled: passkeyCount > 0,
    meta: { feedback: 'local' },
  });

  async function requestConfirmation(
    next: SecurityAction,
    credential?: UserPasskey,
  ) {
    const proof = queryClient.getQueryData<AdminMe>(['admin-me', token])?.mfa;
    if (proof && !(await ensureRecentMfa(proof))) return;
    setKeepPasskeys(false);
    setPasskey(credential ?? null);
    setAction(next);
  }

  const operations = {
    unlock: () => unlockUser(realmName, userId),
    resetMfa: () => resetMfa(realmName, userId, { keepPasskeys }),
    removeTotp: () => resetTotpMfa(realmName, userId),
    removePhone: () => resetSmsMfa(realmName, userId),
    turnOffEmail: () => resetEmailMfa(realmName, userId),
    removePasskey: () => removePasskey(realmName, userId, passkey!.id),
  };
  const change = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: (target: SecurityAction) => withStepUp(operations[target]),
    onSuccess: (_, target) => {
      if (target === 'unlock') {
        queryClient.invalidateQueries({ queryKey: ['lockedUsers', realmName] });
        queryClient.invalidateQueries({
          queryKey: ['user', realmName, userId],
        });
        queryClient.invalidateQueries({ queryKey: ['users', realmName] });
      } else {
        queryClient.invalidateQueries({
          queryKey: ['mfaStatus', realmName, userId],
        });
        queryClient.invalidateQueries({
          queryKey: ['userPasskeys', realmName, userId],
        });
        invalidateUserSessions(queryClient, realmName, userId);
      }
      notify('success', ['users', `security.${target}Success`]);
    },
  });

  function control(target: SecurityAction, credential?: UserPasskey) {
    return (
      canManage && (
        <Button
          variant="danger"
          size="sm"
          aria-label={
            credential &&
            t('security.removePasskeyLabel', {
              name: credential.friendlyName || credential.id,
            })
          }
          loading={
            change.isPending &&
            action === target &&
            passkey?.id === credential?.id
          }
          onClick={() => requestConfirmation(target, credential)}
        >
          {credential ? t('common:actions.remove') : t(`security.${target}`)}
        </Button>
      )
    );
  }

  const messages = {
    unlock: t('security.confirmUnlock', { username }),
    resetMfa: (
      <span className="block space-y-3">
        <span className="block">
          {keepPasskeys
            ? t('security.confirmResetMfaKeepPasskeys', { username })
            : t('security.confirmResetMfa', { username })}
        </span>
        {passkeyCount > 0 && (
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={keepPasskeys}
              disabled={change.isPending}
              onChange={(e) => setKeepPasskeys(e.target.checked)}
            />
            <span>{t('security.keepPasskeys', { count: passkeyCount })}</span>
          </label>
        )}
      </span>
    ),
    removePhone: t('security.confirmRemovePhone', { username }),
    turnOffEmail: t('security.confirmTurnOffEmail', { username }),
    removeTotp: t('security.confirmRemoveTotp', { username }),
    removePasskey: t('security.confirmRemovePasskey', {
      name: passkey?.friendlyName || t('security.passkey'),
      username,
    }),
  };
  return (
    <>
      <PasswordForm {...props} />
      <Card>
        <div className="space-y-4">
          <h2 className="text-lg font-semibold text-fg">
            {t('security.title')}
          </h2>
          <QueryState
            query={locks}
            loading={t('security.loadingLock')}
            failed={t('security.lockFailed')}
            empty={
              !lock && (
                <p className="text-sm text-muted">{t('security.unlocked')}</p>
              )
            }
          >
            {lock && (
              <div className="flex flex-wrap items-center gap-3">
                <Badge variant="warning">
                  {t('security.locked', {
                    date: format.dateTime(lock.lockedUntil),
                  })}
                </Badge>
                {control('unlock')}
              </div>
            )}
          </QueryState>
          <QueryState
            query={mfa}
            loading={t('security.loading')}
            failed={t('security.loadFailed')}
            notFound={t('detail.notFound')}
          >
            <h3 className="text-sm font-medium text-muted">
              {t('security.mfaStatus')}
            </h3>
            <div className="flex flex-wrap items-center gap-3">
              {mfa.data?.enabled ? (
                <>
                  <Badge variant="success">{t('common:status.enabled')}</Badge>
                  {methods.map((m) => (
                    <Badge key={m} variant="neutral">
                      {METHOD_LABELS[m] ? t(METHOD_LABELS[m]) : m}
                    </Badge>
                  ))}
                  {methods.includes('totp') && control('removeTotp')}
                  {methods.includes('sms') &&
                    methods.length > 1 &&
                    control('removePhone')}
                  {methods.includes('email') &&
                    methods.length > 1 &&
                    control('turnOffEmail')}
                </>
              ) : (
                <Badge variant="warning">{t('security.notConfigured')}</Badge>
              )}
              {(mfa.data?.enabled || passkeyCount > 0) && control('resetMfa')}
            </div>
            <h3 className="text-sm font-medium text-muted">
              {t('security.passkeys')}
            </h3>
            {passkeyCount === 0 ? (
              <p className="text-sm text-muted">{t('security.noPasskeys')}</p>
            ) : (
              <QueryState
                query={passkeys}
                loading={t('security.loading')}
                failed={t('security.passkeysFailed')}
                empty={
                  !passkeys.data?.length && (
                    <EmptyState title={t('security.noPasskeys')} />
                  )
                }
              >
                <ul className="divide-y divide-line">
                  {passkeys.data?.map((p) => (
                    <li
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2"
                    >
                      <div>
                        <p className="text-sm font-medium text-fg">
                          {p.friendlyName || t('security.passkey')}
                        </p>
                        <p className="text-xs text-subtle">
                          {p.lastUsedAt
                            ? t('security.passkeyUsed', {
                                added: format.date(p.createdAt),
                                used: format.date(p.lastUsedAt),
                              })
                            : t('security.passkeyNeverUsed', {
                                added: format.date(p.createdAt),
                              })}
                        </p>
                      </div>
                      {control('removePasskey', p)}
                    </li>
                  ))}
                </ul>
              </QueryState>
            )}
          </QueryState>
        </div>
      </Card>
      {action && canManage && (
        <ConfirmDialog
          isOpen
          title={t(`security.${action}`)}
          message={messages[action]}
          confirmDisabled={action === 'unlock' && (!lock || locks.isError)}
          onConfirm={() => change.mutateAsync(action)}
          onClose={() => setAction(null)}
        />
      )}
    </>
  );
}
