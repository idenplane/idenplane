import { useFormSeed } from '../../hooks/useFormSeed';
import { useRealmSettings } from './useRealmSettings';
import type { Realm } from '../../types';
import { BUNDLED_LOCALES } from '../../utils/locales';
import { useT } from '../../i18n';
import { Ltr } from '../ui';

type LocaleSettingsFormProps = {
  realm: Realm;
};

function seedFromRealm(realm: Realm) {
  return {
    defaultLocale: realm.defaultLocale ?? 'en',
    supportedLocales: realm.supportedLocales ?? [],
  };
}

export default function LocaleSettingsForm({ realm }: LocaleSettingsFormProps) {
  const { t, rich } = useT('realms');

  const [form, setForm] = useFormSeed(realm, seedFromRealm);

  const { formProps, field, footer } = useRealmSettings(
    realm.name,
    'locale',
    form,
  );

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
        ...BUNDLED_LOCALES.map((l) => l.code).filter((c) =>
          selected.includes(c),
        ),
        ...selected.filter((c) => !BUNDLED_LOCALES.some((l) => l.code === c)),
      ],
    });
  }

  // Locales the realm stores that are not bundled (e.g. from an import):
  // the server ignores them; shown so the admin knows.
  const unknownLocales = form.supportedLocales.filter(
    (c) => !BUNDLED_LOCALES.some((l) => l.code === c),
  );

  return (
    <form
      {...formProps}
      className="space-y-8 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <div>
        <h2 className="text-lg font-semibold text-fg">{t('locale.title')}</h2>
        <p className="mt-1 text-sm text-subtle">{t('locale.description')}</p>
      </div>

      <div className="space-y-6">
        <div>
          <label
            htmlFor="default-locale"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('locale.default')}
          </label>
          <select
            id="default-locale"
            {...field('defaultLocale')}
            value={form.defaultLocale}
            onChange={(e) =>
              setForm({ ...form, defaultLocale: e.target.value })
            }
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
          <p className="mt-1 text-xs text-subtle">{t('locale.defaultHint')}</p>
        </div>

        <fieldset>
          <legend className="mb-1.5 block text-sm font-medium text-muted">
            {t('locale.supported')}
          </legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {BUNDLED_LOCALES.map((l) => (
              <label
                key={l.code}
                className="flex items-center gap-2 text-sm text-fg"
              >
                <input
                  type="checkbox"
                  {...field('supportedLocales')}
                  checked={form.supportedLocales.includes(l.code)}
                  onChange={() => toggleLocale(l.code)}
                />
                {l.label}
              </label>
            ))}
          </div>
          {unknownLocales.length > 0 && (
            <p className="mt-1 text-xs text-subtle">
              {rich('locale.unknown', {
                codes: <Ltr>{unknownLocales.join(', ')}</Ltr>,
              })}
            </p>
          )}
          <p className="mt-1 text-xs text-subtle">
            {allLanguages ? t('locale.allLanguages') : t('locale.onlySelected')}
          </p>
          {defaultMissing && (
            <p className="mt-1 text-xs text-subtle">
              {t('locale.defaultAlwaysOffered')}
            </p>
          )}
        </fieldset>
      </div>

      {footer}
    </form>
  );
}
