import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { CryptoService } from '../src/crypto/crypto.service.js';
import { VerificationService } from '../src/verification/verification.service.js';

/**
 * The text the server puts on the hosted pages (titles, confirmations,
 * errors) follows the page's language like the template text does, and the
 * new-password fields follow the realm's minimum length.
 */
describe('Hosted page text in the page language (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM = 'e2e-hosted-page-i18n';
  const ARABIC_REALM = `${REALM}-ar`;
  const LOGOUT = `/realms/${REALM}/protocol/openid-connect/logout`;
  const PASSWORD = 'TestPassword123!';
  const RESET_SENT_EN =
    'If an account with that email exists, we sent a password reset link.';
  const RESET_SENT_AR =
    'إذا كان هناك حساب بهذا البريد الإلكتروني، فقد أرسلنا إليه رابطًا لإعادة تعيين كلمة المرور.';

  const signIn = async (): Promise<Browser> => {
    const browser = new Browser(app);
    const page = await browser.get(`/realms/${REALM}/login`);
    expect(page.status).toBe(200);
    const res = await browser.post(`/realms/${REALM}/login`, {
      username: 'testuser',
      password: PASSWORD,
      _csrf: csrfFrom(page.text),
    });
    expect(res.status).toBe(302);
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(true);
    return browser;
  };

  const titleOf = (html: string) => /<title>([^<]*)<\/title>/.exec(html)?.[1];

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    useThemeViews(app);
    seeded = await ctx.seedTestRealm(REALM);
    // The forgot-password form appears only where email is set up.
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { smtpHost: 'smtp.example.test', smtpFrom: 'idp@example.test' },
    });
    const arabic = await ctx.seedTestRealm(ARABIC_REALM);
    await ctx.prisma.realm.update({
      where: { id: arabic.realm.id },
      data: {
        defaultLocale: 'ar',
        loginTheme: 'idenplane',
        webAuthnEnabled: true,
      },
    });
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it('localizes the passkey divider and RP logout error', async () => {
    const server = request(app.getHttpServer());
    const login = `/realms/${ARABIC_REALM}/login`;
    const location = `${login}?error=msgLogoutReturnFailed`;
    await server
      .get(`/realms/${ARABIC_REALM}/protocol/openid-connect/logout`)
      .set('Accept', 'text/html')
      .set('Sec-Fetch-Mode', 'navigate')
      .query({ post_logout_redirect_uri: 'https://app.example.com/signed-out' })
      .expect(302)
      .expect('Location', location);

    const arabic = await server.get(location).expect(200);
    expect(arabic.text).toContain('lang="ar" dir="rtl"');
    expect(arabic.text).toMatch(/<span[^>]*>أو<\/span>/);
    expect(arabic.text).toContain('id="passkey-login-btn"');
    expect(arabic.text).toContain('تعذّرت العودة إلى التطبيق بعد تسجيل الخروج.');
    expect(arabic.text).not.toContain('post_logout_redirect_uri');
  });

  it('escapes unrecognized query errors in the login alert', async () => {
    const page = await request(app.getHttpServer())
      .get(`/realms/${ARABIC_REALM}/login`)
      .query({ error: '<b>Example feedback</b>' })
      .expect(200);

    expect(page.text).toContain('&lt;b&gt;Example feedback&lt;/b&gt;');
    expect(page.text).not.toContain('<b>Example feedback</b>');
  });

  it('ends the browser session and renders the Arabic signed-out page', async () => {
    const browser = await signIn();
    const token = browser.jar.get('IDENPLANE_SESSION')!;
    const tokenHash = ctx.app.get(CryptoService).sha256(token);
    const signedOut = await request(app.getHttpServer())
      .get(LOGOUT)
      .query({ lang: 'ar', id_token_hint: 'hint-not-rendered' })
      .set('Cookie', `IDENPLANE_SESSION=${token}`)
      .set('Accept', 'text/html')
      .set('Sec-Fetch-Mode', 'navigate')
      .expect(200)
      .expect('Content-Type', 'text/html; charset=utf-8')
      .expect('X-Content-Type-Options', 'nosniff')
      .expect('Referrer-Policy', 'no-referrer')
      .expect('Cache-Control', 'no-store');

    expect(titleOf(signedOut.text)).toContain('تم تسجيل خروجك');
    expect(signedOut.text).toContain('lang="ar" dir="rtl"');
    expect(signedOut.text).toContain(
      '<h2 class="auth-subtitle">تم تسجيل خروجك</h2>',
    );
    expect(signedOut.text).not.toContain('hint-not-rendered');
    expect(signedOut.headers['set-cookie']).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^IDENPLANE_SESSION=;.*Expires=Thu, 01 Jan 1970/),
      ]),
    );
    expect(
      await ctx.prisma.loginSession.findUnique({ where: { tokenHash } }),
    ).toBeNull();

    const csp = signedOut.get('Content-Security-Policy');
    const nonce = /script-src 'self' 'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("script-src-attr 'none'");
    for (const tag of signedOut.text.match(/<script\b[^>]*>/gi) ?? []) {
      // Handlebars escapes "=" in the attribute; browsers decode it.
      expect(tag.replace(/&#x3D;/g, '=')).toContain(`nonce="${nonce}"`);
    }
  });

  it.each(['*/*', 'application/json', 'text/html'])(
    'returns an empty 204 for an API logout with Accept: %s',
    async (accept) => {
      const response = await request(app.getHttpServer())
        .get(LOGOUT)
        .set('Accept', accept)
        .expect(204);

      expect(response.text).toBe('');
      expect(response.get('Content-Type')).toBeUndefined();
      expect(response.get('Location')).toBeUndefined();
    },
  );

  it('shows the forgot-password confirmation in Arabic with ?lang=ar, and in English otherwise', async () => {
    const browser = new Browser(app);
    const form = await browser.get(`/realms/${REALM}/forgot-password`);
    expect(form.status).toBe(200);
    const sent = await browser.post(`/realms/${REALM}/forgot-password`, {
      email: 'nobody@example.com',
      _csrf: csrfFrom(form.text),
    });
    expect(sent.status).toBe(302);
    const location = sent.headers['location'] as string;
    // The redirect carries the same text as before.
    expect(new URL(location, 'http://x').searchParams.get('info')).toBe(
      RESET_SENT_EN,
    );

    const arabic = await browser.get(`${location}&lang=ar`);
    expect(arabic.status).toBe(200);
    expect(arabic.text).toContain('dir="rtl"');
    expect(arabic.text).toContain(RESET_SENT_AR);
    expect(arabic.text).not.toContain(RESET_SENT_EN);
    expect(titleOf(arabic.text)).toContain('نسيت كلمة المرور');

    // ?lang=ar is remembered in the locale cookie, so this browser stays
    // Arabic; a browser that never picked a language gets English.
    const remembered = await browser.get(location);
    expect(remembered.text).toContain(RESET_SENT_AR);
    const english = await new Browser(app).get(location);
    expect(english.status).toBe(200);
    expect(english.text).toContain(RESET_SENT_EN);
    expect(titleOf(english.text)).toContain('Forgot Password');
  });

  it('keeps the form in the first tab usable and recovers an expired form in Arabic', async () => {
    const browser = new Browser(app);
    const login = `/realms/${REALM}/login`;
    const forgot = `/realms/${REALM}/forgot-password`;
    const first = await browser.get(
      `${forgot}?lang=ar&client_id=test-client&state=retry`,
    );
    const token = csrfFrom(first.text);
    const otherTab = await browser.get(login);
    expect(csrfFrom(otherTab.text)).toBe(token);

    const posted = await browser.post(
      `${forgot}?client_id=test-client&state=retry`,
      {
        _csrf: token,
        email: 'unknown@example.com',
      },
    );
    expect(posted.status).toBe(302);

    const stale = await browser.post(
      `${forgot}?client_id=test-client&state=retry`,
      {
        _csrf: 'expired',
        email: 'unknown@example.com',
      },
    );
    expect(stale.status).toBe(303);
    expect(stale.headers.location).toContain('state=retry');
    const retry = await browser.get(stale.headers.location as string);
    expect(retry.status).toBe(200);
    expect(retry.text).toContain('انتهت صلاحية هذه الصفحة');
    expect(csrfFrom(retry.text)).not.toBe(token);

    const json = await browser.postJson(forgot, {
      _csrf: 'expired',
      email: 'unknown@example.com',
    });
    expect(json.status).toBe(403);
    expect(json.body.message).toBe('Invalid or missing CSRF token');
  });

  it('reuses the Lax token on navigation and makes a form retryable if the cookie is absent', async () => {
    const browser = new Browser(app);
    const base = `/realms/${REALM}`;
    const cookieName = `XSRF-TOKEN-${REALM}`;
    const first = await browser.get(`${base}/login`);
    const original = csrfFrom(first.text);
    expect(browser.raw.get(cookieName)).toContain('SameSite=Lax');

    const navigation = () =>
      request(app.getHttpServer())
        .get(`${base}/forgot-password`)
        .set('Sec-Fetch-Site', 'cross-site')
        .set('Sec-Fetch-Mode', 'navigate');
    // A top-level cross-site GET normally sends a Lax cookie.
    const crossSite = await navigation()
      .set('Cookie', `${cookieName}=${original}`)
      .expect(200);
    expect(csrfFrom(crossSite.text)).toBe(original);

    // If the browser omits it anyway, simulate both tabs sharing the new cookie.
    const omitted = await navigation().expect(200);
    const replacement = csrfFrom(omitted.text);
    expect(replacement).not.toBe(original);
    browser.jar.set(cookieName, replacement);
    const stale = await browser.post(`${base}/login`, {
      username: 'testuser',
      password: PASSWORD,
      _csrf: original,
    });
    expect(stale.status).toBe(303);
    const retry = await browser.get(stale.headers.location as string);
    expect(retry.text).toContain('This page has expired. Please try again.');
    expect(csrfFrom(retry.text)).not.toBe(original);
  });

  it('shows the translated notice after account logout', async () => {
    const browser = await signIn();
    await browser.get(`/realms/${REALM}/account?lang=ar`);
    const logout = await browser.get(`/realms/${REALM}/account/logout`);
    const login = await browser.get(logout.headers.location as string);
    expect(login.text).toContain('تم تسجيل خروجك.');
    expect(login.text).toContain('inset-inline-end:1rem');
  });

  it('shows the account two-factor setup page and its errors in Arabic', async () => {
    const browser = await signIn();
    const setup = await browser.get(
      `/realms/${REALM}/account/totp-setup?lang=ar`,
    );
    expect(setup.status).toBe(200);
    expect(titleOf(setup.text)).toContain('إعداد التحقق بخطوتين');
    expect(setup.text).not.toContain('Set Up Two-Factor Authentication');

    const secret = (html: string) =>
      /<code[^>]*>([A-Z2-7]+)<\/code>/.exec(html)?.[1];
    const qr = (html: string) =>
      /<img src="(data:image\/png;base64,[^"]+)"/.exec(html)?.[1];
    expect(secret(setup.text)).toBeTruthy();
    expect(qr(setup.text)).toBeTruthy();
    const otherTab = await browser.get(`/realms/${REALM}/account/totp-setup`);
    expect(secret(otherTab.text)).toBe(secret(setup.text));
    expect(qr(otherTab.text)).toBe(qr(setup.text));

    const wrong = await browser.post(`/realms/${REALM}/account/totp-setup`, {
      code: 'not-a-code',
      _csrf: csrfFrom(setup.text),
    });
    expect(wrong.status).toBe(302);
    const location = wrong.headers['location'] as string;
    const page = await browser.get(`${location}&lang=ar`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('الرمز غير صحيح. يُرجى المحاولة مرة أخرى.');
    expect(page.text).not.toContain('Invalid code. Please try again.');
    expect(secret(page.text)).toBe(secret(setup.text));
    expect(qr(page.text)).toBe(qr(setup.text));

    const startedOver = await browser.post(
      `/realms/${REALM}/account/totp-setup`,
      {
        newSecret: '1',
        _csrf: csrfFrom(setup.text),
      },
    );
    expect(startedOver.status).toBe(303);
    const newPage = await browser.get(startedOver.headers.location as string);
    expect(secret(newPage.text)).toBeTruthy();
    expect(secret(newPage.text)).not.toBe(secret(setup.text));
  });

  it('uses the realm minimum password length on the reset, account and registration pages', async () => {
    const before = await ctx.prisma.realm.findUniqueOrThrow({
      where: { id: seeded.realm.id },
      select: {
        passwordMinLength: true,
        passwordRequireDigits: true,
        registrationAllowed: true,
      },
    });
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: {
        passwordMinLength: 12,
        passwordRequireDigits: true,
        registrationAllowed: true,
      },
    });
    try {
      const token = await ctx.app
        .get(VerificationService)
        .createEmailToken(
          seeded.user.id,
          seeded.user.email!,
          'password_reset',
          3600,
        );
      const browser = new Browser(app);
      const reset = await browser.get(
        `/realms/${REALM}/reset-password?token=${encodeURIComponent(token!)}`,
      );
      expect(reset.status).toBe(200);
      expect(reset.text).toContain('name="confirmPassword"');
      expect(reset.text).toContain('minlength="12"');
      expect(reset.text).not.toContain('minlength="8"');

      const register = await browser.get(`/realms/${REALM}/register?lang=ar`);
      expect(register.status).toBe(200);
      expect(register.text).toContain('minlength="12"');
      // The hint is put together in Arabic, with an Arabic list separator.
      expect(register.text).toContain('يجب أن تحتوي على 12 أحرف على الأقل');
      expect(register.text).toContain('، رقم');

      const signedIn = await signIn();
      const account = await signedIn.get(`/realms/${REALM}/account`);
      expect(account.status).toBe(200);
      expect(account.text).toContain('name="newPassword"');
      expect(account.text).toContain('minlength="12"');
      expect(account.text).not.toContain('minlength="8"');
    } finally {
      await ctx.prisma.realm.update({
        where: { id: seeded.realm.id },
        data: before,
      });
    }
  });
});
