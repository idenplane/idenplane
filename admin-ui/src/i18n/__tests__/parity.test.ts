/**
 * Every translation has exactly the English keys, the same {{variables}} and
 * the same <tags>, per namespace; plural keys have the forms the language's
 * Intl.PluralRules needs. Also checks the namespace registry and the list of
 * untranslated areas.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LANGUAGES } from '../languages';
import { PLURAL_CATEGORIES } from '../core';

const i18nDir = path.resolve(__dirname, '..');
const srcDir = path.resolve(i18nDir, '..');
const adminUiDir = path.resolve(srcDir, '..');
const localesDir = path.join(i18nDir, 'locales');

type Dict = Record<string, string>;

const read = (lang: string, ns: string): Dict =>
  JSON.parse(fs.readFileSync(path.join(localesDir, lang, `${ns}.json`), 'utf8'));
const namespaces = (lang: string) =>
  fs
    .readdirSync(path.join(localesDir, lang))
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -'.json'.length))
    .sort();

const pluralSuffix = new RegExp(`_(${PLURAL_CATEGORIES.join('|')})$`);
const baseKey = (key: string) => key.replace(pluralSuffix, '');

/** base key → { forms, variables, tags } (forms empty for non-plural keys). */
function shape(dict: Dict) {
  const out = new Map<string, { forms: Set<string>; vars: Set<string>; tags: Set<string> }>();
  for (const [key, value] of Object.entries(dict)) {
    const base = baseKey(key);
    const entry = out.get(base) ?? { forms: new Set(), vars: new Set(), tags: new Set() };
    if (base !== key) entry.forms.add(key.slice(base.length + 1));
    for (const m of value.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) entry.vars.add(m[1]);
    for (const m of value.matchAll(/<\/?(\w+)\s*\/?>/g)) entry.tags.add(m[1]);
    out.set(base, entry);
  }
  return out;
}

const sorted = (s: Set<string>) => [...s].sort();
const english = namespaces('en');

describe('namespaces', () => {
  it('registers every English file in resources.ts (key types)', () => {
    const resources = fs.readFileSync(path.join(i18nDir, 'resources.ts'), 'utf8');
    const registered = [...resources.matchAll(/from '\.\/locales\/en\/([\w-]+)\.json'/g)].map((m) => m[1]).sort();
    expect(registered).toEqual(english);
  });

  it('gives every area under src/pages and src/components a namespace', () => {
    const kebab = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
    for (const parent of ['pages', 'components']) {
      for (const entry of fs.readdirSync(path.join(srcDir, parent), { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === '__tests__') continue;
        expect(english, `src/${parent}/${entry.name}`).toContain(kebab(entry.name));
      }
    }
  });

  it.each(LANGUAGES.filter((l) => l.code !== 'en').map((l) => l.code))('%s has a file for every namespace', (lang) => {
    expect(namespaces(lang)).toEqual(english);
  });
});

describe.each(LANGUAGES.filter((l) => l.code !== 'en').map((l) => [l.code, l.intl] as const))(
  'key parity: %s',
  (lang, intl) => {
    const needed = new Intl.PluralRules(intl).resolvedOptions().pluralCategories.slice().sort();

    it.each(english)('%s', (ns) => {
      const en = shape(read('en', ns));
      const tr = shape(read(lang, ns));

      expect([...tr.keys()].sort(), 'keys (missing or extra)').toEqual([...en.keys()].sort());

      for (const [key, source] of en) {
        const target = tr.get(key)!;
        if (source.forms.size > 0) {
          expect(sorted(source.forms), `${ns}:${key} English forms`).toEqual(expect.arrayContaining(['one', 'other']));
          expect(sorted(target.forms), `${ns}:${key} plural forms`).toEqual(needed);
          // A plural form may spell the number out ("عنصران"), so {{count}} is optional.
          source.vars.delete('count');
          target.vars.delete('count');
        } else {
          expect(target.forms.size, `${ns}:${key} is not plural in English`).toBe(0);
        }
        expect(sorted(target.vars), `${ns}:${key} variables`).toEqual(sorted(source.vars));
        expect(sorted(target.tags), `${ns}:${key} tags`).toEqual(sorted(source.tags));
      }
    });
  },
);

describe('values', () => {
  it.each(LANGUAGES.map((l) => l.code))('%s strings are non-empty and free of private IP addresses', (lang) => {
    for (const ns of namespaces(lang)) {
      for (const [key, value] of Object.entries(read(lang, ns))) {
        expect(value.trim(), `${lang}/${ns}:${key}`).not.toBe('');
        expect(value, `${lang}/${ns}:${key}`).not.toMatch(/\b(10\.\d+|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+/);
      }
    }
  });
});

describe('untranslated-areas.txt', () => {
  const lines = fs
    .readFileSync(path.join(i18nDir, 'untranslated-areas.txt'), 'utf8')
    .split('\n')
    .filter((line) => line && !line.startsWith('#'));

  it('is sorted, without duplicates or blank lines', () => {
    expect(lines).toEqual([...new Set(lines)].sort());
    expect(lines.every((l) => l === l.trim())).toBe(true);
  });

  it('lists only existing directories under src/pages or src/components', () => {
    for (const line of lines) {
      expect(line).toMatch(/^src\/(pages|components)\/[\w-]+$/);
      expect(fs.statSync(path.join(adminUiDir, line)).isDirectory(), line).toBe(true);
    }
  });
});
