import { use, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import {
  getLanguage,
  loadNamespace,
  subscribe,
  translate,
  translateRich,
  type CommonKey,
  type Namespace,
  type RichValues,
  type TranslationKey,
  type Vars,
} from './core';
import type { Language } from './languages';

export {
  detectLanguage,
  getLanguage,
  hasTranslation,
  initI18n,
  isLanguageLoaded,
  isNamespaceLoaded,
  loadLanguage,
  loadNamespace,
  setLanguage,
  translate,
  translateRich,
} from './core';
export type { CommonKey, Namespace, RichValues, TranslationKey, Vars } from './core';
export { LANGUAGES, languageInfo, type Language, type Direction } from './languages';
export * from './format';

/** The active language; re-renders the component when it changes. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribe, getLanguage, getLanguage);
}

export interface Translator<NS extends Namespace> {
  /** `t('key')`, `t('key', { name })`, `t('items', { count })`, `t('common:save')`. */
  t: (key: TranslationKey<NS> | CommonKey, vars?: Vars) => string;
  /** Like `t`, for strings with markup: `rich('key', { b: (c) => <strong>{c}</strong>, name: <Ltr>x</Ltr> })`. */
  rich: (key: TranslationKey<NS> | CommonKey, values?: RichValues) => ReactNode;
  lang: Language;
}

/**
 * Translations for one namespace (one area of the console):
 *
 *     const { t } = useT('dashboard');
 *     t('title');                       // "Dashboard"
 *     t('events.showing', { count });   // plural forms
 *     t('common:actions.cancel');       // shared words
 *
 * The first component of an area to render fetches its namespace and
 * suspends meanwhile (the page's <Suspense> shows the loading state).
 */
export function useT<NS extends Namespace>(ns: NS): Translator<NS> {
  const lang = useLanguage();
  // Called on every render, as React expects of `use`; it returns at once once
  // the namespace is loaded. (`common` is bundled: `common:` keys need nothing.)
  use(loadNamespace(ns, lang));
  return useMemo(
    () => ({
      t: (key, vars) => translate(ns, key, vars, lang),
      rich: (key, values) => translateRich(ns, key, values, lang),
      lang,
    }),
    [ns, lang],
  );
}
