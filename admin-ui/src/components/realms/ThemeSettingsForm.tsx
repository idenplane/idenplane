import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Realm } from '../../types';
import { updateRealm, getThemes, type ThemeInfo } from '../../api/realms';
import { usePermissions } from '../../hooks/usePermissions';
import { useT } from '../../i18n';

type ThemeSettingsFormProps = {
  realm: Realm;
};

function seedFromRealm(realm: Realm) {
  return {
    themeName: realm.themeName ?? 'idenplane',
    loginTheme: realm.loginTheme ?? 'idenplane',
    accountTheme: realm.accountTheme ?? 'idenplane',
    emailTheme: realm.emailTheme ?? 'idenplane',
  };
}

export default function ThemeSettingsForm({ realm }: ThemeSettingsFormProps) {
  const { t } = useT('realms');
  const { canManageServer } = usePermissions();
  const queryClient = useQueryClient();

  const { data: themes } = useQuery({
    queryKey: ['themes'],
    queryFn: () => getThemes(),
  });

  const [form, setForm] = useState(() => seedFromRealm(realm));
  const loginWarnings =
    (Array.isArray(themes) ? themes.find((theme) => theme.name === form.loginTheme)?.warnings : undefined) ?? [];

  // Reseed the editable form when the realm prop changes (e.g. after a refetch).
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededRealm, setSeededRealm] = useState(realm);
  if (realm !== seededRealm) {
    setSeededRealm(realm);
    setForm(seedFromRealm(realm));
  }

  const updateMutation = useMutation({
    mutationFn: () =>
      updateRealm(realm.name, {
        themeName: form.themeName,
        loginTheme: form.loginTheme,
        accountTheme: form.accountTheme,
        emailTheme: form.emailTheme,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['realm', realm.name] });
      queryClient.invalidateQueries({ queryKey: ['realms'] });
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    updateMutation.mutate();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-8 rounded-lg border border-line bg-surface p-6 shadow-sm">
      <div>
        <h2 className="text-lg font-semibold text-fg">{t('theme.title')}</h2>
        <p className="mt-1 text-sm text-subtle">{t('theme.description')}</p>
      </div>

      {/* Per-Type Theme Selectors */}
      {themes && themes.length > 0 && (
        <div className="space-y-4">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-subtle">{t('theme.assignment')}</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-muted">{t('theme.login')}</label>
              <select
                value={form.loginTheme}
                onChange={(e) => setForm({ ...form, loginTheme: e.target.value, themeName: e.target.value })}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                {themes.map((theme: ThemeInfo) => (
                  <option key={theme.name} value={theme.name}>{theme.displayName}</option>
                ))}
              </select>
              <p className="mt-1 text-xs text-subtle">{t('theme.loginHint')}</p>
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-muted">{t('theme.account')}</label>
              <select
                value={form.accountTheme}
                onChange={(e) => setForm({ ...form, accountTheme: e.target.value })}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                {themes.map((theme: ThemeInfo) => (
                  <option key={theme.name} value={theme.name}>{theme.displayName}</option>
                ))}
              </select>
              <p className="mt-1 text-xs text-subtle">{t('theme.accountHint')}</p>
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-muted">{t('theme.email')}</label>
              <select
                value={form.emailTheme}
                onChange={(e) => setForm({ ...form, emailTheme: e.target.value })}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                {themes.map((theme: ThemeInfo) => (
                  <option key={theme.name} value={theme.name}>{theme.displayName}</option>
                ))}
              </select>
              <p className="mt-1 text-xs text-subtle">{t('theme.emailHint')}</p>
            </div>
          </div>
          {loginWarnings.length > 0 && (
            <div role="alert" className="rounded-md border border-warning-soft bg-warning-soft p-3 text-sm text-warning-fg">
              <p className="font-medium">{t('theme.loginWarnings')}</p>
              <ul className="mt-1 list-disc space-y-1 ps-5">
                {loginWarnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {updateMutation.isSuccess && (
        <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
          {t('theme.saved')}
        </div>
      )}
      {updateMutation.isError && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {t('theme.saveFailed')}
        </div>
      )}

      {!canManageServer && (
        <p className="text-xs text-subtle">{t('readOnly')}</p>
      )}
      <div className="flex justify-end border-t border-line pt-4">
        <button
          type="submit"
          disabled={!canManageServer || updateMutation.isPending}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {updateMutation.isPending ? t('saving') : t('common:actions.saveChanges')}
        </button>
      </div>
    </form>
  );
}
