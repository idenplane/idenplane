import { Injectable } from '@nestjs/common';
import { isAbsolute, relative, sep } from 'path';
import { randomBytes } from 'crypto';
import type { Request, Response } from 'express';
import type { Realm } from '@prisma/client';
import { ThemeService } from './theme.service.js';
import { ThemeTemplateService } from './theme-template.service.js';
import { ThemeMessageService } from './theme-message.service.js';
import { I18nService } from './i18n.service.js';
import type { ThemeType } from './theme.types.js';
import { createThemeLayout } from './theme-view-engine.js';
import { escapeHtml } from '../common/utils/html-escape.util.js';
import type { AuthorizationFormPost } from '../oauth/authorization-response.js';
import { localizeThemeData } from './server-messages.js';

/**
 * Sanitizes a CSS string so it cannot break out of a <style> block.
 *
 * Strips any occurrence of </style (case-insensitive) to prevent an attacker
 * from closing the surrounding <style> element and injecting arbitrary HTML or
 * script content.  A <script opening tag is also removed as defence-in-depth.
 *
 * Valid CSS selectors and property values that happen to contain angle brackets
 * (extremely rare, and never required for `</style`) are unaffected in normal
 * use; the restriction is intentionally narrow.
 */
export function sanitizeCss(css: string): string {
  // Remove any </style...> sequence (the closing bracket is optional because a
  // browser may still parse a partial tag). Also remove opening <script tags
  // for defence-in-depth.
  //
  // Apply repeatedly until the string stops changing: a single pass is unsafe
  // because removing one match can splice the surrounding text into a fresh
  // match (e.g. `<scr<script ipt` -> `<script `). Looping to a fixed point
  // defeats that (CodeQL js/incomplete-multi-character-sanitization).
  let prev: string;
  let out = css;
  do {
    prev = out;
    out = out.replace(/<\/style/gi, '').replace(/<script/gi, '');
  } while (out !== prev);
  return out;
}

/**
 * Keep Express bookkeeping and prototype keys out of page data. The view
 * adapter receives fixed runtime options and accepts only layout markers
 * created by this service, rather than request-controlled layout filenames.
 */
const RESERVED_RENDER_LOCALS = [
  'layout',
  'settings',
  'cache',
  '_locals',
  '__proto__',
  'constructor',
  'prototype',
];

function withoutReservedLocals(
  data: Record<string, unknown>,
): Record<string, unknown> {
  const clean: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const [key, value] of Object.entries(data)) {
    if (!RESERVED_RENDER_LOCALS.includes(key)) clean[key] = value;
  }
  return clean;
}

/** Extra origins, per directive, one themed page may load from. */
export type ThemeCspSources = Partial<
  Record<
    'script-src' | 'frame-src' | 'style-src' | 'connect-src',
    readonly string[]
  >
>;

/**
 * Only https origins, optionally with a leading `*.` host wildcard and a
 * path — never a keyword such as 'unsafe-inline', and never anything that
 * could end the directive (`;`, `,`, whitespace or quotes).
 */
function isSafeCspOrigin(source: string): boolean {
  if (!source.startsWith('https://')) return false;
  for (const ch of source) {
    if (ch === ';' || ch === ',' || ch === "'" || ch === '"' || ch <= ' ') {
      return false;
    }
  }
  return true;
}

/**
 * The CSP of a themed page. This header replaces the one helmet sets in
 * main.ts, so it carries helmet's protective directives itself:
 *
 * - `frame-ancestors 'none'`: no themed page (login, registration,
 *   consent, account, device) is ever framed, so none may be: this stops
 *   clickjacking. helmet's own default is `'self'`; nothing in the server
 *   or the admin console frames these pages (the theme builder previews
 *   with an `srcdoc` iframe, not a served page), so the stricter value
 *   applies.
 * - `object-src 'none'`, `base-uri 'self'` and `script-src-attr 'none'`,
 *   exactly as helmet sets them.
 *
 * `form-action 'self'` is deliberately NOT set, although helmet sets it
 * globally. Chrome applies form-action to every redirect that follows a
 * form submission, so the login form's POST → 302 to the client's
 * `redirect_uri` (another origin) would be blocked and sign-in would break.
 *
 * Styles: a `<style>` element must carry the page nonce (templates write
 * `<style nonce="{{scriptNonce}}">`), so markup injected into a page cannot
 * add a stylesheet, the vector for CSS-selector exfiltration of form values.
 * `style` attributes stay allowed (`style-src-attr 'unsafe-inline'`): the
 * templates use them throughout, and an attribute cannot hold a selector.
 * A page that adds `style-src` origins (a CAPTCHA widget, which inserts its
 * own `<style>` elements) keeps `'unsafe-inline'` for elements instead of
 * the nonce, since browsers ignore `'unsafe-inline'` once a nonce is listed.
 *
 * Without `extra` it is exactly the base policy; `extra` appends origins to
 * the named directives (a `frame-src` is added only when a page asks for
 * one, as frames otherwise fall back to default-src 'self').
 */
export function buildThemeCsp(
  scriptNonce: string,
  extra?: ThemeCspSources,
): string {
  const add = (directive: keyof ThemeCspSources): string => {
    const sources = (extra?.[directive] ?? []).filter(isSafeCspOrigin);
    return sources.length ? ` ${sources.join(' ')}` : '';
  };
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${scriptNonce}'${add('script-src')}`,
    "script-src-attr 'none'",
    add('style-src')
      ? `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com${add('style-src')}`
      : `style-src 'self' 'nonce-${scriptNonce}' https://fonts.googleapis.com`,
    "style-src-attr 'unsafe-inline'",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    `connect-src 'self'${add('connect-src')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ];
  const frames = add('frame-src');
  if (frames) directives.push(`frame-src 'self'${frames}`);
  return directives.join('; ');
}

@Injectable()
export class ThemeRenderService {
  constructor(
    private readonly themeService: ThemeService,
    private readonly templateService: ThemeTemplateService,
    private readonly messageService: ThemeMessageService,
    private readonly i18n: I18nService,
  ) {}

  /**
   * Renders a themed page. Replaces @Render() decorator and direct res.render() calls.
   *
   * @param res - Express response object
   * @param realm - The current realm
   * @param themeType - Theme type: 'login', 'account', or 'email'
   * @param templateName - Template name without extension (e.g., "login", "account")
   * @param data - Page-specific template data (form fields, errors, etc.)
   * @param req - Optional Express request the page language is resolved
   *              from (see I18nService.resolveLocale); defaults to the
   *              response's request.
   * @param options - `cspSources` adds origins to this page's CSP only
   *              (e.g. a CAPTCHA provider on the registration page).
   *              `hideLanguageSwitcher` omits links back to this request.
   */
  render(
    res: Response,
    realm: Realm,
    themeType: ThemeType,
    templateName: string,
    data: Record<string, unknown>,
    req?: Request,
    options?: { cspSources?: ThemeCspSources; hideLanguageSwitcher?: boolean },
  ): void {
    const themeName = this.themeService.getRealmThemeName(realm, themeType);
    const templatePath = this.templateService.resolve(
      themeName,
      themeType,
      templateName,
    );
    const layoutPath = this.templateService.resolve(
      themeName,
      themeType,
      'layouts/main',
    );
    const colors = this.themeService.resolveColors(themeName, realm);
    const cssFiles = this.themeService.resolveCss(themeName, themeType);

    // Resolve the page language (ui_locales, ?lang, the locale cookie, the
    // signed-in user's locale, Accept-Language, the realm default, English)
    // and remember an explicit choice, so form posts keep it. Callers that
    // pass no request still get it from the response.
    const request = req ?? (res.req as Request | undefined);
    const { locale } = this.i18n.resolveAndRemember(request, res, realm);
    const messages = this.messageService.getMessages(
      themeName,
      themeType,
      locale,
    );
    const isRtl = this.i18n.isRtl(locale);
    // Server text (titles, errors, notices) in the page's language.
    const pageData = withoutReservedLocals(data);
    localizeThemeData(pageData, messages, locale);

    // Convert absolute paths to relative (relative to themes dir) for Express
    // view resolution. A theme plugin's theme lives elsewhere: its absolute
    // path, which the view engine accepts in its plugin-themes directory.
    const themesDir = this.themeService.getThemesDir();
    const toView = (path: string): string => {
      const rel = relative(themesDir, path);
      return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)
        ? path
        : rel;
    };
    const relativeTemplate = toView(templatePath);
    const relativeLayout = toView(layoutPath);

    // Build the language switcher data: list of supported locales for the dropdown
    // Only the locales the realm accepts; no switcher when there is one.
    const currentUrl = request ? this.buildCurrentUrl(request) : '';
    const accepted = options?.hideLanguageSwitcher
      ? []
      : this.i18n.acceptedLocales(realm);
    const switcherLocales = accepted.length > 1 ? accepted : [];
    const languageSwitcher = switcherLocales.map((code) => ({
      code,
      label: this.getLocaleLabel(code),
      active: code === locale,
      url: this.buildLangUrl(currentUrl, code),
    }));

    // Sanitize customCss before it reaches the template.  The layout renders it
    // with {{{customCss}}} (triple-brace / unescaped) so that valid CSS syntax
    // such as `>`, `&`, and `{` is preserved.  We therefore must strip any
    // HTML break-out sequences here, server-side.
    const sanitizedColors = {
      ...colors,
      customCss: sanitizeCss(colors.customCss ?? ''),
    };

    // Generate a cryptographically random nonce for this response.  The nonce
    // is embedded in a per-response Content-Security-Policy header so that only
    // the inline <script> blocks produced by our own templates are allowed —
    // removing the need for the blanket 'unsafe-inline' directive (Issue #370).
    // The header also ensures login/account pages always carry a CSP even when
    // the request bypasses the global helmet middleware (Issue #352).
    const scriptNonce = randomBytes(16).toString('base64');
    res.setHeader(
      'Content-Security-Policy',
      buildThemeCsp(scriptNonce, options?.cspSources),
    );

    res.render(relativeTemplate, {
      ...pageData,
      ...withoutReservedLocals(sanitizedColors),
      _messages: messages,
      themeCssFiles: cssFiles,
      realmName: data.realmName ?? realm.name,
      realmDisplayName:
        data.realmDisplayName ?? realm.displayName ?? realm.name,
      // i18n context
      locale,
      isRtl,
      dir: isRtl ? 'rtl' : 'ltr',
      languageSwitcher,
      currentLangLabel: this.getLocaleLabel(locale),
      // CSP nonce for inline <script> blocks in theme templates
      scriptNonce,
      // Last, so nothing above can replace the layout this service resolved.
      layout: createThemeLayout(relativeLayout),
    });
  }

  /** A form_post response carries credentials and only submits to its callback. */
  renderAuthorizationForm(
    res: Response,
    realm: Realm,
    { url, fields }: AuthorizationFormPost,
  ): void {
    const { locale } = this.i18n.resolveAndRemember(res.req, res, realm);
    const theme = this.themeService.getRealmThemeName(realm, 'login');
    const messages = this.messageService.getMessages(theme, 'login', locale);
    const dir = this.i18n.isRtl(locale) ? 'rtl' : 'ltr';
    const nonce = randomBytes(16).toString('base64');
    const inputs = Object.entries(fields).map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; script-src 'nonce-${nonce}'; form-action ${new URL(url).origin}; base-uri 'none'; frame-ancestors 'none'`,
    );
    res.status(200).type('html').send(`<!DOCTYPE html>
<html lang="${escapeHtml(locale)}" dir="${dir}">
<head><meta charset="utf-8"><title>${escapeHtml(messages.pageTitleFinishSignIn)}</title></head>
<body>
  <form id="authorization-response" method="POST" action="${escapeHtml(url)}">
    ${inputs.join('\n    ')}
    <noscript><button type="submit">${escapeHtml(messages.deviceContinue)}</button></noscript>
  </form>
  <script nonce="${nonce}">document.getElementById('authorization-response').submit();</script>
</body>
</html>`);
  }

  // ─── Private helpers ──────────────────────────────────────

  /**
   * Returns the full URL of the current request (path + existing query params).
   */
  private buildCurrentUrl(req: Request): string {
    return req.originalUrl ?? req.url ?? '';
  }

  /**
   * Builds a URL that sets the `lang` query parameter to the given locale,
   * preserving all other existing query params.
   */
  private buildLangUrl(currentUrl: string, locale: string): string {
    try {
      // Use a fake base so URL can parse a path-only string
      const base = 'http://x';
      const url = new URL(currentUrl, base);
      url.searchParams.set('lang', locale);
      return url.pathname + url.search;
    } catch {
      // Fallback: append ?lang=XX
      const separator = currentUrl.includes('?') ? '&' : '?';
      return `${currentUrl}${separator}lang=${locale}`;
    }
  }

  /**
   * Returns a human-readable label for a locale code.
   */
  private getLocaleLabel(locale: string): string {
    const labels: Record<string, string> = {
      en: 'English',
      es: 'Espanol',
      fr: 'Francais',
      de: 'Deutsch',
      pt: 'Portugues',
      zh: '\u4e2d\u6587',
      ja: '\u65e5\u672c\u8a9e',
      ko: '\ud55c\uad6d\uc5b4',
      ar: '\u0627\u0644\u0639\u0631\u0628\u064a\u0629',
      ru: '\u0420\u0443\u0441\u0441\u043a\u0438\u0439',
    };
    return labels[locale] ?? locale;
  }
}
