import { readFile, realpath, stat } from 'node:fs/promises';
import {
  basename,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from 'node:path';
import { themeHandlebars } from './theme-handlebars.js';
import { templateReads } from './theme-lint.js';
import type { RuntimeOptions } from 'handlebars';

export interface ThemeLayout {
  readonly filename: string;
}

// Express shallow-copies render locals. Object identity survives that copy,
// while a request body/query cannot manufacture a registered layout object.
const trustedLayouts = new WeakSet<object>();

export function createThemeLayout(filename: string): ThemeLayout {
  const layout = Object.freeze({ filename });
  trustedLayouts.add(layout);
  return layout;
}

export type ThemeViewEngine = (
  filename: string,
  locals: object,
  callback: (error: Error | null, html?: string) => void,
) => void;

interface EngineConfig {
  cache?: boolean;
  maxCacheEntries?: number;
}

const runtimeOptions: RuntimeOptions = Object.freeze({
  allowProtoMethodsByDefault: false,
  allowProtoPropertiesByDefault: false,
  allowCallsToHelperMissing: false,
});
const reservedLocals = new Set([
  'layout',
  'settings',
  '_locals',
  'cache',
  '__proto__',
  'constructor',
  'prototype',
  'body',
]);

function isWithin(root: string, filename: string): boolean {
  const path = relative(root, filename);
  return !(path === '..' || path.startsWith('..' + sep) || isAbsolute(path));
}

function within(root: string, filename: string): void {
  if (!isWithin(root, filename)) {
    throw new Error(
      'Theme template must remain inside the configured themes directory',
    );
  }
}

/**
 * Express adapter with server-owned file resolution and fixed compiler
 * options. `themesDirectories`: the themes directory, and optionally more
 * (where the themes of enabled theme plugins are written); a template must
 * be inside one of them, before and after symbolic links are resolved.
 */
export function createThemeViewEngine(
  themesDirectories: string | readonly string[],
  config: EngineConfig = {},
): ThemeViewEngine {
  const roots = (
    typeof themesDirectories === 'string'
      ? [themesDirectories]
      : [...themesDirectories]
  ).map((dir) => resolve(dir));
  if (roots.length === 0) throw new Error('No themes directory configured');
  const useCache = config.cache ?? process.env['NODE_ENV'] === 'production';
  const maxEntries = config.maxCacheEntries ?? 128;
  if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 1024) {
    throw new Error('Invalid theme template cache limit');
  }
  const cache = new Map<
    string,
    { signature: string; template: HandlebarsTemplateDelegate }
  >();

  async function load(filename: string): Promise<HandlebarsTemplateDelegate> {
    const selected = resolve(roots[0], filename);
    const root = roots.find((r) => isWithin(r, selected));
    if (!root) {
      throw new Error(
        'Theme template must remain inside the configured themes directory',
      );
    }
    if (extname(selected).toLowerCase() !== '.hbs') {
      throw new Error('Only Handlebars theme templates can be rendered');
    }
    const [realRoot, realFile] = await Promise.all([
      realpath(root),
      realpath(selected),
    ]);
    within(realRoot, realFile);
    if (extname(realFile).toLowerCase() !== '.hbs') {
      throw new Error('Only Handlebars theme templates can be rendered');
    }
    const metadata = await stat(realFile);
    if (!metadata.isFile()) throw new Error('Theme template is not a file');
    const signature = `${metadata.mtimeMs}:${metadata.ctimeMs}:${metadata.size}:${metadata.ino}`;
    const cached = useCache ? cache.get(realFile) : undefined;
    if (cached?.signature === signature) {
      cache.delete(realFile);
      cache.set(realFile, cached);
      return cached.template;
    }
    const source = await readFile(realFile, 'utf8');
    const compiled = themeHandlebars.compile(source, { noEscape: false });
    // The 1.6.1 consent template has dormant, pre-ticked checkboxes. Keep
    // showing its plain scope list until it supports versioned choices.
    const template: HandlebarsTemplateDelegate =
      basename(realFile) === 'consent.hbs' &&
      !templateReads(source, ['policySnapshot'])
        ? (data, options) =>
            compiled({ ...data, gdprCategories: undefined }, options)
        : compiled;
    if (useCache) {
      cache.delete(realFile);
      cache.set(realFile, { signature, template });
      if (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
    }
    return template;
  }

  async function render(filename: string, locals: object): Promise<string> {
    const layout = Object.getOwnPropertyDescriptor(locals, 'layout')
      ?.value as unknown;
    if (
      layout !== undefined &&
      layout !== null &&
      layout !== false &&
      (typeof layout !== 'object' || !trustedLayouts.has(layout))
    ) {
      throw new Error('Layout selection must be created by the theme service');
    }
    const data: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const [name, value] of Object.entries(locals)) {
      if (!reservedLocals.has(name)) data[name] = value;
    }
    const template = await load(filename);
    const body = template(data, runtimeOptions);
    if (!layout) return body;
    const outer = await load((layout as ThemeLayout).filename);
    // Only HTML produced by the selected template becomes layout body.
    return outer({ ...data, body }, runtimeOptions);
  }

  return (filename, locals, callback) => {
    void render(filename, locals).then(
      (html) => callback(null, html),
      (error: unknown) =>
        callback(
          error instanceof Error ? error : new Error('Theme rendering failed'),
        ),
    );
  };
}
