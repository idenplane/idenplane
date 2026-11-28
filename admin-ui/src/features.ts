/**
 * Console features that are built but not finished. Each is off unless the
 * console is built with its flag, e.g. `VITE_THEME_BUILDER=true npm run build`.
 */

/**
 * The visual Theme Builder (pages/theme-builder). Off: it edits a placeholder
 * theme id instead of a realm's theme, and its image upload only previews in
 * the browser. Realms choose their theme on the realm's Theme tab, and themes
 * are managed through /admin/realms/{realm}/themes.
 */
export const THEME_BUILDER_ENABLED = import.meta.env.VITE_THEME_BUILDER === 'true';
