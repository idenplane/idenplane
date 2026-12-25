import { useFormSeed } from '../../hooks/useFormSeed';
import { useRealmSettings } from './useRealmSettings';
import { EmptyState, QueryState } from '../ui';
import { useQuery } from '@tanstack/react-query';
import type { Realm } from '../../types';
import { getThemes, type ThemeInfo } from '../../api/realms';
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

  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['themes'],
    queryFn: () => getThemes(),
  });

  const themes = Array.isArray(query.data) ? query.data : [];
  const [form, setForm] = useFormSeed(realm, seedFromRealm);
  const loginWarnings =
    themes.find((theme) => theme.name === form.loginTheme)?.warnings ?? [];

  const { formProps, field, footer } = useRealmSettings(
    realm.name,
    'theme',
    form,
  );

  return (
    <form
      {...formProps}
      className="space-y-8 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <div>
        <h2 className="text-lg font-semibold text-fg">{t('theme.title')}</h2>
        <p className="mt-1 text-sm text-subtle">{t('theme.description')}</p>
      </div>

      {/* Per-Type Theme Selectors */}
      <QueryState
        query={query}
        loading={t('theme.loading')}
        failed={t('theme.loadFailed')}
        empty={themes.length === 0 && <EmptyState title={t('theme.empty')} />}
      >
        <div className="space-y-6">
          <div className="space-y-4">
            <h3 className="text-sm font-semibold uppercase tracking-wider text-subtle">
              {t('theme.assignment')}
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="loginTheme"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('theme.login')}
                </label>
                <select
                  id="loginTheme"
                  {...field('loginTheme')}
                  value={form.loginTheme}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      loginTheme: e.target.value,
                      themeName: e.target.value,
                    })
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  {themes.map((theme: ThemeInfo) => (
                    <option key={theme.name} value={theme.name}>
                      {theme.displayName}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-subtle">
                  {t('theme.loginHint')}
                </p>
              </div>
              <div>
                <label
                  htmlFor="accountTheme"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('theme.account')}
                </label>
                <select
                  id="accountTheme"
                  {...field('accountTheme')}
                  value={form.accountTheme}
                  onChange={(e) =>
                    setForm({ ...form, accountTheme: e.target.value })
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  {themes.map((theme: ThemeInfo) => (
                    <option key={theme.name} value={theme.name}>
                      {theme.displayName}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-subtle">
                  {t('theme.accountHint')}
                </p>
              </div>
              <div>
                <label
                  htmlFor="emailTheme"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('theme.email')}
                </label>
                <select
                  id="emailTheme"
                  {...field('emailTheme')}
                  value={form.emailTheme}
                  onChange={(e) =>
                    setForm({ ...form, emailTheme: e.target.value })
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  {themes.map((theme: ThemeInfo) => (
                    <option key={theme.name} value={theme.name}>
                      {theme.displayName}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-subtle">
                  {t('theme.emailHint')}
                </p>
              </div>
            </div>
            {loginWarnings.length > 0 && (
              <div
                role="alert"
                className="rounded-md border border-warning-soft bg-warning-soft p-3 text-sm text-warning-fg"
              >
                <p className="font-medium">{t('theme.loginWarnings')}</p>
                <ul className="mt-1 list-disc space-y-1 ps-5">
                  {loginWarnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          {footer}
        </div>
      </QueryState>
    </form>
  );
}
