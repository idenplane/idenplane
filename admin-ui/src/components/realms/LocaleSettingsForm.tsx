import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Realm } from '../../types';
import { updateRealm } from '../../api/realms';
import { usePermissions } from '../../hooks/usePermissions';

type LocaleSettingsFormProps = {
  realm: Realm;
};

/** The languages the bundled themes and emails are translated into. */
const BUNDLED_LOCALES: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Español' },
  { code: 'fr', label: 'Français' },
  { code: 'de', label: 'Deutsch' },
  { code: 'pt', label: 'Português' },
  { code: 'zh', label: '中文' },
  { code: 'ja', label: '日本語' },
  { code: 'ko', label: '한국어' },
  { code: 'ar', label: 'العربية' },
  { code: 'ru', label: 'Русский' },
];

function seedFromRealm(realm: Realm) {
  return {
    defaultLocale: realm.defaultLocale ?? 'en',
    supportedLocales: realm.supportedLocales ?? [],
  };
}

export default function LocaleSettingsForm({ realm }: LocaleSettingsFormProps) {
  const { canManageServer } = usePermissions();
  const queryClient = useQueryClient();

  const [form, setForm] = useState(() => seedFromRealm(realm));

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
        defaultLocale: form.defaultLocale,
        supportedLocales: form.supportedLocales,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['realm', realm.name] });
      queryClient.invalidateQueries({ queryKey: ['realms'] });
    },
  });

  // Empty = every bundled language. The default locale is always offered.
  const allLanguages = form.supportedLocales.length === 0;
  const defaultMissing =
    !allLanguages && !form.supportedLocales.includes(form.defaultLocale);

  function toggleLocale(code: string) {
    const selected = form.supportedLocales.includes(code)
      ? form.supportedLocales.filter((c) => c !== code)
      : [...form.supportedLocales, code];
    // Bundled order; anything else the realm stores is kept as it is.
    setForm({
      ...form,
      supportedLocales: [
        ...BUNDLED_LOCALES.map((l) => l.code).filter((c) => selected.includes(c)),
        ...selected.filter((c) => !BUNDLED_LOCALES.some((l) => l.code === c)),
      ],
    });
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    updateMutation.mutate();
  }

  // Locales the realm stores that are not bundled (e.g. from an import):
  // the server ignores them; shown so the admin knows.
  const unknownLocales = form.supportedLocales.filter(
    (c) => !BUNDLED_LOCALES.some((l) => l.code === c),
  );

  return (
    <form onSubmit={handleSubmit} className="space-y-8 rounded-lg border border-line bg-surface p-6 shadow-sm">
      <div>
        <h2 className="text-lg font-semibold text-fg">Locale &amp; Internationalization</h2>
        <p className="mt-1 text-sm text-subtle">
          The languages of the login, account and email pages of this realm.
        </p>
      </div>

      <div className="space-y-6">
        <div>
          <label htmlFor="default-locale" className="mb-1.5 block text-sm font-medium text-muted">
            Default Locale
          </label>
          <select
            id="default-locale"
            value={form.defaultLocale}
            onChange={(e) => setForm({ ...form, defaultLocale: e.target.value })}
            className="w-48 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          >
            {!BUNDLED_LOCALES.some((l) => l.code === form.defaultLocale) && (
              <option value={form.defaultLocale}>{form.defaultLocale}</option>
            )}
            {BUNDLED_LOCALES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label} ({l.code})
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-subtle">
            Used when no language was picked, the user has no saved language and the browser asks
            for none of the supported ones; also for emails to users without a saved language.
          </p>
        </div>

        <fieldset>
          <legend className="mb-1.5 block text-sm font-medium text-muted">Supported Locales</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {BUNDLED_LOCALES.map((l) => (
              <label key={l.code} className="flex items-center gap-2 text-sm text-fg">
                <input
                  type="checkbox"
                  checked={form.supportedLocales.includes(l.code)}
                  onChange={() => toggleLocale(l.code)}
                />
                {l.label}
              </label>
            ))}
          </div>
          {unknownLocales.length > 0 && (
            <p className="mt-1 text-xs text-subtle">
              Not available, ignored: {unknownLocales.join(', ')}
            </p>
          )}
          <p className="mt-1 text-xs text-subtle">
            {allLanguages
              ? 'None selected: every language is offered.'
              : 'Only these languages are offered in the language switcher and used for emails.'}
          </p>
          {defaultMissing && (
            <p className="mt-1 text-xs text-subtle">The default locale is always offered as well.</p>
          )}
        </fieldset>
      </div>

      {updateMutation.isSuccess && (
        <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
          Locale settings updated successfully.
        </div>
      )}
      {updateMutation.isError && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          Failed to update locale settings.
        </div>
      )}

      {!canManageServer && (
        <p className="text-xs text-subtle">Read-only: only a super-admin can change realm settings.</p>
      )}
      <div className="flex justify-end border-t border-line pt-4">
        <button
          type="submit"
          disabled={!canManageServer || updateMutation.isPending}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
        </button>
      </div>
    </form>
  );
}
