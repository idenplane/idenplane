/**
 * The languages the admin console is translated into. English is the source:
 * its strings are bundled with the app. Every other language is fetched on
 * demand when an admin picks it (see `loadLanguage` in ./core.ts).
 *
 * To add a language: copy `locales/en/` to `locales/<code>/`, translate the
 * values, and add an entry here. See admin-ui/README.md ("Languages").
 */
export const LANGUAGES = [
  {
    code: 'en',
    /** The language's own name, shown in the language switch. */
    label: 'English',
    dir: 'ltr',
    /** BCP 47 tag for `Intl` (dates, numbers, plural rules). */
    intl: 'en',
  },
  {
    code: 'ar',
    label: 'العربية',
    dir: 'rtl',
    // Latin digits (`nu-latn`): IDs, counts and log lines stay comparable
    // with the English docs. See src/i18n/GLOSSARY.md.
    intl: 'ar-u-nu-latn',
  },
] as const;

export type Language = (typeof LANGUAGES)[number]['code'];
export type Direction = (typeof LANGUAGES)[number]['dir'];

export const SOURCE_LANGUAGE: Language = 'en';

export function isLanguage(value: unknown): value is Language {
  return LANGUAGES.some((l) => l.code === value);
}

export function languageInfo(code: Language) {
  return LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0];
}

/**
 * Assets a language needs besides its strings, loaded with them. Arabic
 * needs a font: Inter has no Arabic glyphs. The font is self-hosted via
 * fontsource like Inter, and English users never download it.
 */
export const LANGUAGE_ASSETS: Partial<Record<Language, () => Promise<unknown>>> = {
  ar: () => import('@fontsource-variable/noto-sans-arabic'),
};
