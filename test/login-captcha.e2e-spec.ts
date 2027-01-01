/**
 * CAPTCHA on the hosted sign-in page after failed sign-ins (captchaOnLogin)
 * and on the forgot-password page (captchaOnResetPassword).
 *
 * A tiny HTTP server started here plays both providers' `siteverify`
 * endpoints; CAPTCHA_VERIFY_ENDPOINTS is overridden to point at it, so no
 * request leaves the machine.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import {
  CAPTCHA_VERIFY_ENDPOINTS,
  type CaptchaVerifyEndpoints,
} from '../src/captcha/captcha.service';
import { EmailService } from '../src/email/email.service';
import { CacheService } from '../src/cache/cache.service';
import {
  PASSWORD_ONLY,
  authorizeUrl,
  bindRealm,
  createFlow,
  isCodeResponse,
  withRuntimeEnv,
} from './helpers/auth-flow';

const REALM = 'login-captcha-e2e';
const RIGHT = 'TestPassword123!';
const WRONG = 'placeholder-wrong-password';
const AFTER = 3;
const HOSTED_HOST = new URL(process.env['BASE_URL'] ?? 'http://localhost:3000')
  .hostname;

interface Received {
  provider: 'recaptcha' | 'hcaptcha';
  form: URLSearchParams;
}

/** `good` passes, `down` is an outage (HTTP 500), anything else is refused. */
function verdict(token: string | null): { status: number; body: unknown } {
  switch (token) {
    case 'good':
      return { status: 200, body: { success: true, hostname: HOSTED_HOST } };
    case 'down':
      return { status: 500, body: { error: 'down' } };
    default:
      return {
        status: 200,
        body: { success: false, 'error-codes': ['invalid-input-response'] },
      };
  }
}

describe('CAPTCHA on sign-in and forgot password (e2e)', () => {
  let ctx: TestContext;
  let seeded: SeededRealm;
  let fake: Server;
  let received: Received[];

  const admin = () => request(ctx.app.getHttpServer());
  const configure = async (body: Record<string, unknown>) => {
    const res = await admin()
      .put(`/admin/realms/${REALM}`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send(body);
    expect(res.status).toBe(200);
    return res;
  };
  const setTheme = async (loginTheme: string) => {
    const realm = await ctx.prisma.realm.update({
      where: { name: REALM },
      data: { loginTheme },
    });
    await ctx.app.get(CacheService).invalidateRealmCache(realm.id, REALM);
  };

  const failureCount = () =>
    ctx.prisma.loginFailure.count({ where: { realm: { name: REALM } } });

  /** Signs in on the hosted page from a fresh browser. */
  const signIn = async (
    password: string,
    extra: Record<string, string> = {},
  ) => {
    const browser = new Browser(ctx.app);
    const page = await browser.get(`/realms/${REALM}/login`);
    expect(page.status).toBe(200);
    const res = await browser.post(`/realms/${REALM}/login`, {
      username: 'testuser',
      password,
      _csrf: csrfFrom(page.text),
      ...extra,
    });
    return { browser, page, res, location: String(res.headers.location ?? '') };
  };
  const errorOf = (location: string) =>
    new URL(location, 'http://x').searchParams.get('error');

  const hasWidget = (html: string) => html.includes('class="h-captcha"');

  beforeAll(async () => {
    received = [];
    fake = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
      req.on('end', () => {
        const provider = req.url?.startsWith('/hcaptcha')
          ? 'hcaptcha'
          : 'recaptcha';
        const form = new URLSearchParams(raw);
        received.push({ provider, form });
        const { status, body } = verdict(form.get('response'));
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
    const { port } = fake.address() as AddressInfo;
    const endpoints: CaptchaVerifyEndpoints = {
      recaptcha: `http://127.0.0.1:${port}/recaptcha/siteverify`,
      hcaptcha: `http://127.0.0.1:${port}/hcaptcha/siteverify`,
      timeoutMs: 5000,
    };

    ctx = await createTestApp({
      configure: (builder) =>
        builder.overrideProvider(CAPTCHA_VERIFY_ENDPOINTS).useValue(endpoints),
    });
    useThemeViews(ctx.app);
    const email = ctx.app.get(EmailService);
    jest.spyOn(email, 'isConfigured').mockResolvedValue(false);
    jest.spyOn(email, 'sendEmail').mockResolvedValue(undefined);

    seeded = await ctx.seedTestRealm(REALM);
    // Brute-force protection on with thresholds out of the way, so only the
    // CAPTCHA decides here.
    await configure({
      bruteForceEnabled: true,
      maxLoginFailures: 100,
      failureResetTime: 600,
      ipLockoutEnabled: false,
      captchaProvider: 'hcaptcha',
      hcaptchaSiteKey: 'hc-site-key',
      hcaptchaSecretKey: 'hc-secret',
      captchaOnLogin: true,
      captchaLoginAfterFailures: AFTER,
    });
  }, 60_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await ctx?.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx?.cleanup();
    await new Promise<void>((resolve) => fake?.close(() => resolve()));
  });

  beforeEach(async () => {
    received = [];
    await ctx.prisma.loginFailure.deleteMany({
      where: { realm: { name: REALM } },
    });
  });

  describe('sign-in page', () => {
    it('shows no widget and calls no provider for a normal sign-in', async () => {
      const { page, location } = await signIn(RIGHT);
      expect(hasWidget(page.text)).toBe(false);
      expect(page.headers['content-security-policy']).not.toContain('hcaptcha');
      expect(errorOf(location)).toBeNull();
      expect(location).not.toContain('/login?');
      expect(received).toHaveLength(0);
    });

    it.each(['idenplane', 'midnight'])(
      `shows the widget only after ${AFTER} failed sign-ins (%s theme)`,
      async (theme) => {
        await setTheme(theme);
        try {
          let last = '';
          for (let i = 1; i <= AFTER; i++) {
            const { page, location } = await signIn(WRONG);
            expect(hasWidget(page.text)).toBe(false);
            expect(errorOf(location)).toBe('Invalid credentials');
            // Asked for once this failure reaches the threshold.
            expect(location.includes('captcha=1')).toBe(i === AFTER);
            last = location;
          }

          // The page the browser is sent back to shows it...
          const back = await new Browser(ctx.app).get(last);
          expect(hasWidget(back.text)).toBe(true);
          expect(back.text).toContain('data-sitekey="hc-site-key"');
          expect(back.text).toContain('id="login-form"');
          if (theme === 'midnight') {
            expect(back.text).toContain('data-theme="dark"');
          }
          expect(back.headers['content-security-policy']).toContain(
            'https://hcaptcha.com',
          );
          // ...and so does any fresh sign-in page from this client IP.
          const fresh = await new Browser(ctx.app).get(
            `/realms/${REALM}/login`,
          );
          expect(hasWidget(fresh.text)).toBe(true);
          expect(received).toHaveLength(0);
        } finally {
          await setTheme('idenplane');
        }
      },
    );

    describe(`after ${AFTER} failures`, () => {
      beforeEach(async () => {
        for (let i = 0; i < AFTER; i++) await signIn(WRONG);
        received = [];
      });

      it('answers a missing CAPTCHA like a wrong password, without counting it or calling the provider', async () => {
        const before = await failureCount();
        const right = await signIn(RIGHT);
        const wrong = await signIn(WRONG);

        expect(errorOf(right.location)).toBe('Invalid credentials');
        expect(right.location).toBe(wrong.location);
        expect(await failureCount()).toBe(before);
        expect(received).toHaveLength(0);
      });

      it('answers a refused CAPTCHA like a wrong password, without counting it', async () => {
        const before = await failureCount();
        const { location } = await signIn(RIGHT, {
          'h-captcha-response': 'bad',
        });

        expect(errorOf(location)).toBe('Invalid credentials');
        expect(location).toContain('captcha=1');
        expect(await failureCount()).toBe(before);
        expect(received).toHaveLength(1);
        expect(received[0].provider).toBe('hcaptcha');
      });

      it("ignores a token sent in the other provider's field", async () => {
        const { location } = await signIn(RIGHT, {
          'g-recaptcha-response': 'good',
        });
        expect(errorOf(location)).toBe('Invalid credentials');
        expect(received).toHaveLength(0);
      });

      it('counts a wrong password with a good CAPTCHA as a failure', async () => {
        const before = await failureCount();
        const { location } = await signIn(WRONG, {
          'h-captcha-response': 'good',
        });
        expect(errorOf(location)).toBe('Invalid credentials');
        expect(await failureCount()).toBe(before + 1);
      });

      it('signs in with the right password and a good CAPTCHA', async () => {
        const { location } = await signIn(RIGHT, {
          'h-captcha-response': 'good',
        });
        expect(errorOf(location)).toBeNull();
        expect(received).toHaveLength(1);
        expect(received[0].form.get('response')).toBe('good');
        expect(received[0].form.get('sitekey')).toBe('hc-site-key');
      });

      it('fails closed when the provider is down', async () => {
        const { location } = await signIn(RIGHT, {
          'h-captcha-response': 'down',
        });
        expect(errorOf(location)).toBe(
          'Sign-in is temporarily unavailable. Please try again later.',
        );
      });
    });

    it("requires a CAPTCHA for an account with failures from other IPs, and shows it after that account's attempt", async () => {
      await ctx.prisma.loginFailure.createMany({
        data: Array.from({ length: AFTER }, () => ({
          realmId: seeded.realm.id,
          userId: seeded.user.id,
          ipAddress: '198.51.100.7',
        })),
      });

      // This IP has no failures: the page has no widget...
      const { page, location } = await signIn(RIGHT);
      expect(hasWidget(page.text)).toBe(false);
      // ...but the account needs one: refused like a wrong password, and
      // the widget is asked for.
      expect(errorOf(location)).toBe('Invalid credentials');
      expect(location).toContain('captcha=1');
      const back = await new Browser(ctx.app).get(location);
      expect(hasWidget(back.text)).toBe(true);
    });

    it('shows no widget and requires nothing with captchaOnLogin off', async () => {
      await configure({ captchaOnLogin: false });
      try {
        for (let i = 0; i < AFTER; i++) await signIn(WRONG);
        const { page, location } = await signIn(RIGHT);
        expect(hasWidget(page.text)).toBe(false);
        expect(errorOf(location)).toBeNull();
        const asked = await new Browser(ctx.app).get(
          `/realms/${REALM}/login?captcha=1`,
        );
        expect(hasWidget(asked.text)).toBe(false);
        expect(received).toHaveLength(0);
      } finally {
        await configure({ captchaOnLogin: true });
      }
    });
  });

  /** Failed sign-ins of the seeded account, from another IP. */
  const accountFailures = () =>
    ctx.prisma.loginFailure.createMany({
      data: Array.from({ length: AFTER }, () => ({
        realmId: seeded.realm.id,
        userId: seeded.user.id,
        ipAddress: '198.51.100.7',
      })),
    });

  describe('custom authentication flow password step', () => {
    let restoreEnv: () => void;

    beforeAll(async () => {
      restoreEnv = withRuntimeEnv('true');
      const flow = await createFlow(
        ctx.prisma,
        seeded.realm.id,
        'captcha-pw-only',
        PASSWORD_ONLY,
      );
      await bindRealm(ctx.prisma, seeded.realm.id, flow.id);
    });

    afterAll(async () => {
      await bindRealm(ctx.prisma, seeded.realm.id, null, false);
      restoreEnv();
    });

    /** /auth, then the flow's password step. */
    const startFlow = async () => {
      const browser = new Browser(ctx.app);
      const auth = await browser.get(authorizeUrl(REALM));
      expect(auth.status).toBe(302);
      const page = await browser.get(`/realms/${REALM}/login`);
      expect(page.status).toBe(200);
      return { browser, page };
    };

    it('asks for the CAPTCHA before the password once the account needs one, and signs in with it', async () => {
      await accountFailures();
      const before = await failureCount();
      const { browser, page } = await startFlow();
      expect(hasWidget(page.text)).toBe(false);

      // No answer: refused like a wrong password, nothing counted, widget asked for.
      const refused = await browser.post(`/realms/${REALM}/login`, {
        username: 'testuser',
        password: RIGHT,
        _csrf: csrfFrom(page.text),
      });
      expect(refused.status).toBe(302);
      const location = String(refused.headers.location);
      expect(errorOf(location)).toBe('Invalid credentials');
      expect(location).toContain('captcha=1');
      expect(await failureCount()).toBe(before);
      expect(received).toHaveLength(0);

      // The step comes back with the widget, under the provider's CSP.
      const again = await browser.get(location);
      expect(again.status).toBe(200);
      expect(hasWidget(again.text)).toBe(true);
      expect(again.headers['content-security-policy']).toContain(
        'https://hcaptcha.com',
      );

      // With a good answer the same transaction goes on to the code.
      const ok = await browser.post(`/realms/${REALM}/login`, {
        username: 'testuser',
        password: RIGHT,
        _csrf: csrfFrom(again.text),
        'h-captcha-response': 'good',
      });
      expect(isCodeResponse(String(ok.headers.location))).toBe(true);
      expect(received).toHaveLength(1);
      expect(received[0].provider).toBe('hcaptcha');
    });

    it('shows the widget after the failures that make it required', async () => {
      const { browser, page } = await startFlow();
      let csrf = csrfFrom(page.text);
      let last = '';
      for (let i = 1; i <= AFTER; i++) {
        const res = await browser.post(`/realms/${REALM}/login`, {
          username: 'testuser',
          password: WRONG,
          _csrf: csrf,
        });
        last = String(res.headers.location);
        expect(errorOf(last)).toBe('Invalid credentials');
        expect(last.includes('captcha=1')).toBe(i === AFTER);
        const next = await browser.get(last);
        csrf = csrfFrom(next.text);
        expect(hasWidget(next.text)).toBe(i === AFTER);
      }
      expect(received).toHaveLength(0);
    });
  });

  describe('password step-up', () => {
    const PASSWORD_ACR = 'urn:idenplane:acr:password';

    it('refuses the password without the CAPTCHA once the account needs one, and says which widget to show', async () => {
      const { browser } = await signIn(RIGHT);
      expect(browser.jar.has('IDENPLANE_SESSION')).toBe(true);
      const verify = (body: Record<string, unknown>) =>
        browser.postJson(`/realms/${REALM}/step-up/verify`, {
          acr: PASSWORD_ACR,
          client_id: 'test-client',
          ...body,
        });

      // Not required yet: a wrong password is a plain "Invalid password".
      const wrong = await verify({ password: WRONG });
      expect(wrong.status).toBe(401);
      expect(wrong.body).not.toHaveProperty('captcha_required');
      await ctx.prisma.loginFailure.deleteMany({
        where: { realm: { name: REALM } },
      });

      await accountFailures();
      const before = await failureCount();
      const refused = await verify({ password: RIGHT });
      expect(refused.status).toBe(401);
      expect(refused.body).toMatchObject({
        message: 'Invalid password',
        captcha_required: true,
        captcha: {
          provider: 'hcaptcha',
          site_key: 'hc-site-key',
          token_field: 'h-captcha-response',
        },
      });
      // Not counted as a failed sign-in; no provider called.
      expect(await failureCount()).toBe(before);
      expect(received).toHaveLength(0);

      const bad = await verify({ password: RIGHT, captcha_token: 'bad' });
      expect(bad.status).toBe(401);
      expect(await failureCount()).toBe(before);

      const ok = await verify({ password: RIGHT, captcha_token: 'good' });
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ status: 'success', acr: PASSWORD_ACR });
      expect(received).toHaveLength(2);
    });
  });

  describe('forgot-password page', () => {
    // The form appears only where email is set up.
    const setEmail = (configured: boolean) => {
      jest
        .spyOn(ctx.app.get(EmailService), 'isConfigured')
        .mockResolvedValue(configured);
    };
    beforeAll(() => setEmail(true));
    afterAll(() => setEmail(false));

    const forgot = async (extra: Record<string, string> = {}) => {
      const browser = new Browser(ctx.app);
      const page = await browser.get(`/realms/${REALM}/forgot-password`);
      const res = await browser.post(`/realms/${REALM}/forgot-password`, {
        email: seeded.user.email,
        _csrf: csrfFrom(page.text),
        ...extra,
      });
      return { page, location: String(res.headers.location ?? '') };
    };

    it('has no widget and calls no provider with captchaOnResetPassword off', async () => {
      const { page, location } = await forgot();
      expect(hasWidget(page.text)).toBe(false);
      expect(location).toContain('info=');
      expect(received).toHaveLength(0);
    });

    describe('with captchaOnResetPassword on', () => {
      beforeAll(() => configure({ captchaOnResetPassword: true }));
      afterAll(() => configure({ captchaOnResetPassword: false }));

      it.each(['idenplane', 'midnight'])(
        'always shows the widget (%s theme)',
        async (theme) => {
          await setTheme(theme);
          try {
            const page = await new Browser(ctx.app).get(
              `/realms/${REALM}/forgot-password`,
            );
            expect(hasWidget(page.text)).toBe(true);
            expect(page.text).toContain('id="forgot-password-form"');
            expect(page.headers['content-security-policy']).toContain(
              'https://hcaptcha.com',
            );
          } finally {
            await setTheme('idenplane');
          }
        },
      );

      it('refuses a request without a token', async () => {
        const { location } = await forgot();
        expect(errorOf(location)).toBe('CAPTCHA required');
        expect(received).toHaveLength(0);
      });

      it('refuses a rejected token', async () => {
        const { location } = await forgot({ 'h-captcha-response': 'bad' });
        expect(errorOf(location)).toBe('CAPTCHA verification failed');
      });

      it('accepts a good token', async () => {
        const { location } = await forgot({ 'h-captcha-response': 'good' });
        expect(location).toContain('info=');
        expect(received).toHaveLength(1);
      });
    });

    describe('on a realm that cannot send email', () => {
      const UNAVAILABLE = 'Password reset by email is not available.';
      beforeAll(async () => {
        setEmail(false);
        await configure({ captchaOnResetPassword: true });
      });
      afterAll(async () => {
        await configure({ captchaOnResetPassword: false });
        setEmail(true);
      });

      it.each(['idenplane', 'midnight'])(
        'hides the link and explains instead of showing the form (%s theme)',
        async (theme) => {
          await setTheme(theme);
          try {
            const browser = new Browser(ctx.app);
            const login = await browser.get(`/realms/${REALM}/login`);
            expect(login.status).toBe(200);
            expect(login.text).not.toContain('/forgot-password');

            const page = await browser.get(`/realms/${REALM}/forgot-password`);
            expect(page.status).toBe(200);
            expect(page.text).toContain(UNAVAILABLE);
            expect(page.text).not.toContain('id="forgot-password-form"');
            expect(hasWidget(page.text)).toBe(false);
            expect(page.text).toContain(`/realms/${REALM}/login`);

            setEmail(true);
            const shown = await browser.get(`/realms/${REALM}/login`);
            expect(shown.text).toContain('/forgot-password');
          } finally {
            setEmail(false);
            await setTheme('idenplane');
          }
        },
      );

      it('answers a posted form the same for any address and creates no reset', async () => {
        const post = async (email: string) => {
          const browser = new Browser(ctx.app);
          await browser.get(`/realms/${REALM}/forgot-password`);
          const res = await browser.post(`/realms/${REALM}/forgot-password`, {
            email,
            _csrf: browser.jar.get(`XSRF-TOKEN-${REALM}`) ?? '',
          });
          return [res.status, res.headers.location];
        };
        const tokens = () =>
          ctx.prisma.verificationToken.count({
            where: { userId: seeded.user.id, type: 'password_reset' },
          });
        const before = await tokens();
        const known = await post(seeded.user.email as string);
        expect(known).toEqual([302, `/realms/${REALM}/forgot-password`]);
        expect(await post('nobody@example.com')).toEqual(known);
        expect(await tokens()).toBe(before);
        expect(received).toHaveLength(0);
      });
    });
  });
});
