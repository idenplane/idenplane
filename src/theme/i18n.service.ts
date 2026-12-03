import { Injectable, Logger, Optional } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';

/** Languages supported by the i18n system. */
export const SUPPORTED_LOCALES = [
  'en',
  'es',
  'fr',
  'de',
  'pt',
  'zh',
  'ja',
  'ko',
  'ar',
  'ru',
] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

/**
 * Normalises a raw locale tag (e.g., "fr-FR", "FR", "fr") to a bundled
 * two-letter code, or returns `null` if unsupported.
 */
export function normalizeLocaleTag(raw: string): string | null {
  const lower = raw.trim().toLowerCase();
  // Exact match (e.g., "fr")
  if ((SUPPORTED_LOCALES as readonly string[]).includes(lower)) {
    return lower;
  }
  // Region-subtag match (e.g., "fr-FR" → "fr")
  const base = lower.split(/[-_]/)[0];
  if (base && (SUPPORTED_LOCALES as readonly string[]).includes(base)) {
    return base;
  }
  return null;
}

/**
 * The locales a realm accepts: its `supportedLocales` that are bundled, or
 * every bundled locale when it lists none. The realm's default locale is
 * always accepted. In the bundled order, so the language switcher and the
 * discovery document (`ui_locales_supported`) are stable.
 */
export function realmAcceptedLocales(
  realm?: Pick<Realm, 'defaultLocale' | 'supportedLocales'> | null,
): string[] {
  const listed = (realm?.supportedLocales ?? [])
    .map((l) => normalizeLocaleTag(l))
    .filter((l): l is string => !!l);
  if (listed.length === 0) return [...SUPPORTED_LOCALES];
  const fallback = realm?.defaultLocale
    ? normalizeLocaleTag(realm.defaultLocale)
    : null;
  if (fallback) listed.push(fallback);
  return SUPPORTED_LOCALES.filter((l) => listed.includes(l));
}

/**
 * Why `locale` cannot be saved as a user's language in this realm, or null
 * when it can: it must be one of the realm's accepted locales
 * ({@link realmAcceptedLocales}). Shared by the admin API, SCIM attribute
 * mappings and the importers. A value saved before the realm narrowed its
 * languages stays readable: it is only checked when it is written.
 */
export function userLocaleProblem(
  locale: string,
  realm?: Pick<Realm, 'defaultLocale' | 'supportedLocales'> | null,
): string | null {
  const accepted = realmAcceptedLocales(realm);
  if (accepted.includes(locale)) return null;
  return `locale '${locale}' is not one of the realm's languages (${accepted.join(', ')})`;
}

/** RTL (right-to-left) locales. */
const RTL_LOCALES = new Set<string>(['ar']);

/**
 * The cookie that keeps the language a visitor picked (with `?lang`, or an
 * application with `ui_locales`), so the next page and every form post stay
 * in that language. Scoped to the realm's path, like Keycloak's
 * KEYCLOAK_LOCALE.
 */
export const LOCALE_COOKIE = 'IDENPLANE_LOCALE';

/** One year: the choice is a preference, not a session. */
const LOCALE_COOKIE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

/** The realm settings locale resolution reads. */
export type LocaleRealm = Pick<
  Realm,
  'name' | 'defaultLocale' | 'supportedLocales'
>;

/** Where a resolved locale came from. */
export type LocaleSource =
  | 'ui_locales'
  | 'query'
  | 'cookie'
  | 'user'
  | 'accept-language'
  | 'realm'
  | 'fallback';

export interface ResolvedLocale {
  locale: string;
  source: LocaleSource;
}

/** The signed-in user a page is rendered for, as far as locale goes. */
export interface LocaleUser {
  id: string;
  locale?: string | null;
}

/** Request property a controller sets so pages know the signed-in user. */
const LOCALE_USER = Symbol('idenplane.localeUser');

/**
 * Tells the page renderer who is signed in, so the user's saved language
 * applies and a language they pick on this page is saved for them.
 */
export function attachLocaleUser(req: Request, user: LocaleUser | null): void {
  if (user) (req as unknown as Record<symbol, LocaleUser>)[LOCALE_USER] = user;
}

/** The user `attachLocaleUser` recorded on this request, if any. */
export function getLocaleUser(req: Request | undefined): LocaleUser | null {
  if (!req) return null;
  return (
    (req as unknown as Record<symbol, LocaleUser | undefined>)[LOCALE_USER] ??
    null
  );
}

@Injectable()
export class I18nService {
  private readonly logger = new Logger(I18nService.name);

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  /**
   * Detects the locale from a request (no realm restrictions). Kept for
   * callers without a realm; see `resolveLocale`.
   */
  detectLocale(req: Request): string {
    return this.resolveLocale(req).locale;
  }

  /**
   * Resolves the language of a page, in this order:
   *
   * 1. `ui_locales` on the request (OIDC authorization request; the first
   *    accepted tag of the space-separated list);
   * 2. `kc_locale` or `lang` query parameter (the language switcher);
   * 3. the locale cookie (a language picked earlier in this browser);
   * 4. the signed-in user's saved locale;
   * 5. the `Accept-Language` header;
   * 6. the realm's `defaultLocale`;
   * 7. English.
   *
   * An explicit choice on this request (1, 2) comes before the cookie, or
   * the switcher could never change a language picked before. Only locales
   * the realm accepts (`acceptedLocales`) are used at steps 1 to 5.
   */
  resolveLocale(
    req: Request | undefined,
    realm?: LocaleRealm | null,
    userLocale?: string | null,
  ): ResolvedLocale {
    const accepted = this.acceptedLocales(realm);
    const pick = (raw: unknown): string | null => {
      if (typeof raw !== 'string') return null;
      const normalized = this.normalizeLocale(raw);
      return normalized && accepted.includes(normalized) ? normalized : null;
    };

    const query = (req?.query ?? {}) as Record<string, unknown>;
    const body = (req?.body ?? {}) as Record<string, unknown>;

    // 1. ui_locales (OIDC Core §3.1.2.1), GET query or POST body.
    const uiLocales = query['ui_locales'] ?? body['ui_locales'];
    if (typeof uiLocales === 'string') {
      for (const tag of uiLocales.split(/\s+/)) {
        const locale = pick(tag);
        if (locale) return { locale, source: 'ui_locales' };
      }
    }

    // 2. The language switcher (?lang), or Keycloak's ?kc_locale.
    for (const key of ['kc_locale', 'lang']) {
      const locale = pick(query[key]);
      if (locale) return { locale, source: 'query' };
    }

    // 3. A language picked earlier in this browser.
    const cookies = (req?.cookies ?? {}) as Record<string, unknown>;
    const fromCookie = pick(cookies[LOCALE_COOKIE]);
    if (fromCookie) return { locale: fromCookie, source: 'cookie' };

    // 4. The signed-in user's saved language.
    const fromUser = pick(userLocale ?? getLocaleUser(req)?.locale);
    if (fromUser) return { locale: fromUser, source: 'user' };

    // 5. The browser's languages.
    const acceptLanguage = req?.headers?.['accept-language'];
    if (typeof acceptLanguage === 'string' && acceptLanguage) {
      for (const tag of this.parseAcceptLanguage(acceptLanguage)) {
        const locale = pick(tag);
        if (locale) return { locale, source: 'accept-language' };
      }
    }

    // 6. The realm's default, then 7. English.
    return this.defaultLocale(realm);
  }

  /**
   * The language of something sent to a user outside a page (an email):
   * their saved locale when the realm accepts it, else the realm's default,
   * else English.
   */
  recipientLocale(
    realm: LocaleRealm | null | undefined,
    userLocale?: string | null,
  ): string {
    if (userLocale) {
      const normalized = this.normalizeLocale(userLocale);
      if (normalized && this.acceptedLocales(realm).includes(normalized)) {
        return normalized;
      }
    }
    return this.defaultLocale(realm).locale;
  }

  /**
   * The locales a realm accepts: its `supportedLocales` that are bundled,
   * or every bundled locale when it lists none. The realm's default locale
   * is always accepted.
   */
  acceptedLocales(realm?: LocaleRealm | null): string[] {
    return realmAcceptedLocales(realm);
  }

  /**
   * Sets the locale cookie when the language on this request was chosen
   * explicitly (`ui_locales`, `lang`, `kc_locale`) and differs from the
   * cookie, so later pages and form posts keep it.
   */
  rememberLocale(
    req: Request | undefined,
    res: Response,
    realm: LocaleRealm,
    resolved: ResolvedLocale,
  ): void {
    if (resolved.source !== 'ui_locales' && resolved.source !== 'query') {
      return;
    }
    const current = (req?.cookies as Record<string, unknown> | undefined)?.[
      LOCALE_COOKIE
    ];
    if (current === resolved.locale) return;
    if (typeof res.cookie !== 'function' || res.headersSent) return;
    res.cookie(LOCALE_COOKIE, resolved.locale, {
      // Read only by the server; no script needs it.
      httpOnly: true,
      // Lax so that it comes along when an application sends the browser
      // here (a top-level GET from another site).
      sameSite: 'lax',
      secure: !!req?.secure,
      maxAge: LOCALE_COOKIE_MAX_AGE_MS,
      path: `/realms/${realm.name}`,
    });
  }

  /**
   * Resolves the locale of a page request and remembers an explicit choice:
   * in the cookie, and for a signed-in user (see `attachLocaleUser`) as
   * their saved locale.
   */
  resolveAndRemember(
    req: Request | undefined,
    res: Response,
    realm: LocaleRealm,
  ): ResolvedLocale {
    const user = getLocaleUser(req);
    const resolved = this.resolveLocale(req, realm, user?.locale);
    this.rememberLocale(req, res, realm, resolved);
    if (
      user &&
      (resolved.source === 'ui_locales' || resolved.source === 'query') &&
      user.locale !== resolved.locale
    ) {
      user.locale = resolved.locale;
      void this.saveUserLocale(user.id, resolved.locale);
    }
    return resolved;
  }

  /**
   * The language picked in this browser or on this request (`ui_locales`,
   * `lang`, the locale cookie), or null when none was: what a new account
   * is saved with on self-registration.
   */
  chosenLocale(req: Request, realm: LocaleRealm): string | null {
    const { locale, source } = this.resolveLocale(req, realm);
    return source === 'ui_locales' || source === 'query' || source === 'cookie'
      ? locale
      : null;
  }

  /**
   * After a sign-in: a language picked in this browser (the locale cookie)
   * becomes the user's saved locale, as Keycloak does, so emails sent to
   * them later use it.
   */
  async rememberForUser(
    req: Request,
    realm: LocaleRealm,
    user: LocaleUser,
  ): Promise<void> {
    const cookies = (req.cookies ?? {}) as Record<string, unknown>;
    const raw = cookies[LOCALE_COOKIE];
    if (typeof raw !== 'string') return;
    const locale = this.normalizeLocale(raw);
    if (!locale || !this.acceptedLocales(realm).includes(locale)) return;
    if (user.locale === locale) return;
    await this.saveUserLocale(user.id, locale);
  }

  /** Saves a user's locale; never throws (a preference is not worth failing a page). */
  async saveUserLocale(userId: string, locale: string): Promise<void> {
    if (!this.prisma) return;
    try {
      await this.prisma.user.update({
        where: { id: userId },
        data: { locale },
      });
    } catch (err) {
      this.logger.warn(
        `Could not save the locale of user ${userId}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Returns `true` when the given locale uses right-to-left script.
   */
  isRtl(locale: string): boolean {
    return RTL_LOCALES.has(locale);
  }

  /**
   * Returns the list of all supported locale codes.
   */
  getSupportedLocales(): readonly string[] {
    return SUPPORTED_LOCALES;
  }

  /**
   * Normalises a raw locale tag (e.g., "fr-FR", "FR", "fr") to a supported
   * two-letter code, or returns `null` if unsupported.
   */
  normalizeLocale(raw: string): string | null {
    return normalizeLocaleTag(raw);
  }

  /**
   * Parses an `Accept-Language` header value into an ordered list of locale
   * tags, sorted by quality value (q-factor), highest first.
   *
   * E.g., "fr-FR,fr;q=0.9,en;q=0.8" → ["fr-FR", "fr", "en"]
   */
  parseAcceptLanguage(header: string): string[] {
    return header
      .split(',')
      .map((part) => {
        const [tag, q] = part.trim().split(';');
        const quality = q ? parseFloat(q.split('=')[1] ?? '1') : 1;
        return { tag: (tag ?? '').trim(), quality };
      })
      .filter(({ tag }) => tag.length > 0)
      .sort((a, b) => b.quality - a.quality)
      .map(({ tag }) => tag);
  }

  /**
   * The realm's default locale when it is bundled; otherwise the first
   * locale it accepts, or English.
   */
  private defaultLocale(realm?: LocaleRealm | null): ResolvedLocale {
    const fromRealm = realm?.defaultLocale
      ? this.normalizeLocale(realm.defaultLocale)
      : null;
    if (fromRealm) return { locale: fromRealm, source: 'realm' };
    const accepted = this.acceptedLocales(realm);
    if (realm && !accepted.includes('en') && accepted[0]) {
      return { locale: accepted[0], source: 'realm' };
    }
    return { locale: 'en', source: 'fallback' };
  }
}
