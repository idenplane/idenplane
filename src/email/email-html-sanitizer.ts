import sanitizeHtml from 'sanitize-html';

/**
 * The sanitizer every outgoing email body goes through, at the sink in
 * {@link EmailService}, so no caller can inject markup or script from a
 * user-controlled value (CodeQL js/xss). Callers still escape what they
 * interpolate (Handlebars `{{ }}`, `escapeHtml`); this is the backstop.
 *
 * The allow-list is what HTML email needs and nothing that runs code:
 * - a full document (`<html>`, `<head>` with `<title>`, `<meta>` and
 *   `<style>`, `<body>`), table layouts with their presentational attributes,
 *   images, `lang` and `dir`;
 * - no `<script>`, `<iframe>`, `<object>`, `<embed>`, forms, `<svg>`,
 *   `<math>`, `<link>`, event handlers or comments (Outlook conditional
 *   comments included);
 * - links: `http`, `https` and `mailto`; images: `https` and `cid` only;
 * - CSS, in `style` attributes and `<style>` elements, without
 *   `expression()`, `javascript:`, `behavior`, `-moz-binding`, `@import`,
 *   `image-set()` or a `url()` other than `https:` or `cid:`. A `style`
 *   attribute or `<style>` element with any of them is removed whole.
 *
 * Documented in docs/docs/guides/custom-themes.mdx (Email templates); keep
 * the two in sync.
 */

const DOCUMENT_TAGS = ['html', 'head', 'title', 'meta', 'style', 'body'];
const EMAIL_TAGS = ['img', 'center', 'font'];

/** Schemes an image may load from: remote https, or an attachment (cid). */
const IMAGE_SRC = /^(?:https:|cid:)/i;

/** CSS that can run script, load other stylesheets or bind behaviours. */
const FORBIDDEN_CSS = [
  'expression(',
  'javascript:',
  'vbscript:',
  'livescript:',
  'behavior',
  '-moz-binding',
  '@import',
  'image-set(',
  'image(',
  '<',
];

/**
 * Whether a piece of CSS (a `style` attribute's value or a `<style>`
 * element's text) is safe to send. CSS escapes and comments are undone and
 * whitespace dropped first, so `exp/**\/ression(` or `\6a avascript:` are
 * caught too; every `url()` must be `https:` or `cid:`.
 */
export function isSafeEmailCss(css: string): boolean {
  const normalized = css
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_m, hex: string) => {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/\\([^\n])/g, '$1')
    .replace(/\s+/g, '')
    .toLowerCase();

  if (FORBIDDEN_CSS.some((needle) => normalized.includes(needle))) {
    return false;
  }

  for (const match of normalized.matchAll(/url\(['"]?([^'")]*)/g)) {
    if (!IMAGE_SRC.test(match[1])) return false;
  }
  return true;
}

const EMAIL_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    ...new Set([
      ...sanitizeHtml.defaults.allowedTags,
      ...DOCUMENT_TAGS,
      ...EMAIL_TAGS,
    ]),
  ],
  // `<style>` is on the list on purpose: its text is checked by
  // isSafeEmailCss in exclusiveFilter below, which drops the whole element
  // otherwise. Nothing else sanitize-html calls vulnerable is allowed.
  allowVulnerableTags: true,
  allowedAttributes: {
    '*': [
      'style',
      'class',
      'id',
      'title',
      'lang',
      'dir',
      'role',
      'aria-*',
      'align',
      'valign',
      'width',
      'height',
      'bgcolor',
      'border',
    ],
    a: ['href', 'name', 'target', 'rel'],
    img: ['src', 'alt'],
    table: ['cellpadding', 'cellspacing'],
    td: ['colspan', 'rowspan'],
    th: ['colspan', 'rowspan', 'scope'],
    font: ['color', 'face', 'size'],
    meta: [
      'charset',
      'name',
      'content',
      {
        name: 'http-equiv',
        multiple: false,
        values: [
          'Content-Type',
          'content-type',
          'X-UA-Compatible',
          'x-ua-compatible',
        ],
      },
    ],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['https', 'cid'] },
  allowProtocolRelative: false,
  transformTags: {
    '*': (tagName, attribs) => {
      const kept = { ...attribs };
      // Unsafe CSS in a style attribute removes the attribute.
      if (kept.style !== undefined && !isSafeEmailCss(kept.style)) {
        delete kept.style;
      }
      // A relative image URL has no scheme, so it passes the scheme check;
      // keep an image's `src` only when it is https or cid.
      if (
        tagName === 'img' &&
        kept.src !== undefined &&
        !IMAGE_SRC.test(kept.src.trim())
      ) {
        delete kept.src;
      }
      return { tagName, attribs: kept };
    },
  },
  // Unsafe CSS in a <style> element removes the element with its text.
  exclusiveFilter: (frame) =>
    frame.tag === 'style' && !isSafeEmailCss(frame.text),
};

/**
 * Sanitizes an email body with the email allow-list. A body that starts
 * with a doctype keeps `<!DOCTYPE html>` (the parser drops doctypes).
 */
export function sanitizeEmailHtml(html: string): string {
  const clean = sanitizeHtml(html, EMAIL_SANITIZE_OPTIONS);
  return /^\s*<!doctype\s/i.test(html) ? `<!DOCTYPE html>${clean}` : clean;
}
