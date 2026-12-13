import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { User } from '../../types';
import { updateUser } from '../../api/users';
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
  const { t } = useT('users');
  const canWrite = useCanWriteRealm(realmName);
  const queryClient = useQueryClient();
  const [form, setForm] = useFormSeed(user, seedFromUser);

  const { data: realm } = useQuery({
    queryKey: ['realm', realmName],
    queryFn: () => getRealmByName(realmName),
  });
  // The realm's languages; a saved one the realm no longer offers stays
  // visible, so saving the form does not change it silently.
  const languages = realmLocales(realm?.supportedLocales);
  const savedOutside =
    !!form.locale && !languages.some((l) => l.code === form.locale);

  const updateMutation = useMutation({
    mutationFn: () => updateUser(realmName, userId, {
      ...form,
      email: form.email.trim() || null,
      emailVerified: !!form.email.trim() && form.emailVerified,
      firstName: form.firstName || null,
      lastName: form.lastName || null,
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user', realmName, userId] });
      queryClient.invalidateQueries({ queryKey: ['users', realmName] });
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    updateMutation.mutate();
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <h2 className="text-lg font-semibold text-fg">{t('profile.title')}</h2>

      <div>
        <label
          htmlFor="field-user-username"
          className="mb-1.5 block text-sm font-medium text-muted"
        >
          {t('fields.username')}
        </label>
        <input
          id="field-user-username"
          type="text"
          dir="ltr"
          value={user.username}
          disabled
          className="w-full rounded-md border border-line bg-sunken px-3 py-2 text-sm text-subtle"
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label
            htmlFor="field-user-email"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('fields.email')}
          </label>
          <input
            id="field-user-email"
            type="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
        </div>
        <div className="flex items-end gap-2 pb-1">
          <input
            type="checkbox"
            id="emailVerified"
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

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label
            htmlFor="field-user-firstName"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('fields.firstName')}
          </label>
          <input
            id="field-user-firstName"
            type="text"
            value={form.firstName}
            onChange={(e) => setForm({ ...form, firstName: e.target.value })}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
        </div>
        <div>
          <label
            htmlFor="field-user-lastName"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('fields.lastName')}
          </label>
          <input
            id="field-user-lastName"
            type="text"
            value={form.lastName}
            onChange={(e) => setForm({ ...form, lastName: e.target.value })}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
        </div>
      </div>

      <div>
        <label
          htmlFor="field-user-locale"
          className="mb-1.5 block text-sm font-medium text-muted"
        >
          {t('profile.language')}
        </label>
        <select
          id="field-user-locale"
          value={form.locale}
          onChange={(e) => setForm({ ...form, locale: e.target.value })}
          className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
        >
          <option value="">
            {realm?.defaultLocale
              ? t('profile.realmDefaultWith', { locale: realm.defaultLocale })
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
                  BUNDLED_LOCALES.find((l) => l.code === form.locale)?.label ??
                  form.locale,
                locale: form.locale,
              })}
            </option>
          )}
        </select>
        <p className="mt-1 text-xs text-subtle">{t('profile.languageHint')}</p>
      </div>

      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          id="enabled"
          checked={form.enabled}
          onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
          className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
        />
        <label htmlFor="enabled" className="text-sm font-medium text-muted">
          {t('common:status.enabled')}
        </label>
      </div>

      {updateMutation.isSuccess && (
        <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
          {t('profile.updated')}
        </div>
      )}

      {updateMutation.isError && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {t('profile.updateFailed')}
        </div>
      )}

      {!canWrite && <p className="text-xs text-subtle">{t('readOnly')}</p>}
      <div className="flex justify-end border-t border-line pt-4">
        <button
          type="submit"
          disabled={!canWrite || updateMutation.isPending}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {updateMutation.isPending
            ? t('profile.saving')
            : t('common:actions.saveChanges')}
        </button>
      </div>
    </form>
  );
}
