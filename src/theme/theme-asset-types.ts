/**
 * What a theme may carry as an image: the types and size an uploaded theme
 * asset may have (ThemeUploadService), which a theme plugin's images are
 * held to as well (plugin-theme-bundle.ts).
 */

/** The largest theme asset, uploaded or provided by a plugin. */
export const THEME_ASSET_MAX_BYTES = 5 * 1024 * 1024;

/** Image types a theme asset may be, by MIME type, with their extension. */
export const THEME_ASSET_MIME_TYPES: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'image/webp': '.webp',
};

/** The MIME type of a theme asset, by its (lowercase) extension. */
export const THEME_ASSET_EXTENSIONS: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};
