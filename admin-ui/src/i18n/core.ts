/**
 * The admin console's translation runtime: a small typed store, no library.
 *
 * - One namespace (one JSON file per language) per area of the app.
 * - English (`locales/en/*.json`) is the source. The shell's namespaces are
 *   bundled; an area's namespace is fetched when its page first renders.
 * - Other languages are fetched only when chosen, namespace by namespace.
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

/**
 * Namespaces bundled with the app: the shell, on screen before any page has
 * loaded. Every other namespace is a small chunk of its own, fetched the first
 * time a component calls `useT` with it (it suspends meanwhile, like the lazy
 * page it belongs to), so a page's text is not in the initial bundle.
 * Keep in sync with the two globs below (a test checks it).
 */
export const SHELL_NAMESPACES = ['common', 'dashboard', 'layout', 'login', 'ui'] as const satisfies readonly Namespace[];

const fileOf = (path: string) => {
  const [lang, file] = path.split('/').slice(-2);
  return { lang, ns: file.slice(0, -'.json'.length) };
};

const bundled = import.meta.glob<Dictionary>('./locales/en/{common,dashboard,layout,login,ui}.json', {
  eager: true,
  import: 'default',
});

const lazyFiles = import.meta.glob<Dictionary>(
  ['./locales/*/*.json', '!./locales/en/{common,dashboard,layout,login,ui}.json'],
  { import: 'default' },
);

/** language → namespace → strings, for what is in memory. */
const dictionaries: Record<string, Record<string, Dictionary>> = { en: {} };
for (const [path, dict] of Object.entries(bundled)) dictionaries.en[fileOf(path).ns] = dict;

/** Whether a namespace is bundled rather than fetched. */
export function isBundledNamespace(ns: string): boolean {
  return Object.keys(bundled).some((path) => fileOf(path).ns === ns);
}

/** Every namespace there is (from the English files). */
export function allNamespaces(): string[] {
  return [...Object.keys(bundled), ...Object.keys(lazyFiles)]
    .map(fileOf)
    .filter((f) => f.lang === SOURCE_LANGUAGE)
    .map((f) => f.ns)
    .sort();
}

const fileLoads = new Map<string, Promise<void>>();

function loadFile(lang: string, ns: string): Promise<void> {
  if (dictionaries[lang]?.[ns]) return Promise.resolve();
  const key = `${lang}/${ns}`;
  let load = fileLoads.get(key);
  if (!load) {
    const loader = lazyFiles[`./locales/${key}.json`];
    load = (loader ? loader() : Promise.resolve({}))
      .then((dict) => {
        (dictionaries[lang] ??= {})[ns] = dict;
      })
      .finally(() => fileLoads.delete(key));
    fileLoads.set(key, load);
  }
  return load;
}

/** Whether a namespace's strings are in memory, in English and in `lang`. */
export function isNamespaceLoaded(ns: string, lang: Language = current): boolean {
  return !!dictionaries[SOURCE_LANGUAGE][ns] && !!dictionaries[lang]?.[ns];
}

/**
 * A promise that tells React's `use` its state, so `use` returns at once for
 * a namespace already loaded instead of suspending for a tick.
 */
type TrackedPromise = Promise<void> & { status?: 'pending' | 'fulfilled' | 'rejected'; value?: void; reason?: unknown };

const READY: TrackedPromise = Object.assign(Promise.resolve(), { status: 'fulfilled' as const, value: undefined });

const namespaceLoads = new Map<string, TrackedPromise>();

/**
 * Fetches a namespace in English (the fallback) and in `lang`. Returns the same
 * promise while it is pending, as React's `use` needs, and a settled one once
 * the strings are in memory.
 */
export function loadNamespace(ns: string, lang: Language = current): Promise<void> {
  const key = `${lang}|${ns}`;
  let load = namespaceLoads.get(key);
  if (load) return load;
  if (isNamespaceLoaded(ns, lang)) return READY;
  const tracked: TrackedPromise = Promise.all([loadFile(SOURCE_LANGUAGE, ns), loadFile(lang, ns)]).then(
    () => undefined,
  );
  tracked.status = 'pending';
  tracked.then(
    () => {
      tracked.status = 'fulfilled';
      tracked.value = undefined;
    },
    (error: unknown) => {
      tracked.status = 'rejected';
      tracked.reason = error;
      namespaceLoads.delete(key);
    },
  );
  load = tracked;
  namespaceLoads.set(key, load);
  return load;
}

const assetLoads = new Map<Language, Promise<unknown>>();

function loadAssets(lang: Language): Promise<unknown> {
  let load = assetLoads.get(lang);
  if (!load) {
    load = LANGUAGE_ASSETS[lang]?.() ?? Promise.resolve();
    assetLoads.set(lang, load);
    load.catch(() => assetLoads.delete(lang));
  }
  return load;
}

/**
 * Fetches what a language needs to show what is on screen: the shell, every
 * namespace already used, and its assets (font).
 */
export function loadLanguage(lang: Language): Promise<void> {
  const namespaces = new Set<string>([...SHELL_NAMESPACES, ...Object.keys(dictionaries[SOURCE_LANGUAGE])]);
  return Promise.all([...[...namespaces].map((ns) => loadNamespace(ns, lang)), loadAssets(lang)]).then(
    () => undefined,
  );
}

/** Whether a language's shell strings are in memory (English's always are). */
export function isLanguageLoaded(lang: Language): boolean {
  return SHELL_NAMESPACES.every((ns) => !!dictionaries[lang]?.[ns]);
}

/** Test helper: every namespace in memory for `lang`, so nothing suspends. */
export function loadAllNamespacesForTests(lang: Language = SOURCE_LANGUAGE): Promise<void> {
  return Promise.all(allNamespaces().map((ns) => loadNamespace(ns, lang))).then(() => undefined);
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

/**
 * Whether a namespace has a key (in English, the source). For a key built at
 * run time from a value the server sends, such as a webhook event type, so
 * the caller can show the server's own text for a value the console does not
 * know yet instead of the key.
 */
export function hasTranslation(ns: Namespace, key: string): boolean {
  return lookup(SOURCE_LANGUAGE, ns, key, undefined) !== undefined;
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
