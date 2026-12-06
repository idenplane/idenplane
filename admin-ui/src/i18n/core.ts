/**
 * The admin console's translation runtime: a small typed store, no library.
 *
 * - English (`locales/en/*.json`) is the source and is bundled.
 * - Other languages are fetched on demand, one chunk per language.
 * - One namespace (one JSON file per language) per area of the app.
 * - Keys are typed from the English files: a key that does not exist is a
 *   `tsc` error.
 * - `{{name}}` interpolates a value; `count` picks a plural form through
 *   `Intl.PluralRules` (`key_one`, `key_other`, and for Arabic also
 *   `key_zero`, `key_two`, `key_few`, `key_many`).
 *
 * See admin-ui/README.md ("Languages") for the conventions.
 */
import { Fragment, createElement, type ReactNode } from 'react';
import {
  LANGUAGES,
  LANGUAGE_ASSETS,
  SOURCE_LANGUAGE,
  isLanguage,
  languageInfo,
  type Language,
} from './languages';
import type { Resources } from './resources';

export type Namespace = keyof Resources;
export type PluralCategory = Intl.LDMLPluralRule;
export const PLURAL_CATEGORIES: readonly PluralCategory[] = ['zero', 'one', 'two', 'few', 'many', 'other'];

type StripPlural<K extends string> = K extends `${infer Base}_${PluralCategory}` ? Base : K;

/** The keys of one namespace; plural keys by their base name (`items`, not `items_one`). */
export type TranslationKey<NS extends Namespace> = StripPlural<keyof Resources[NS] & string>;

/** A key from the `common` namespace, usable from any namespace as `common:<key>`. */
export type CommonKey = `common:${TranslationKey<'common'>}`;

export type Vars = Record<string, string | number>;

/** Values for `rich`: plain values for `{{name}}`, render functions for `<tag>…</tag>`. */
export type RichValues = Record<string, ReactNode | ((chunks: ReactNode) => ReactNode)>;

type Dictionary = Record<string, string>;

export const STORAGE_KEY = 'idenplane.console.language';

// ── Resources ────────────────────────────────────────────────────────────────

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1, -'.json'.length);

const englishFiles = import.meta.glob<Dictionary>('./locales/en/*.json', {
  eager: true,
  import: 'default',
});

/** Lazy loaders for every non-English file; vite.config.ts puts each language in one chunk. */
const lazyFiles = import.meta.glob<Dictionary>(['./locales/*/*.json', '!./locales/en/*.json'], {
  import: 'default',
});

const dictionaries: Partial<Record<Language, Record<string, Dictionary>>> = {
  en: Object.fromEntries(Object.entries(englishFiles).map(([path, dict]) => [fileName(path), dict])),
};

const pending = new Map<Language, Promise<void>>();

/** Whether a language's strings are in memory (English always is). */
export function isLanguageLoaded(lang: Language): boolean {
  return dictionaries[lang] !== undefined;
}

/** Fetches a language's strings (and assets such as its font) once. */
export function loadLanguage(lang: Language): Promise<void> {
  if (isLanguageLoaded(lang)) return Promise.resolve();
  let load = pending.get(lang);
  if (!load) {
    const prefix = `./locales/${lang}/`;
    const files = Object.entries(lazyFiles).filter(([path]) => path.startsWith(prefix));
    load = Promise.all([
      Promise.all(files.map(async ([path, loader]) => [fileName(path), await loader()] as const)),
      LANGUAGE_ASSETS[lang]?.(),
    ])
      .then(([entries]) => {
        dictionaries[lang] = Object.fromEntries(entries);
      })
      .finally(() => pending.delete(lang));
    pending.set(lang, load);
  }
  return load;
}

// ── Active language ──────────────────────────────────────────────────────────

let current: Language = SOURCE_LANGUAGE;
const listeners = new Set<() => void>();

export function getLanguage(): Language {
  return current;
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function readStoredLanguage(): Language | null {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isLanguage(stored) ? stored : null;
  } catch {
    return null; // storage disabled
  }
}

/** The saved choice, else Arabic when the browser's language is Arabic, else English. */
export function detectLanguage(): Language {
  const stored = readStoredLanguage();
  if (stored) return stored;
  const browser = (typeof navigator !== 'undefined' && (navigator.languages?.[0] ?? navigator.language)) || '';
  return browser.toLowerCase().startsWith('ar') ? 'ar' : SOURCE_LANGUAGE;
}

function applyToDocument(lang: Language) {
  const root = document.documentElement;
  root.lang = lang;
  root.dir = languageInfo(lang).dir;
}

function activate(lang: Language) {
  current = lang;
  applyToDocument(lang);
  listeners.forEach((listener) => listener());
}

/**
 * Switches the console's language without a reload: loads its strings,
 * saves the choice in localStorage, and sets `<html lang dir>`.
 */
export async function setLanguage(lang: Language): Promise<void> {
  await loadLanguage(lang);
  try {
    window.localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // storage disabled: the choice lasts for this page only
  }
  activate(lang);
}

/** Called once before the first render (main.tsx). Never rejects. */
export async function initI18n(): Promise<void> {
  const lang = detectLanguage();
  try {
    await loadLanguage(lang);
    activate(lang);
  } catch {
    activate(SOURCE_LANGUAGE);
  }
}

/** Test helper: back to English, nothing saved. */
export function resetI18nForTests(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
  activate(SOURCE_LANGUAGE);
}

// ── Lookup ───────────────────────────────────────────────────────────────────

const pluralRules = new Map<Language, Intl.PluralRules>();

function pluralCategory(lang: Language, count: number): PluralCategory {
  let rules = pluralRules.get(lang);
  if (!rules) {
    rules = new Intl.PluralRules(languageInfo(lang).intl);
    pluralRules.set(lang, rules);
  }
  return rules.select(count);
}

function lookup(lang: Language, ns: string, key: string, count: unknown): string | undefined {
  const dict = dictionaries[lang]?.[ns];
  if (!dict) return undefined;
  if (typeof count === 'number') {
    return dict[`${key}_${pluralCategory(lang, count)}`] ?? dict[`${key}_other`] ?? dict[key];
  }
  return dict[key];
}

/** The raw string for a key, falling back to English, then to the key itself. */
function resolve(lang: Language, ns: Namespace, fullKey: string, count: unknown): string {
  let namespace: string = ns;
  let key = fullKey;
  if (fullKey.startsWith('common:')) {
    namespace = 'common';
    key = fullKey.slice('common:'.length);
  }
  return (
    lookup(lang, namespace, key, count) ??
    lookup(SOURCE_LANGUAGE, namespace, key, count) ??
    `${namespace}:${key}`
  );
}

const PLACEHOLDER = /\{\{\s*(\w+)\s*\}\}/g;

function interpolate(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(PLACEHOLDER, (match, name: string) =>
    vars[name] === undefined ? match : String(vars[name]),
  );
}

/** Translates outside React (utilities, class components). Prefer `useT` in components. */
export function translate<NS extends Namespace>(
  ns: NS,
  key: TranslationKey<NS> | CommonKey,
  vars?: Vars,
  lang: Language = current,
): string {
  return interpolate(resolve(lang, ns, key, vars?.count), vars);
}

// Rich text: `<b>…</b>` / `<br/>` tags and `{{name}}` placeholders whose values
// may be React nodes. Tags do not nest.
const RICH_TOKEN = /<(\w+)>([\s\S]*?)<\/\1>|<(\w+)\s*\/>|\{\{\s*(\w+)\s*\}\}/g;

function renderRich(text: string, values: RichValues): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(RICH_TOKEN)) {
    const [whole, tag, inner, selfClosing, name] = match;
    if (match.index > last) out.push(text.slice(last, match.index));
    last = match.index + whole.length;
    const value = values[tag ?? selfClosing ?? name];
    let node: ReactNode;
    if (name !== undefined) {
      node = value === undefined ? whole : typeof value === 'function' ? value(name) : value;
    } else if (typeof value === 'function') {
      node = value(inner === undefined ? null : renderRich(inner, values));
    } else {
      node = inner ?? null; // unknown tag: keep its text, drop the markup
    }
    out.push(createElement(Fragment, { key: out.length }, node));
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function translateRich<NS extends Namespace>(
  ns: NS,
  key: TranslationKey<NS> | CommonKey,
  values: RichValues = {},
  lang: Language = current,
): ReactNode {
  const count = values.count;
  return createElement(Fragment, null, ...renderRich(resolve(lang, ns, key, count), values));
}

export { LANGUAGES };
