import { randomBytes } from 'crypto';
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
 *   `<math>`, `<link>`, event handlers or comments;
 * - Outlook conditional comments are the one kind of comment kept (see
 *   {@link keepConditionalComments}): `<!--[if mso]>…<![endif]-->` and
 *   `<!--[if !mso]><!-->…<!--<![endif]-->`, for `mso` and `IE` conditions
 *   only. What they contain is sanitized with the same allow-list, plus the
 *   VML and Office elements Outlook buttons and DPI settings use;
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

/** Schemes a link may use. */
const LINK_HREF = /^(?:https?:|mailto:)/i;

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

/** Attributes any element may have. `aria-*` is a prefix. */
const GLOBAL_ATTRIBUTES = [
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
];

/** Attributes of particular elements, besides the global ones. */
const ELEMENT_ATTRIBUTES: Record<string, string[]> = {
  a: ['href', 'name', 'target', 'rel'],
  img: ['src', 'alt'],
  table: ['cellpadding', 'cellspacing'],
  td: ['colspan', 'rowspan'],
  th: ['colspan', 'rowspan', 'scope'],
  font: ['color', 'face', 'size'],
};

const ALLOWED_TAGS = [
  ...new Set([
    ...sanitizeHtml.defaults.allowedTags,
    ...DOCUMENT_TAGS,
    ...EMAIL_TAGS,
  ]),
];

const EMAIL_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: ALLOWED_TAGS,
  // `<style>` is on the list on purpose: its text is checked by
  // isSafeEmailCss in exclusiveFilter below, which drops the whole element
  // otherwise. Nothing else sanitize-html calls vulnerable is allowed.
  allowVulnerableTags: true,
  allowedAttributes: {
    '*': GLOBAL_ATTRIBUTES,
    ...ELEMENT_ATTRIBUTES,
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

// ─── Outlook conditional comments ───────────────────────────────────────────

/**
 * A condition Outlook (`mso`) or old Internet Explorer (`IE`) evaluates,
 * such as `mso`, `!mso`, `gte mso 9` or `mso | IE`, written with nothing but
 * letters, digits, spaces and `!()&|.`.
 */
const CONDITION = /^(?=.*\b(?:mso|ie)\b)[a-z0-9 !()&|.]{1,64}$/i;

/** `<!--[if !mso]><!-->`: opens content every client but Outlook shows. */
const REVEALED_OPEN = /<!--\[if ([^\]<>]{1,64})\]><!-->/g;
/** `<!--<![endif]-->`: closes it. */
const REVEALED_CLOSE = /<!--<!\[endif\]-->/g;
/** `<!--[if mso]>…<![endif]-->`: content only Outlook shows. */
const HIDDEN_BLOCK = /<!--\[if ([^\]<>]{1,64})\]>([\s\S]*?)<!\[endif\]-->/g;

/** The VML and Office elements Outlook templates use (buttons, DPI). */
const OFFICE_TAGS = [
  'xml',
  'o:officedocumentsettings',
  'o:pixelsperinch',
  'o:allowpng',
  'v:roundrect',
  'v:rect',
  'v:oval',
  'v:line',
  'v:shape',
  'v:fill',
  'v:stroke',
  'v:textbox',
  'v:image',
  'w:anchorlock',
];

/** Attributes of the VML elements, besides the global ones. */
const VML_ATTRIBUTES = [
  'href',
  'src',
  'arcsize',
  'strokecolor',
  'strokeweight',
  'stroked',
  'stroke',
  'fillcolor',
  'filled',
  'fill',
  'color',
  'color2',
  'type',
  'inset',
  'xmlns:v',
  'xmlns:o',
  'xmlns:w',
];

/**
 * The elements allowed inside an Outlook-only block: the email allow-list
 * without the document elements, plus VML and Office elements. `<style>` is
 * handled on its own.
 */
const CONDITIONAL_TAGS: ReadonlySet<string> = new Set([
  ...ALLOWED_TAGS.filter(
    (t) => !['html', 'head', 'body', 'title', 'meta', 'style'].includes(t),
  ),
  ...OFFICE_TAGS,
]);

/** Elements whose content is dropped with them inside an Outlook-only block. */
const DROPPED_WITH_CONTENT: ReadonlySet<string> = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'noembed',
  'noframes',
  'template',
  'textarea',
  'xmp',
  'svg',
  'math',
  'title',
]);

/** A start or end tag, with its attributes. */
const TAG =
  /<(\/?)([a-zA-Z][a-zA-Z0-9:]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
/** A comment (dropped) or a tag (filtered): the tokens of an Outlook-only block. */
const CONDITIONAL_TOKEN = new RegExp(
  `<!--[\\s\\S]*?(?:-->|$)|${TAG.source}`,
  'g',
);
const ATTRIBUTE =
  /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
/** An `<style>` element. */
const STYLE_ELEMENT = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;

/** `&`, `<`, `>` and `"` of text, keeping character references as they are. */
function escapeConditionalText(text: string): string {
  return text
    .replace(/&(?!#\d{1,7};|#x[0-9a-f]{1,6};|[a-z][a-z0-9]{1,31};)/gi, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The character references a CSS value may use, undone. */
function decodeCssReferences(value: string): string | null {
  const decoded = value
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_m, hex: string) =>
      safeCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d{1,7});?/g, (_m, dec: string) =>
      safeCodePoint(parseInt(dec, 10)),
    )
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
  // Any other named reference could hide a character: refuse it.
  return /&[a-z]/i.test(decoded) ? null : decoded;
}

function safeCodePoint(code: number): string {
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
}

/** Whether an attribute (lower-case name) may stay on an element. */
function allowedAttribute(tag: string, name: string): boolean {
  if (name.startsWith('aria-')) return true;
  if (GLOBAL_ATTRIBUTES.includes(name)) return true;
  if (ELEMENT_ATTRIBUTES[tag]?.includes(name)) return true;
  return tag.startsWith('v:') && VML_ATTRIBUTES.includes(name);
}

/** Whether an attribute's value is safe to keep (raw, as written). */
function safeAttributeValue(name: string, value: string): boolean {
  const trimmed = value.trim();
  if (name === 'href') return LINK_HREF.test(trimmed);
  if (name === 'src') return IMAGE_SRC.test(trimmed);
  if (name.startsWith('xmlns:')) {
    return /^urn:schemas-microsoft-com:[a-z0-9:]+$/i.test(trimmed);
  }
  if (name === 'style') {
    const css = decodeCssReferences(value);
    return css !== null && isSafeEmailCss(css);
  }
  return true;
}

/** One start or end tag of an Outlook-only block, filtered; '' when dropped. */
function conditionalTag(
  closing: string,
  rawName: string,
  rawAttributes: string,
  selfClosing: string,
): string {
  const tag = rawName.toLowerCase();
  if (!CONDITIONAL_TAGS.has(tag)) return '';
  if (closing) return `</${tag}>`;
  let attributes = '';
  for (const match of rawAttributes.matchAll(ATTRIBUTE)) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4];
    if (!allowedAttribute(tag, name)) continue;
    if (value === undefined) {
      attributes += ` ${name}`;
      continue;
    }
    if (!safeAttributeValue(name, value)) continue;
    attributes += ` ${name}="${value
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')}"`;
  }
  return `<${tag}${attributes}${selfClosing ? ' /' : ''}>`;
}

/**
 * The content of an Outlook-only block, sanitized tag by tag. It is often
 * not a well-formed fragment (a "ghost table" opens a `<table>` in one block
 * and closes it in another), so it is not parsed into a tree: every start and
 * end tag on the allow-list is kept with its allowed attributes, every other
 * tag is dropped, and all other text is escaped, so nothing in it can end
 * the comment early. A `<style>` element is kept when its CSS is safe.
 */
function sanitizeConditionalContent(content: string): string {
  let out = '';
  let last = 0;
  for (const style of content.matchAll(STYLE_ELEMENT)) {
    out += sanitizeConditionalMarkup(content.slice(last, style.index));
    const css = style[1];
    // The CSS is written as it is, so it must not end the comment either.
    if (isSafeEmailCss(css) && !/--!?>/.test(css)) {
      out += `<style>${css}</style>`;
    }
    last = style.index + style[0].length;
  }
  return out + sanitizeConditionalMarkup(content.slice(last));
}

/**
 * Markup without `<style>` elements: comments dropped, tags filtered, text
 * escaped. A script, frame, object, form-like or foreign element is dropped
 * with everything up to its end tag.
 */
function sanitizeConditionalMarkup(markup: string): string {
  let out = '';
  let last = 0;
  let skipping: string | null = null;
  for (const match of markup.matchAll(CONDITIONAL_TOKEN)) {
    if (!skipping)
      out += escapeConditionalText(markup.slice(last, match.index));
    last = match.index + match[0].length;
    const rawName = match[2];
    if (rawName === undefined) continue; // a comment
    const name = rawName.toLowerCase();
    if (skipping) {
      if (match[1] && name === skipping) skipping = null;
      continue;
    }
    if (!match[1] && !match[4] && DROPPED_WITH_CONTENT.has(name)) {
      skipping = name;
      continue;
    }
    out += conditionalTag(match[1], rawName, match[3], match[4]);
  }
  return skipping ? out : out + escapeConditionalText(markup.slice(last));
}

/**
 * Takes the Outlook conditional comments out of a body before it is
 * sanitized and gives back the body with placeholders, and a function that
 * puts them back into the sanitized text. A placeholder is a random word,
 * restored only where it stands as text; anywhere else (an attribute, a
 * `<style>` or `<title>`) it is removed.
 */
function keepConditionalComments(html: string): {
  body: string;
  restore: (text: string, tag: string | undefined) => string;
  cleanUp: (sanitized: string) => string;
} {
  const nonce = randomBytes(8).toString('hex');
  const kept: string[] = [];
  const placeholder = (markup: string) => {
    kept.push(markup);
    return `mso${nonce}x${kept.length - 1}z`;
  };
  const body = html
    .replace(REVEALED_OPEN, (whole, condition: string) =>
      CONDITION.test(condition)
        ? placeholder(`<!--[if ${condition}]><!-->`)
        : whole,
    )
    .replace(REVEALED_CLOSE, () => placeholder('<!--<![endif]-->'))
    .replace(HIDDEN_BLOCK, (whole, condition: string, content: string) =>
      CONDITION.test(condition)
        ? placeholder(
            `<!--[if ${condition}]>${sanitizeConditionalContent(content)}<![endif]-->`,
          )
        : whole,
    );
  const pattern = new RegExp(`mso${nonce}x(\\d+)z`, 'g');
  return {
    body,
    restore: (text, tag) =>
      tag === 'title'
        ? text
        : text.replace(pattern, (_m, index: string) => kept[+index] ?? ''),
    cleanUp: (sanitized) => sanitized.replace(pattern, ''),
  };
}

/**
 * Sanitizes an email body with the email allow-list. A body that starts
 * with a doctype keeps `<!DOCTYPE html>` (the parser drops doctypes).
 */
export function sanitizeEmailHtml(html: string): string {
  const conditional = html.includes('<!--')
    ? keepConditionalComments(html)
    : null;
  const clean = conditional
    ? conditional.cleanUp(
        sanitizeHtml(conditional.body, {
          ...EMAIL_SANITIZE_OPTIONS,
          textFilter: conditional.restore,
        }),
      )
    : sanitizeHtml(html, EMAIL_SANITIZE_OPTIONS);
  return /^\s*<!doctype\s/i.test(html) ? `<!DOCTYPE html>${clean}` : clean;
}
