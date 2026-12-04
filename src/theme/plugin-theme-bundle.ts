import Handlebars from 'handlebars';
import { extname } from 'node:path';
import type { PluginThemeBundle } from '../plugins/plugin.interface.js';
import type { ThemeType } from './theme.types.js';
import {
  THEME_ASSET_EXTENSIONS,
  THEME_ASSET_MAX_BYTES,
} from './theme-asset-types.js';

/** A theme name a plugin may use: lowercase letters, digits and `-`. */
export const PLUGIN_THEME_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** The most files one plugin theme may have. */
export const MAX_PLUGIN_THEME_FILES = 200;
/** The largest file of a plugin theme: the uploaded-asset limit. */
export const MAX_PLUGIN_THEME_FILE_BYTES = THEME_ASSET_MAX_BYTES;
/** The most bytes one plugin theme may have in all. */
export const MAX_PLUGIN_THEME_TOTAL_BYTES = 20 * 1024 * 1024;

const THEME_TYPES: readonly ThemeType[] = ['login', 'account', 'email'];

const TEMPLATE_PATH =
  /^(login|account|email)\/templates\/(?:layouts\/)?[a-z0-9][a-z0-9-]{0,62}\.hbs$/;
const MESSAGES_PATH =
  /^(login|account|email)\/messages\/messages_[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?\.properties$/;
const SEGMENT = '[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}';
const RESOURCE_PATH = new RegExp(
  `^(login|account|email)/resources/(?:${SEGMENT}/){0,4}${SEGMENT}$`,
);
/** Resource types: the uploaded-asset images, and stylesheets. */
const RESOURCE_EXTENSIONS = new Set([
  ...Object.keys(THEME_ASSET_EXTENSIONS),
  '.css',
]);
/** A colour as a theme.json writes one; never anything that ends a rule. */
const COLOR =
  /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s]{1,60}\)|[a-zA-Z]{3,30})$/;
const COLOR_KEYS = new Set([
  'primaryColor',
  'backgroundColor',
  'cardColor',
  'textColor',
  'labelColor',
  'inputBorderColor',
  'inputBgColor',
  'mutedColor',
]);

/** A plugin theme that passed validation: what is written and registered. */
export interface CheckedPluginTheme {
  name: string;
  displayName: string;
  description: string;
  parent: string | null;
  colors: Record<string, string>;
  types: Partial<Record<ThemeType, { css: string[] }>>;
  /** Path (as in the bundle) → bytes. */
  files: Map<string, Buffer>;
}

/** A plugin theme was refused; `problems` lists every reason. */
export class PluginThemeError extends Error {
  constructor(
    readonly themeName: string,
    readonly problems: string[],
  ) {
    super(
      `Theme "${themeName}" was refused: ${problems.slice(0, 10).join('; ')}${problems.length > 10 ? ` (and ${problems.length - 10} more)` : ''}`,
    );
  }
}

/**
 * Checks what a theme plugin's `getTheme()` returned, the way an uploaded
 * theme asset is checked, and more: only the paths of a theme directory
 * (templates, message bundles, resources), images of the uploaded-asset
 * types and stylesheets as resources, the uploaded-asset size limit per
 * file and a limit for the whole theme, templates that parse as
 * Handlebars, and colours that are colours. It does not render anything:
 * the templates are rendered later by the same view engine (and its
 * runtime options) as the built-in themes. Throws PluginThemeError.
 */
export function checkPluginThemeBundle(
  themeName: unknown,
  bundle: unknown,
): CheckedPluginTheme {
  const name = typeof themeName === 'string' ? themeName : '';
  const problems: string[] = [];
  if (!PLUGIN_THEME_NAME.test(name)) {
    problems.push(
      'themeName must be lowercase letters, digits and "-" (at most 63)',
    );
  }
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    throw new PluginThemeError(name || '?', [
      ...problems,
      'getTheme() must return an object',
    ]);
  }
  const b = bundle as Partial<PluginThemeBundle> & Record<string, unknown>;

  const text = (key: string, max: number, fallback: string): string => {
    const value = b[key];
    if (value === undefined || value === null) return fallback;
    if (typeof value !== 'string' || value.length > max) {
      problems.push(`${key} must be a string of at most ${max} characters`);
      return fallback;
    }
    return value;
  };
  const displayName = text('displayName', 100, name);
  const description = text('description', 500, '');

  let parent: string | null = 'idenplane';
  if (b.parent === null) parent = null;
  else if (b.parent !== undefined) {
    if (typeof b.parent !== 'string' || !PLUGIN_THEME_NAME.test(b.parent)) {
      problems.push('parent must be a theme name or null');
    } else if (b.parent === name) {
      problems.push('a theme cannot be its own parent');
    } else {
      parent = b.parent;
    }
  }

  const colors: Record<string, string> = {};
  if (b.colors !== undefined && b.colors !== null) {
    if (typeof b.colors !== 'object' || Array.isArray(b.colors)) {
      problems.push('colors must be an object');
    } else {
      for (const [key, value] of Object.entries(b.colors)) {
        if (!COLOR_KEYS.has(key)) {
          problems.push(`colors.${key} is not a theme colour`);
        } else if (typeof value !== 'string' || !COLOR.test(value.trim())) {
          problems.push(`colors.${key} is not a colour`);
        } else {
          colors[key] = value.trim();
        }
      }
    }
  }

  const files = new Map<string, Buffer>();
  const rawFiles = b.files;
  if (!rawFiles || typeof rawFiles !== 'object' || Array.isArray(rawFiles)) {
    problems.push('files must be an object of path → content');
  } else {
    const entries = Object.entries(rawFiles as Record<string, unknown>);
    if (entries.length > MAX_PLUGIN_THEME_FILES) {
      problems.push(
        `a theme may have at most ${MAX_PLUGIN_THEME_FILES} files (got ${entries.length})`,
      );
    }
    let total = 0;
    for (const [path, content] of entries.slice(0, MAX_PLUGIN_THEME_FILES)) {
      const bytes =
        typeof content === 'string'
          ? Buffer.from(content, 'utf8')
          : content instanceof Uint8Array
            ? Buffer.from(content)
            : null;
      if (!bytes) {
        problems.push(`${path}: content must be a string or bytes`);
        continue;
      }
      if (bytes.length > MAX_PLUGIN_THEME_FILE_BYTES) {
        problems.push(
          `${path}: larger than ${MAX_PLUGIN_THEME_FILE_BYTES} bytes`,
        );
        continue;
      }
      total += bytes.length;
      if (path.split('/').some((s) => s === '..' || s === '.' || !s)) {
        problems.push(`${path}: not a path inside the theme`);
        continue;
      }
      if (TEMPLATE_PATH.test(path)) {
        if (typeof content !== 'string') {
          problems.push(`${path}: a template must be text`);
          continue;
        }
        try {
          Handlebars.parse(content);
        } catch (err) {
          problems.push(
            `${path}: does not parse as a Handlebars template (${err instanceof Error ? err.message.split('\n')[0] : String(err)})`,
          );
          continue;
        }
      } else if (MESSAGES_PATH.test(path)) {
        if (typeof content !== 'string') {
          problems.push(`${path}: a message bundle must be text`);
          continue;
        }
      } else if (RESOURCE_PATH.test(path)) {
        const ext = extname(path).toLowerCase();
        if (!RESOURCE_EXTENSIONS.has(ext)) {
          problems.push(
            `${path}: a resource must be a stylesheet (.css) or an image (${Object.keys(THEME_ASSET_EXTENSIONS).join(', ')})`,
          );
          continue;
        }
      } else {
        problems.push(
          `${path}: not a theme path (<type>/templates/<name>.hbs, <type>/messages/messages_<locale>.properties or <type>/resources/<file>, where <type> is login, account or email)`,
        );
        continue;
      }
      files.set(path, bytes);
    }
    if (total > MAX_PLUGIN_THEME_TOTAL_BYTES) {
      problems.push(
        `the theme is larger than ${MAX_PLUGIN_THEME_TOTAL_BYTES} bytes in all`,
      );
    }
  }

  const types: Partial<Record<ThemeType, { css: string[] }>> = {};
  if (b.css !== undefined && b.css !== null) {
    if (typeof b.css !== 'object' || Array.isArray(b.css)) {
      problems.push('css must be an object of type → stylesheets');
    } else {
      for (const [type, list] of Object.entries(b.css)) {
        if (!(THEME_TYPES as readonly string[]).includes(type)) {
          problems.push(`css.${type} is not a theme type`);
          continue;
        }
        if (!Array.isArray(list)) {
          problems.push(`css.${type} must be a list of stylesheets`);
          continue;
        }
        const css: string[] = [];
        for (const file of list as unknown[]) {
          const path = `${type}/resources/${String(file)}`;
          if (
            typeof file !== 'string' ||
            extname(file).toLowerCase() !== '.css' ||
            !files.has(path)
          ) {
            problems.push(
              `css.${type}: ${String(file)} is not a stylesheet of the theme`,
            );
            continue;
          }
          css.push(file);
        }
        types[type as ThemeType] = { css };
      }
    }
  }

  if (problems.length) throw new PluginThemeError(name || '?', problems);
  return { name, displayName, description, parent, colors, types, files };
}
