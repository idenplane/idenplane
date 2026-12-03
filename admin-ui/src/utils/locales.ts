/** The languages the bundled themes and emails are translated into. */
export const BUNDLED_LOCALES: ReadonlyArray<{ code: string; label: string }> = [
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

/**
 * The languages a realm's pages and emails may use: its supported locales,
 * or every bundled one when it names none.
 */
export function realmLocales(
  supportedLocales: readonly string[] | undefined,
): ReadonlyArray<{ code: string; label: string }> {
  if (!supportedLocales || supportedLocales.length === 0)
    return BUNDLED_LOCALES;
  return BUNDLED_LOCALES.filter((l) => supportedLocales.includes(l.code));
}
