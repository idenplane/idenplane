import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { User } from '../../types';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import ConfirmDialog from '../ConfirmDialog';
import { Alert, Button, Input, Ltr, QueryState } from '../ui';
import { invalidateUserSessions } from './invalidateUserSessions';
import { updateUser, sendVerificationEmail } from '../../api/users';
import { getRealmByName } from '../../api/realms';
import { BUNDLED_LOCALES, realmLocales } from '../../utils/locales';
import { useFormSeed } from '../../hooks/useFormSeed';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT } from '../../i18n';

type UserProfileSectionProps = {
  realmName: string;
  userId: string;
  user: User;
};

function seedFromUser(user: User) {
  return {
    email: user.email ?? '',
    emailVerified: user.emailVerified,
    firstName: user.firstName ?? '',
    lastName: user.lastName ?? '',
    enabled: user.enabled,
    // '' clears it: the realm's default language applies.
    locale: user.locale ?? '',
  };
}

export default function UserProfileSection({
  realmName,
  userId,
  user,
}: UserProfileSectionProps) {
  const { t, rich } = useT('users');
  const canWrite = useCanWriteRealm(realmName);
  const queryClient = useQueryClient();
  const [form, setForm] = useFormSeed(user, seedFromUser);

  const notify = useNotify();
  const [confirm, setConfirm] = useState<'disable' | 'verify' | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const realmQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['realm', realmName],
    queryFn: () => getRealmByName(realmName),
  });
  const realm = realmQuery.data;
  // The realm's languages; a saved one the realm no longer offers stays
  // visible, so saving the form does not change it silently.
  const languages = realmLocales(realm?.supportedLocales);
  const savedOutside =
    !!form.locale && !languages.some((l) => l.code === form.locale);

  const verify = useActionMutation({
    feedback: 'local',
    mutationFn: () => sendVerificationEmail(realmName, userId),
    onSuccess: () =>
      notify('success', ['users', 'profile.verificationRequested']),
  });
  const updateMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      updateUser(realmName, userId, {
        ...form,
        email: form.email.trim() || null,
        emailVerified: !!form.email.trim() && form.emailVerified,
        firstName: form.firstName || null,
        lastName: form.lastName || null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user', realmName, userId] });
      queryClient.invalidateQueries({ queryKey: ['users', realmName] });
      queryClient.invalidateQueries({ queryKey: ['roleUsers', realmName] });
      if (user.enabled && !form.enabled)
        invalidateUserSessions(queryClient, realmName, userId);
      notify('success', ['users', 'profile.updated']);
    },
  });

  const failure =
    updateMutation.isError && !isAuthInterruption(updateMutation.error)
      ? normalizeApiError(updateMutation.error, {})
      : null;
  const errors = failure?.fieldErrors;
  useEffect(() => {
    if (!confirm && updateMutation.isError)
      formRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [confirm, updateMutation.isError, updateMutation.error]);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;
    if (user.enabled && !form.enabled) setConfirm('disable');
    else updateMutation.mutate();
  }

  return (
    <>
      <form
        ref={formRef}
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <h2 className="text-lg font-semibold text-fg">{t('profile.title')}</h2>

        <fieldset className="space-y-6" disabled={updateMutation.isPending}>
          <Input
            id="field-user-username"
            label={t('fields.username')}
            dir="ltr"
            value={user.username}
            disabled
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              id="field-user-email"
              label={t('fields.email')}
              type="email"
              dir="ltr"
              value={form.email}
              disabled={!canWrite}
              error={errors?.email?.join(' ')}
              onChange={(e) =>
                setForm({
                  ...form,
                  email: e.target.value,
                  emailVerified: false,
                })
              }
            />
            <div className="flex items-end gap-2 pb-1">
              <input
                type="checkbox"
                id="emailVerified"
                disabled={!canWrite}
                checked={form.emailVerified}
                onChange={(e) =>
                  setForm({ ...form, emailVerified: e.target.checked })
                }
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label
                htmlFor="emailVerified"
                className="text-sm font-medium text-muted"
              >
                {t('profile.emailVerified')}
              </label>
            </div>
          </div>

          {canWrite && user.email && !user.emailVerified && (
            <Button
              variant="secondary"
              loading={verify.isPending}
              disabled={form.email.trim() !== user.email || form.emailVerified}
              onClick={() => setConfirm('verify')}
            >
              {t('profile.sendVerification')}
            </Button>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              id="field-user-firstName"
              disabled={!canWrite}
              label={t('fields.firstName')}
              value={form.firstName}
              error={errors?.firstName?.join(' ')}
              onChange={(e) => setForm({ ...form, firstName: e.target.value })}
            />
            <Input
              id="field-user-lastName"
              disabled={!canWrite}
              label={t('fields.lastName')}
              value={form.lastName}
              error={errors?.lastName?.join(' ')}
              onChange={(e) => setForm({ ...form, lastName: e.target.value })}
            />
          </div>
          <QueryState
            query={realmQuery}
            loading={t('common:status.loading')}
            failed={t('profile.languagesFailed')}
            notFound={t('common:errors.realmMissing')}
          >
            <div>
              <label
                htmlFor="field-user-locale"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('profile.language')}
              </label>
              <select
                id="field-user-locale"
                disabled={!canWrite}
                aria-invalid={!!errors?.locale}
                aria-describedby={errors?.locale ? 'locale-error' : undefined}
                value={form.locale}
                onChange={(e) => setForm({ ...form, locale: e.target.value })}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="">
                  {realm?.defaultLocale
                    ? t('profile.realmDefaultWith', {
                        locale: realm.defaultLocale,
                      })
                    : t('profile.realmDefault')}
                </option>
                {languages.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label} ({l.code})
                  </option>
                ))}
                {savedOutside && (
                  <option value={form.locale}>
                    {t('profile.notOffered', {
                      label:
                        BUNDLED_LOCALES.find((l) => l.code === form.locale)
                          ?.label ?? form.locale,
                      locale: form.locale,
                    })}
                  </option>
                )}
              </select>
              {errors?.locale && (
                <p className="text-sm text-danger-fg" id="locale-error">
                  {errors.locale.join(' ')}
                </p>
              )}
              <p className="mt-1 text-xs text-subtle">
                {t('profile.languageHint')}
              </p>
            </div>
          </QueryState>
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="enabled"
              disabled={!canWrite}
              checked={form.enabled}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label htmlFor="enabled" className="text-sm font-medium text-muted">
              {t('common:status.enabled')}
            </label>
          </div>
        </fieldset>
        {!confirm && failure && <Alert>{failure.message}</Alert>}
        {!canWrite && <p className="text-xs text-subtle">{t('readOnly')}</p>}
        <div className="flex justify-end border-t border-line pt-4">
          <Button
            type="submit"
            disabled={!canWrite || verify.isPending}
            loading={updateMutation.isPending}
            loadingLabel={t('profile.saving')}
          >
            {t('common:actions.saveChanges')}
          </Button>
        </div>
      </form>
      <ConfirmDialog
        isOpen={canWrite && confirm === 'disable'}
        title={t('profile.disable')}
        message={t('profile.confirmDisable', { username: user.username })}
        onConfirm={() => updateMutation.mutateAsync()}
        onClose={() => setConfirm(null)}
      />
      <ConfirmDialog
        isOpen={canWrite && confirm === 'verify'}
        title={t('profile.sendVerification')}
        message={rich('profile.confirmVerification', {
          email: <Ltr>{user.email}</Ltr>,
        })}
        onConfirm={() => verify.mutateAsync()}
        onClose={() => setConfirm(null)}
      />
    </>
  );
}
