import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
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
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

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

  it('shows the account two-factor setup page and its errors in Arabic', async () => {
    const browser = await signIn();
    const setup = await browser.get(
      `/realms/${REALM}/account/totp-setup?lang=ar`,
    );
    expect(setup.status).toBe(200);
    expect(titleOf(setup.text)).toContain('إعداد التحقق بخطوتين');
    expect(setup.text).not.toContain('Set Up Two-Factor Authentication');

    const wrong = await browser.post(`/realms/${REALM}/account/totp-setup`, {
      code: '000000',
      _csrf: csrfFrom(setup.text),
    });
    expect(wrong.status).toBe(302);
    const location = wrong.headers['location'] as string;
    const page = await browser.get(`${location}&lang=ar`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('الرمز غير صحيح. يُرجى المحاولة مرة أخرى.');
    expect(page.text).not.toContain('Invalid code. Please try again.');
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
        .createToken(seeded.user.id, 'password_reset', 3600);
      const browser = new Browser(app);
      const reset = await browser.get(
        `/realms/${REALM}/reset-password?token=${encodeURIComponent(token)}`,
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
