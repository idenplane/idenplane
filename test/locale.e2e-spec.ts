import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { EmailService } from '../src/email/email.service.js';
import { LOCALE_COOKIE } from '../src/theme/i18n.service.js';
import { forgetCachedRealm } from './helpers/realm-cache';

/**
 * The language a visitor picks (?lang, or an application's ui_locales)
 * survives form posts, is saved for the user, follows the realm's
 * supported/default locales, and is the language of the emails they get.
 */
describe('Locale persistence and localized emails (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let send: jest.SpyInstance;

  const REALM = 'e2e-locale';
  const REDIRECT_URI = 'http://localhost:3000/callback';
  const ARABIC_PASSWORD = 'كلمة المرور';

  const setRealm = async (data: Record<string, unknown>) => {
    await ctx.prisma.realm.update({ where: { id: seeded.realm.id }, data });
    await forgetCachedRealm(seeded.realm);
  };
  const setUserLocale = (locale: string | null) =>
    ctx.prisma.user.update({ where: { id: seeded.user.id }, data: { locale } });
  const userLocale = async () =>
    (
      await ctx.prisma.user.findUniqueOrThrow({
        where: { id: seeded.user.id },
        select: { locale: true },
      })
    ).locale;

  /** Posts the login form of `page`; follows a redirect back to a page. */
  const submitLogin = async (
    browser: Browser,
    page: { text: string },
    password: string,
  ) => {
    const res = await browser.post(`/realms/${REALM}/login`, {
      username: seeded.user.username,
      password,
      _csrf: csrfFrom(page.text),
    });
    const location = res.headers['location'] as string | undefined;
    if (res.status === 302 && location?.startsWith(`/realms/${REALM}/`)) {
      return { res, page: await browser.get(location) };
    }
    return { res, page: res };
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    seeded = await ctx.seedTestRealm(REALM);
    const email = app.get(EmailService);
    jest.spyOn(email, 'isConfigured').mockResolvedValue(true);
    send = jest.spyOn(email, 'sendEmail').mockResolvedValue(undefined);
  }, 30_000);

  afterEach(async () => {
    send.mockClear();
    await setRealm({ defaultLocale: 'en', supportedLocales: [] });
    await setUserLocale(null);
    await ctx.prisma.loginFailure.deleteMany({
      where: { userId: seeded.user.id },
    });
    // At most one reset email a minute per user.
    await ctx.prisma.verificationToken.deleteMany({
      where: { userId: seeded.user.id },
    });
    await ctx.prisma.user.update({
      where: { id: seeded.user.id },
      data: { lockedUntil: null, enabled: true },
    });
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('keeps ?lang=ar through a failed login form post (RTL error page)', async () => {
    const browser = new Browser(app);
    const page = await browser.get(`/realms/${REALM}/login?lang=ar`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('<html lang="ar" dir="rtl">');
    // Remembered in a realm-scoped, SameSite=Lax cookie.
    expect(browser.jar.get(LOCALE_COOKIE)).toBe('ar');
    const cookie = browser.raw.get(LOCALE_COOKIE)!;
    expect(cookie).toContain(`Path=/realms/${REALM}`);
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toMatch(/Max-Age=\d{7,}/);

    // The form carries no language; the cookie keeps it.
    const { page: error } = await submitLogin(browser, page, 'wrong-password');
    expect(error.text).toContain('<html lang="ar" dir="rtl">');
    expect(error.text).toContain(ARABIC_PASSWORD);
  });

  it('a language picked before signing in is saved for the user', async () => {
    const browser = new Browser(app);
    const page = await browser.get(`/realms/${REALM}/login?lang=ar`);
    await submitLogin(browser, page, 'TestPassword123!');
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(true);
    expect(await userLocale()).toBe('ar');
  });

  it('a signed-in user switching language in the account console saves it', async () => {
    const browser = new Browser(app);
    const page = await browser.get(`/realms/${REALM}/login`);
    await submitLogin(browser, page, 'TestPassword123!');
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(true);

    const account = await browser.get(`/realms/${REALM}/account?lang=de`);
    expect(account.status).toBe(200);
    expect(account.text).toContain('<html lang="de" dir="ltr">');
    for (const label of ['Español', 'Français', 'Português']) {
      expect(page.text).toContain(`>${label}</option>`);
      expect(account.text).toContain(`>${label}</option>`);
    }
    // The save is not awaited by the page.
    for (let i = 0; i < 20 && (await userLocale()) !== 'de'; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(await userLocale()).toBe('de');

    // A fresh browser of the same user gets their saved language.
    const other = new Browser(app);
    const login = await other.get(`/realms/${REALM}/login`);
    await submitLogin(other, login, 'TestPassword123!');
    const again = await other.get(`/realms/${REALM}/account`);
    expect(again.text).toContain('<html lang="de" dir="ltr">');
  });

  it('ui_locales on the authorization request gives the login page in French', async () => {
    const browser = new Browser(app);
    const query = new URLSearchParams({
      client_id: 'test-client',
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: 'openid',
      state: 'xyz',
      ui_locales: 'fr-CA en',
    });
    const auth = await browser.get(
      `/realms/${REALM}/protocol/openid-connect/auth?${query.toString()}`,
    );
    expect(auth.status).toBe(302);
    expect(browser.jar.get(LOCALE_COOKIE)).toBe('fr');

    const login = await browser.get(auth.headers['location'] as string);
    expect(login.status).toBe(200);
    expect(login.text).toContain('<html lang="fr" dir="ltr">');
    expect(login.text).toContain('Mot de passe');
  });

  it("follows the realm's supported and default locales", async () => {
    await setRealm({ defaultLocale: 'fr', supportedLocales: ['fr', 'en'] });
    const browser = new Browser(app);

    // Arabic is not offered: ignored, not remembered; the realm default.
    const page = await browser.get(`/realms/${REALM}/login?lang=ar`);
    expect(page.text).toContain('<html lang="fr" dir="ltr">');
    expect(browser.jar.has(LOCALE_COOKIE)).toBe(false);
    // The switcher offers only the realm's languages.
    // (Handlebars writes "=" in attributes as &#x3D;.)
    expect(page.text).toMatch(/lang(=|&#x3D;)en/);
    expect(page.text).not.toMatch(/lang(=|&#x3D;)ar/);
  });

  it('sends the password reset email in the Arabic of a user whose locale is ar', async () => {
    await setUserLocale('ar');
    // The browser is English: the email follows the user, not the page.
    const browser = new Browser(app);
    const page = await browser.get(`/realms/${REALM}/forgot-password`);
    const submitted = await browser.post(`/realms/${REALM}/forgot-password`, {
      email: seeded.user.email!,
      _csrf: csrfFrom(page.text),
    });
    expect(submitted.status).toBe(302);

    expect(send).toHaveBeenCalledTimes(1);
    const [, to, subject, html] = send.mock.calls[0] as string[];
    expect(to).toBe(seeded.user.email);
    expect(subject).toContain('إعادة تعيين كلمة المرور');
    expect(html).toContain('<div dir="rtl" lang="ar"');
    expect(html).toContain('إعادة تعيين كلمة المرور');
  });

  it("sends emails in the realm's default locale to users with none saved", async () => {
    await setRealm({ defaultLocale: 'es' });
    const browser = new Browser(app);
    const page = await browser.get(`/realms/${REALM}/forgot-password?lang=ar`);
    await browser.post(`/realms/${REALM}/forgot-password`, {
      email: seeded.user.email!,
      _csrf: csrfFrom(page.text),
    });
    expect(send).toHaveBeenCalledTimes(1);
    const [, , subject, html] = send.mock.calls[0] as string[];
    // Spanish: the realm's default, not the Arabic of the page.
    expect(subject).toContain('Restablece');
    expect(html).toContain('<div dir="ltr" lang="es"');
  });
});
