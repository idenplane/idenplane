import {
  I18nService,
  LOCALE_COOKIE,
  SUPPORTED_LOCALES,
  attachLocaleUser,
} from './i18n.service.js';

describe('I18nService', () => {
  let service: I18nService;

  beforeEach(() => {
    service = new I18nService();
  });

  // ─── detectLocale ────────────────────────────────────────

  describe('detectLocale', () => {
    it('should use lang query param when present and valid', () => {
      const req = { query: { lang: 'fr' }, headers: {} } as any;
      expect(service.detectLocale(req)).toBe('fr');
    });

    it('should normalize lang query param (e.g., "FR" → "fr")', () => {
      const req = { query: { lang: 'FR' }, headers: {} } as any;
      expect(service.detectLocale(req)).toBe('fr');
    });

    it('should normalise region-subtag lang param (e.g., "fr-FR" → "fr")', () => {
      const req = { query: { lang: 'fr-FR' }, headers: {} } as any;
      expect(service.detectLocale(req)).toBe('fr');
    });

    it('should ignore unsupported lang query param and fall back to Accept-Language', () => {
      const req = {
        query: { lang: 'xx' },
        headers: { 'accept-language': 'de' },
      } as any;
      expect(service.detectLocale(req)).toBe('de');
    });

    it('should use Accept-Language header when no lang param', () => {
      const req = {
        query: {},
        headers: { 'accept-language': 'ja,en;q=0.8' },
      } as any;
      expect(service.detectLocale(req)).toBe('ja');
    });

    it('should honour quality factor ordering in Accept-Language', () => {
      const req = {
        query: {},
        headers: { 'accept-language': 'en;q=0.5,de;q=0.9,fr;q=0.7' },
      } as any;
      expect(service.detectLocale(req)).toBe('de');
    });

    it('should fall back to "en" when no matching locale is found', () => {
      const req = {
        query: {},
        headers: { 'accept-language': 'tlh' }, // Klingon - unsupported
      } as any;
      expect(service.detectLocale(req)).toBe('en');
    });

    it('should fall back to "en" when there is no request context', () => {
      const req = { query: {}, headers: {} } as any;
      expect(service.detectLocale(req)).toBe('en');
    });

    it('should skip unsupported tags and pick the first supported one', () => {
      const req = {
        query: {},
        headers: { 'accept-language': 'xx,yy;q=0.9,ko;q=0.8' },
      } as any;
      expect(service.detectLocale(req)).toBe('ko');
    });
  });

  // ─── isRtl ───────────────────────────────────────────────

  describe('isRtl', () => {
    it('should return true for Arabic ("ar")', () => {
      expect(service.isRtl('ar')).toBe(true);
    });

    it('should return false for English ("en")', () => {
      expect(service.isRtl('en')).toBe(false);
    });

    it('should return false for Spanish ("es")', () => {
      expect(service.isRtl('es')).toBe(false);
    });

    it('should return false for an unknown locale', () => {
      expect(service.isRtl('xx')).toBe(false);
    });
  });

  // ─── getSupportedLocales ─────────────────────────────────

  describe('getSupportedLocales', () => {
    it('should return all 10 supported locales', () => {
      const locales = service.getSupportedLocales();
      expect(locales).toHaveLength(10);
      expect(locales).toContain('en');
      expect(locales).toContain('ar');
      expect(locales).toContain('zh');
    });

    it('should match SUPPORTED_LOCALES constant', () => {
      expect(service.getSupportedLocales()).toEqual(SUPPORTED_LOCALES);
    });
  });

  // ─── normalizeLocale ─────────────────────────────────────

  describe('normalizeLocale', () => {
    it('should return the locale for an exact match', () => {
      expect(service.normalizeLocale('fr')).toBe('fr');
    });

    it('should normalise uppercase to lowercase', () => {
      expect(service.normalizeLocale('DE')).toBe('de');
    });

    it('should extract base language from a region tag', () => {
      expect(service.normalizeLocale('zh-CN')).toBe('zh');
      expect(service.normalizeLocale('pt-BR')).toBe('pt');
    });

    it('should return null for an unsupported locale', () => {
      expect(service.normalizeLocale('xx')).toBeNull();
    });

    it('should return null for an empty string', () => {
      expect(service.normalizeLocale('')).toBeNull();
    });

    it('should handle underscore region separator (e.g., "ja_JP")', () => {
      expect(service.normalizeLocale('ja_JP')).toBe('ja');
    });
  });

  // ─── parseAcceptLanguage ─────────────────────────────────

  describe('parseAcceptLanguage', () => {
    it('should parse a simple single locale', () => {
      expect(service.parseAcceptLanguage('en')).toEqual(['en']);
    });

    it('should parse multiple locales ordered by q-factor', () => {
      const result = service.parseAcceptLanguage('fr-FR,fr;q=0.9,en;q=0.8');
      expect(result).toEqual(['fr-FR', 'fr', 'en']);
    });

    it('should treat missing q-factor as 1.0', () => {
      const result = service.parseAcceptLanguage('de,fr;q=0.7');
      expect(result[0]).toBe('de');
      expect(result[1]).toBe('fr');
    });

    it('should sort by quality descending', () => {
      const result = service.parseAcceptLanguage('en;q=0.1,ar;q=0.9,ko;q=0.5');
      expect(result).toEqual(['ar', 'ko', 'en']);
    });

    it('should handle a header with only spaces around commas', () => {
      const result = service.parseAcceptLanguage('en , fr;q=0.8');
      expect(result).toContain('en');
      expect(result).toContain('fr');
    });

    it('should return an empty array for an empty string', () => {
      expect(service.parseAcceptLanguage('')).toEqual([]);
    });
  });

  // ─── resolveLocale ───────────────────────────────────────

  describe('resolveLocale', () => {
    const realm = (over: Record<string, unknown> = {}) =>
      ({
        name: 'r',
        defaultLocale: 'en',
        supportedLocales: [],
        ...over,
      }) as any;
    const req = (over: Record<string, unknown> = {}) =>
      ({ query: {}, headers: {}, cookies: {}, ...over }) as any;

    it('follows the order ui_locales, lang, cookie, user, Accept-Language, realm default', () => {
      const full = req({
        query: { ui_locales: 'fr', lang: 'de' },
        cookies: { [LOCALE_COOKIE]: 'ja' },
        headers: { 'accept-language': 'ko' },
      });
      const r = realm({ defaultLocale: 'ru' });
      expect(service.resolveLocale(full, r, 'pt')).toEqual({
        locale: 'fr',
        source: 'ui_locales',
      });
      delete full.query.ui_locales;
      expect(service.resolveLocale(full, r, 'pt')).toEqual({
        locale: 'de',
        source: 'query',
      });
      delete full.query.lang;
      expect(service.resolveLocale(full, r, 'pt')).toEqual({
        locale: 'ja',
        source: 'cookie',
      });
      full.cookies = {};
      expect(service.resolveLocale(full, r, 'pt')).toEqual({
        locale: 'pt',
        source: 'user',
      });
      expect(service.resolveLocale(full, r)).toEqual({
        locale: 'ko',
        source: 'accept-language',
      });
      full.headers = {};
      expect(service.resolveLocale(full, r)).toEqual({
        locale: 'ru',
        source: 'realm',
      });
      expect(service.resolveLocale(full)).toEqual({
        locale: 'en',
        source: 'fallback',
      });
    });

    it('takes the first accepted tag of a space-separated ui_locales list', () => {
      expect(
        service.resolveLocale(req({ query: { ui_locales: 'xx fr-CA de' } }))
          .locale,
      ).toBe('fr');
    });

    it('reads ui_locales from a POST body (authorization request by POST)', () => {
      expect(
        service.resolveLocale(req({ body: { ui_locales: 'es' } })).locale,
      ).toBe('es');
    });

    it('accepts kc_locale like lang', () => {
      expect(
        service.resolveLocale(req({ query: { kc_locale: 'ar' } })).locale,
      ).toBe('ar');
    });

    it('uses the user saved through attachLocaleUser', () => {
      const r = req();
      attachLocaleUser(r, { id: 'u1', locale: 'zh' });
      expect(service.resolveLocale(r, realm())).toEqual({
        locale: 'zh',
        source: 'user',
      });
    });

    it('skips every source the realm does not support', () => {
      const r = realm({ defaultLocale: 'fr', supportedLocales: ['fr', 'ar'] });
      const all = req({
        query: { ui_locales: 'de', lang: 'ja' },
        cookies: { [LOCALE_COOKIE]: 'ko' },
        headers: { 'accept-language': 'es,ar;q=0.5' },
      });
      expect(service.resolveLocale(all, r, 'ru')).toEqual({
        locale: 'ar',
        source: 'accept-language',
      });
      all.headers = { 'accept-language': 'es' };
      expect(service.resolveLocale(all, r, 'ru')).toEqual({
        locale: 'fr',
        source: 'realm',
      });
    });

    it('ignores unknown and malformed values', () => {
      const r = req({
        query: { ui_locales: ['fr'], lang: '../x' },
        cookies: { [LOCALE_COOKIE]: '<script>' },
      });
      expect(service.resolveLocale(r).locale).toBe('en');
    });
  });

  describe('acceptedLocales', () => {
    it('is every bundled locale when the realm lists none', () => {
      expect(
        service.acceptedLocales({
          name: 'r',
          defaultLocale: 'en',
          supportedLocales: [],
        }),
      ).toEqual([...SUPPORTED_LOCALES]);
      expect(service.acceptedLocales(undefined)).toEqual([
        ...SUPPORTED_LOCALES,
      ]);
    });

    it('keeps listed bundled locales plus the default, in bundled order', () => {
      expect(
        service.acceptedLocales({
          name: 'r',
          defaultLocale: 'de',
          supportedLocales: ['ar', 'fr-FR', 'xx'],
        }),
      ).toEqual(['fr', 'de', 'ar']);
    });
  });

  describe('recipientLocale', () => {
    const realm = {
      name: 'r',
      defaultLocale: 'es',
      supportedLocales: ['es', 'ar'],
    };

    it("is the user's saved locale when the realm accepts it", () => {
      expect(service.recipientLocale(realm, 'ar')).toBe('ar');
    });

    it("falls back to the realm's default, then English", () => {
      expect(service.recipientLocale(realm, 'fr')).toBe('es');
      expect(service.recipientLocale(realm, null)).toBe('es');
      expect(
        service.recipientLocale({ ...realm, defaultLocale: 'xx' }, null),
      ).toBe('es');
      expect(service.recipientLocale(undefined, null)).toBe('en');
    });
  });

  describe('remembering a choice', () => {
    const realm = { name: 'r', defaultLocale: 'en', supportedLocales: [] };
    let prisma: { user: { update: jest.Mock } };
    let saving: I18nService;
    let res: { cookie: jest.Mock };

    beforeEach(() => {
      prisma = { user: { update: jest.fn().mockResolvedValue({}) } };
      saving = new I18nService(prisma as any);
      res = { cookie: jest.fn() };
    });

    it('sets the cookie and saves the signed-in user locale on ?lang', () => {
      const req = { query: { lang: 'ar' }, headers: {}, cookies: {} } as any;
      attachLocaleUser(req, { id: 'u1', locale: 'en' });
      expect(saving.resolveAndRemember(req, res as any, realm).locale).toBe(
        'ar',
      );
      expect(res.cookie).toHaveBeenCalledWith(
        LOCALE_COOKIE,
        'ar',
        expect.objectContaining({
          path: '/realms/r',
          sameSite: 'lax',
          secure: false,
          httpOnly: true,
        }),
      );
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { locale: 'ar' },
      });
    });

    it('changes nothing when the language was not chosen on this request', () => {
      const req = {
        query: {},
        headers: { 'accept-language': 'fr' },
        cookies: {},
      } as any;
      attachLocaleUser(req, { id: 'u1', locale: 'en' });
      saving.resolveAndRemember(req, res as any, realm);
      expect(res.cookie).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('saves the cookie language for a user who signs in', async () => {
      const req = { cookies: { [LOCALE_COOKIE]: 'ar' } } as any;
      await saving.rememberForUser(req, realm, { id: 'u1', locale: null });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { locale: 'ar' },
      });
      prisma.user.update.mockClear();
      await saving.rememberForUser(req, realm, { id: 'u1', locale: 'ar' });
      await saving.rememberForUser(
        { cookies: { [LOCALE_COOKIE]: 'xx' } } as any,
        realm,
        { id: 'u1', locale: null },
      );
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('never throws when saving fails', async () => {
      prisma.user.update.mockRejectedValue(new Error('db down'));
      await expect(saving.saveUserLocale('u1', 'ar')).resolves.toBeUndefined();
    });
  });
});
