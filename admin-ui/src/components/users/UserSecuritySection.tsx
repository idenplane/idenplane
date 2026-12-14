import { useState, type FormEvent } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getMfaStatus,
  getPasskeys,
  removePasskey,
  resetMfa,
  resetSmsMfa,
  resetEmailMfa,
  resetPassword,
  type UserPasskey,
} from '../../api/users';
import ConfirmDialog from '../ConfirmDialog';
import PasswordInput from '../PasswordInput';
import { Switch } from '../ui/Switch';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useFormat, useT, type TranslationKey } from '../../i18n';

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

export default function UserSecuritySection({ realmName, userId, username }: UserSecuritySectionProps) {
  const { t } = useT('users');
  const format = useFormat();
  const canWrite = useCanWriteRealm(realmName);
  const queryClient = useQueryClient();
  const [showResetMfa, setShowResetMfa] = useState(false);
  const [showResetSms, setShowResetSms] = useState(false);
  const [showResetEmail, setShowResetEmail] = useState(false);
  const [keepPasskeys, setKeepPasskeys] = useState(false);
  const [passkeyToRemove, setPasskeyToRemove] = useState<UserPasskey | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [temporary, setTemporary] = useState(false);
  const [passwordResult, setPasswordResult] = useState<'success' | 'error' | null>(null);

  const { data: mfaStatus } = useQuery({
    queryKey: ['mfaStatus', realmName, userId],
    queryFn: () => getMfaStatus(realmName, userId),
  });

  const passkeyCount = mfaStatus?.passkeys ?? 0;
  const { data: passkeys = [] } = useQuery({
    queryKey: ['userPasskeys', realmName, userId],
    queryFn: () => getPasskeys(realmName, userId),
    enabled: passkeyCount > 0,
  });

  const invalidateSecurity = () => {
    queryClient.invalidateQueries({ queryKey: ['mfaStatus', realmName, userId] });
    queryClient.invalidateQueries({ queryKey: ['userPasskeys', realmName, userId] });
  };

  const resetPwMutation = useMutation({
    mutationFn: () => resetPassword(realmName, userId, newPassword, temporary),
    onSuccess: () => {
      setNewPassword('');
      setTemporary(false);
      queryClient.invalidateQueries({ queryKey: ['user', realmName, userId] });
      setPasswordResult('success');
    },
    onError: () => {
      setPasswordResult('error');
    },
  });

  const resetMfaMutation = useMutation({
    mutationFn: () => resetMfa(realmName, userId, { keepPasskeys }),
    onSuccess: () => {
      invalidateSecurity();
      setShowResetMfa(false);
    },
  });

  const resetSmsMutation = useMutation({
    mutationFn: () => resetSmsMfa(realmName, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['mfaStatus', realmName, userId] });
      setShowResetSms(false);
    },
  });

  const resetEmailMutation = useMutation({
    mutationFn: () => resetEmailMfa(realmName, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['mfaStatus', realmName, userId] });
      setShowResetEmail(false);
    },
  });

  const removePasskeyMutation = useMutation({
    mutationFn: (id: string) => removePasskey(realmName, userId, id),
    onSuccess: () => {
      invalidateSecurity();
      setPasskeyToRemove(null);
    },
  });

  const methods = mfaStatus?.methods ?? [];
  const hasAnyFactor = !!mfaStatus?.enabled || passkeyCount > 0;

  function handleResetPassword(e: FormEvent) {
    e.preventDefault();
    setPasswordResult(null);
    resetPwMutation.mutate();
  }

  return (
    <>
      {/* Set Password */}
      <form onSubmit={handleResetPassword} className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('password.title')}</h2>

        <div>
          <label htmlFor="field-user-newPassword" className="mb-1.5 block text-sm font-medium text-muted">{t('password.new')}</label>
          <PasswordInput
            id="field-user-newPassword"
            required
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
        </div>

        <Switch
          label={t('password.temporary')}
          checked={temporary}
          onChange={setTemporary}
          disabled={!canWrite || resetPwMutation.isPending}
        />

        {passwordResult && (
          <div
            className={`rounded-md p-3 text-sm ${
              passwordResult === 'success'
                ? 'bg-success-soft text-success-fg'
                : 'bg-danger-soft text-danger-fg'
            }`}
          >
            {passwordResult === 'success' ? t('password.success') : t('password.failed')}
          </div>
        )}

        {!canWrite && (
          <p className="text-xs text-subtle">{t('readOnly')}</p>
        )}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={!canWrite || resetPwMutation.isPending}
            className="rounded-md bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-50"
          >
            {resetPwMutation.isPending ? t('password.resetting') : t('password.reset')}
          </button>
        </div>
      </form>

      {/* Security - MFA Status */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('security.title')}</h2>

        <div>
          <h3 className="mb-2 text-sm font-medium text-muted">{t('security.mfaStatus')}</h3>
          <div className="flex flex-wrap items-center gap-3">
            {mfaStatus?.enabled ? (
              <>
                <span className="inline-flex rounded-full bg-success-soft px-2.5 py-0.5 text-xs font-medium text-success-fg">
                  {t('common:status.enabled')}
                </span>
                {methods.map((m) => (
                  <span
                    key={m}
                    className="inline-flex rounded-full bg-active px-2.5 py-0.5 text-xs font-medium text-muted"
                  >
                    {METHOD_LABELS[m] ? t(METHOD_LABELS[m]) : m}
                  </span>
                ))}
                {canWrite && methods.includes('sms') && methods.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setShowResetSms(true)}
                    className="rounded-md border border-line px-3 py-1.5 text-sm font-medium text-muted hover:bg-active"
                  >
                    {t('security.removePhone')}
                  </button>
                )}
                {canWrite && methods.includes('email') && methods.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setShowResetEmail(true)}
                    className="rounded-md border border-line px-3 py-1.5 text-sm font-medium text-muted hover:bg-active"
                  >
                    {t('security.turnOffEmail')}
                  </button>
                )}
              </>
            ) : (
              <span className="inline-flex rounded-full bg-warning-soft px-2.5 py-0.5 text-xs font-medium text-warning-fg">
                {t('security.notConfigured')}
              </span>
            )}
            {/* Shown for a passkey-only user too: a passkey registered by
                someone who took the account over must be removable. */}
            {canWrite && hasAnyFactor && (
              <button
                type="button"
                onClick={() => {
                  setKeepPasskeys(false);
                  setShowResetMfa(true);
                }}
                className="rounded-md border border-danger-soft px-3 py-1.5 text-sm font-medium text-danger-fg hover:bg-danger-soft"
              >
                {t('security.resetMfa')}
              </button>
            )}
          </div>
        </div>

        <div>
          <h3 className="mb-2 text-sm font-medium text-muted">{t('security.passkeys')}</h3>
          {passkeyCount === 0 ? (
            <p className="text-sm text-subtle">{t('security.noPasskeys')}</p>
          ) : (
            <ul className="divide-y divide-line rounded-md border border-line">
              {passkeys.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-fg">{p.friendlyName || t('security.passkey')}</p>
                    <p className="text-xs text-subtle">
                      {p.lastUsedAt
                        ? t('security.passkeyUsed', {
                            added: format.date(p.createdAt),
                            used: format.date(p.lastUsedAt),
                          })
                        : t('security.passkeyNeverUsed', { added: format.date(p.createdAt) })}
                    </p>
                  </div>
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => setPasskeyToRemove(p)}
                      aria-label={t('security.removePasskeyLabel', { name: p.friendlyName || p.id })}
                      className="shrink-0 rounded-md border border-line px-3 py-1.5 text-sm font-medium text-muted hover:bg-active"
                    >
                      {t('common:actions.remove')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {resetMfaMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            {t('security.resetMfaSuccess')}
          </div>
        )}
        {resetMfaMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {t('security.resetMfaFailed')}
          </div>
        )}
        {resetSmsMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            {t('security.removePhoneSuccess')}
          </div>
        )}
        {resetSmsMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {t('security.removePhoneFailed')}
          </div>
        )}
        {resetEmailMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            {t('security.turnOffEmailSuccess')}
          </div>
        )}
        {resetEmailMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {t('security.turnOffEmailFailed')}
          </div>
        )}
        {removePasskeyMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            {t('security.removePasskeySuccess')}
          </div>
        )}
        {removePasskeyMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {t('security.removePasskeyFailed')}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={showResetMfa}
        title={t('security.resetMfa')}
        message={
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
                  checked={keepPasskeys}
                  onChange={(e) => setKeepPasskeys(e.target.checked)}
                  className="mt-0.5"
                />
                <span>{t('security.keepPasskeys', { count: passkeyCount })}</span>
              </label>
            )}
          </span>
        }
        onConfirm={() => resetMfaMutation.mutate()}
        onCancel={() => setShowResetMfa(false)}
      />

      <ConfirmDialog
        isOpen={showResetSms}
        title={t('security.removePhone')}
        message={t('security.confirmRemovePhone', { username })}
        onConfirm={() => resetSmsMutation.mutate()}
        onCancel={() => setShowResetSms(false)}
      />

      <ConfirmDialog
        isOpen={showResetEmail}
        title={t('security.turnOffEmail')}
        message={t('security.confirmTurnOffEmail', { username })}
        onConfirm={() => resetEmailMutation.mutate()}
        onCancel={() => setShowResetEmail(false)}
      />

      <ConfirmDialog
        isOpen={!!passkeyToRemove}
        title={t('security.removePasskey')}
        message={t('security.confirmRemovePasskey', {
          name: passkeyToRemove?.friendlyName || t('security.passkey'),
          username,
        })}
        onConfirm={() => {
          if (passkeyToRemove) removePasskeyMutation.mutate(passkeyToRemove.id);
        }}
        onCancel={() => setPasskeyToRemove(null)}
      />
    </>
  );
}
