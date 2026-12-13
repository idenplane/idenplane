import { join } from 'node:path';
import request from 'supertest';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type TestContext,
  type SeededRealm,
} from './setup';
import {
  createThemeViewEngine,
  type ThemeViewEngine,
} from '../src/theme/theme-view-engine.js';
import { registerHandlebarsHelpers } from '../src/theme/handlebars-helpers.js';
import { VerificationService } from '../src/verification/verification.service.js';
import { CacheService } from '../src/cache/cache.service.js';
import { CryptoService } from '../src/crypto/crypto.service.js';
import { EmailService } from '../src/email/email.service.js';
import { userTokens } from './helpers/user-tokens';
import { Browser } from './helpers/browser';

describe('Safe theme pages and realm-bound action links (e2e)', () => {
  let ctx: TestContext, owner: SeededRealm, foreign: SeededRealm;
  let verification: VerificationService, crypto: CryptoService;
  let send: jest.SpyInstance;
  let configured: jest.SpyInstance;
  const csrf = (html: string) => {
    const value = /name="_csrf"\s+value="([^"]+)"/.exec(html)?.[1];
    expect(value).toBeTruthy();
    return value!;
  };
  // The in-process transport is HTTP, so superagent drops Secure cookies.
  // Forward the cookie emitted with each form explicitly, as a TLS browser does.
  const cookies = (response: request.Response) =>
    (response.headers['set-cookie'] as unknown as string[]).map(
      (cookie) => cookie.split(';')[0],
    );
  const mailLink = (page: string) => {
    const html = send.mock.calls.at(-1)![3] as string;
    const href = [...html.matchAll(/href="([^"]+)"/g)]
      .map((match) =>
        match[1].replaceAll('&#x3D;', '=').replaceAll('&amp;', '&'),
      )
      .find((url) => url.includes(`/${page}?token=`));
    expect(href).toBeDefined();
    return new URL(href!);
  };
  beforeAll(async () => {
    ctx = await createTestApp();
    const app = ctx.app.getHttpAdapter().getInstance() as {
      set: (name: string, value: string) => void;
      engine: (extension: string, engine: ThemeViewEngine) => void;
    };
    app.set('views', join(process.cwd(), 'themes'));
    app.engine('hbs', createThemeViewEngine(join(process.cwd(), 'themes')));
    app.set('view engine', 'hbs');
    registerHandlebarsHelpers();
    owner = await ctx.seedTestRealm('theme-view-owner');
    foreign = await ctx.seedTestRealm('theme-view-foreign');
    verification = ctx.app.get(VerificationService);
    crypto = ctx.app.get(CryptoService);
    const email = ctx.app.get(EmailService);
    configured = jest.spyOn(email, 'isConfigured').mockResolvedValue(true);
    send = jest.spyOn(email, 'sendEmail').mockResolvedValue(undefined);
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await ctx?.cleanup();
  });

  it('renders inherited midnight pages with Arabic direction, realm branding, escaping and a working layout', async () => {
    await ctx.prisma.realm.update({
      where: { id: owner.realm.id },
      data: {
        loginTheme: 'midnight',
        displayName: '<script>realm-name</script>',
      },
    });
    const response = await request(ctx.app.getHttpServer()).get(
      `/realms/${owner.name}/forgot-password?lang=ar&error=${encodeURIComponent('<img src=x onerror=alert(1)>')}`,
    );
    expect(response.status).toBe(200);
    expect(response.text).toContain('<!DOCTYPE html>');
    expect(response.text).toContain('lang="ar"');
    expect(response.text).toContain('dir="rtl"');
    expect(response.text).toContain('inset-inline-end:1rem');
    expect(response.text).toContain('midnight');
    expect(response.text).toContain('name="_csrf"');
    expect(response.text).toContain('&lt;img');
    expect(response.text).not.toContain('<img src=x');
    expect(response.text).not.toContain('<script>realm-name');
    expect(response.headers['content-security-policy']).toContain(
      "script-src 'self' 'nonce-",
    );
    await ctx.prisma.realm.update({
      where: { id: owner.realm.id },
      data: { loginTheme: 'idenplane', displayName: 'Theme test realm' },
    });
  });
  it('renders a reset email locally, resets the password through the form and rejects token replay', async () => {
    const browser = new Browser(ctx.app);
    const base = `/realms/${owner.name}`;
    const oauth = new URLSearchParams({
      client_id: 'test-client',
      redirect_uri: 'http://localhost:3000/callback',
      response_type: 'code',
      state: 'reset-round-trip',
    }).toString();
    const login = await browser.get(`${base}/login?${oauth}`);
    expect(login.text).toContain(`forgot-password?`);
    expect(login.text).toContain('state&#x3D;reset-round-trip');
    const start = await browser.get(`${base}/forgot-password?${oauth}`);
    expect(start.text).toContain(`${base}/login?`);
    expect(start.text).toContain('state&#x3D;reset-round-trip');
    const submitted = await browser.post(`${base}/forgot-password?${oauth}`, {
      email: owner.user.email!.toUpperCase(),
      _csrf: csrf(start.text),
    });
    expect(submitted.status).toBe(302);
    expect(send).toHaveBeenCalled();
    expect(send.mock.calls.at(-1)![1]).toBe(owner.user.email);
    const link = mailLink('reset-password');
    expect(link.searchParams.has('resume')).toBe(true);
    expect(link.searchParams.has('state')).toBe(false);
    const form = await browser.get(link.pathname + link.search);
    expect(form.status).toBe(200);
    expect(form.text).toContain('name="confirmPassword"');
    expect(form.text).toContain('state&#x3D;reset-round-trip');
    const anotherBrowser = await new Browser(ctx.app).get(
      link.pathname + link.search,
    );
    expect(anotherBrowser.text).not.toContain('reset-round-trip');
    const password = 'NewThemePassword123!';
    // A session opened with the old password, e.g. by whoever knew it.
    const before = {
      body: await userTokens(ctx.app, {
        realm: owner.name,
        username: owner.user.username,
      }),
    };
    expect(
      await ctx.prisma.session.count({ where: { userId: owner.user.id } }),
    ).toBeGreaterThan(0);
    await ctx.prisma.user.update({
      where: { id: owner.user.id },
      data: { emailVerified: false },
    });
    const organization = await ctx.prisma.organization.create({
      data: {
        realmId: owner.realm.id,
        slug: 'reset-proof',
        name: 'Reset proof',
        verifiedDomains: [owner.user.email!.split('@')[1]],
        autoAssignMembers: true,
      },
    });
    const changed = await browser.post(
      `${link.pathname}?resume=${link.searchParams.get('resume')}`,
      {
        token: link.searchParams.get('token')!,
        password,
        confirmPassword: password,
        _csrf: csrf(form.text),
      },
    );
    expect(changed.status).toBe(302);
    expect(browser.jar.has('IDENPLANE_MAIL_RESUME')).toBe(false);
    expect(browser.raw.get('IDENPLANE_MAIL_RESUME')).toContain('Max-Age=3600');
    const next = new URL(changed.headers.location as string, 'http://x');
    expect(next.pathname).toBe(`${base}/login`);
    expect(next.searchParams.get('state')).toBe('reset-round-trip');
    const user = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: owner.user.id },
    });
    expect(user.emailVerified).toBe(true);
    expect(
      await ctx.prisma.organizationMember.findUnique({
        where: {
          organizationId_userId: {
            organizationId: organization.id,
            userId: user.id,
          },
        },
      }),
    ).toMatchObject({ role: 'member' });

    expect(await crypto.verifyPassword(user.passwordHash!, password)).toBe(
      true,
    );
    // The reset ended every session, and its refresh token no longer works.
    expect(
      await ctx.prisma.session.count({ where: { userId: owner.user.id } }),
    ).toBe(0);
    expect(
      await ctx.prisma.loginSession.count({ where: { userId: owner.user.id } }),
    ).toBe(0);
    await request(ctx.app.getHttpServer())
      .post(`/realms/${owner.name}/protocol/openid-connect/token`)
      .type('form')
      .send({
        grant_type: 'refresh_token',
        client_id: 'test-client',
        client_secret: 'test-client-secret',
        refresh_token: (before.body as { refresh_token: string }).refresh_token,
      })
      .expect(400);
    const replay = await browser.get(link.pathname + link.search);
    expect(replay.text).toContain('invalid or has expired');
    const signIn = await browser.get(next.pathname + next.search);
    const completed = await browser.post(`${base}/login`, {
      ...Object.fromEntries(new URLSearchParams(oauth)),
      username: owner.user.username,
      password,
      _csrf: csrf(signIn.text),
    });
    const appReturn = new URL(completed.headers.location as string);
    expect(appReturn.searchParams.get('state')).toBe('reset-round-trip');
    expect(appReturn.searchParams.get('code')).toBeTruthy();
  });
  it('keeps only the newest email return reference in a browser', async () => {
    const browser = new Browser(ctx.app);
    const base = `/realms/${owner.name}`;
    const page = await browser.get(`${base}/forgot-password`);
    const newUser = await ctx.prisma.user.create({
      data: {
        realmId: owner.realm.id,
        username: 'resume-lookup',
        email: 'resume-lookup@example.test',
      },
    });
    await browser.post(
      `${base}/forgot-password?client_id=test-client&state=first-email`,
      {
        _csrf: csrf(page.text),
        email: newUser.email!,
      },
    );
    const link = mailLink('reset-password');
    const first = browser.jar.get('IDENPLANE_MAIL_RESUME');
    expect(first).toBeTruthy();
    for (let i = 0; i < 6; i++) {
      await browser.post(
        `${base}/forgot-password?client_id=test-client&state=new-${i}`,
        {
          _csrf: csrf(page.text),
          email: 'unknown@example.test',
        },
      );
    }
    expect(
      [...browser.jar.keys()].filter((name) =>
        name.startsWith('IDENPLANE_MAIL_RESUME'),
      ),
    ).toEqual(['IDENPLANE_MAIL_RESUME']);
    expect(browser.jar.get('IDENPLANE_MAIL_RESUME')).not.toBe(first);
    const older = await browser.get(link.pathname + link.search);
    expect(older.text).toContain('name="confirmPassword"');
    expect(older.text).not.toContain('first-email');
    expect(older.text).not.toContain('state&#x3D;new-5');
  });

  it('uses the literal underscore in case-insensitive sign-in and password reset', async () => {
    const base = `/realms/${owner.name}`;
    const password = 'dummy-WildcardEmail123!';
    const passwordHash = await crypto.hashPassword(password);
    const makeUser = (username: string, email: string) =>
      ctx.prisma.user.create({
        data: {
          realmId: owner.realm.id,
          username,
          email,
          emailVerified: true,
          passwordHash,
        },
      });
    const other = await makeUser('wildcard-x', 'aXb@example.test');
    const literal = await makeUser('wildcard-underscore', 'a_b@example.test');
    const signIn = async (address: string) => {
      const browser = new Browser(ctx.app);
      const page = await browser.get(`${base}/login`);
      const response = await browser.post(`${base}/login`, {
        _csrf: csrf(page.text),
        username: address,
        password,
      });
      expect(response.headers.location).toBe(`${base}/account`);
      const session = browser.jar.get('IDENPLANE_SESSION');
      expect(session).toBeTruthy();
      return ctx.prisma.loginSession.findUniqueOrThrow({
        where: { tokenHash: crypto.sha256(session!) },
      });
    };
    expect((await signIn('A_B@example.test')).userId).toBe(literal.id);
    expect((await signIn('AXB@example.test')).userId).toBe(other.id);

    const browser = new Browser(ctx.app);
    const page = await browser.get(`${base}/forgot-password`);
    const from = send.mock.calls.length;
    for (const address of ['A_B@example.test', 'AXB@example.test']) {
      await browser.post(`${base}/forgot-password`, {
        _csrf: csrf(page.text),
        email: address,
      });
    }
    expect(
      send.mock.calls.slice(from).map(([, recipient]) => recipient),
    ).toEqual([literal.email, other.email]);
  });

  it('revokes both kinds of mailed links when an administrator updates the address', async () => {
    const base = `/realms/${owner.name}`;
    const user = await ctx.prisma.user.create({
      data: {
        realmId: owner.realm.id,
        username: 'admin-email-edit',
        email: 'old-admin-edit@example.test',
      },
    });
    const reset = await verification.createEmailToken(
      user.id,
      user.email!,
      'password_reset',
      3600,
    );
    const confirm = await verification.createEmailToken(
      user.id,
      user.email!,
      'email_verification',
      3600,
    );
    await verification.createToken(user.id, 'email_verification', 3600);
    expect(reset).toBeTruthy();
    expect(confirm).toBeTruthy();
    const change = (data: Record<string, string>) =>
      request(ctx.app.getHttpServer())
        .put(`/admin/realms/${owner.name}/users/${user.id}`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send(data)
        .expect(200);
    await change({ email: user.email!, firstName: 'Edited' });
    expect(
      await ctx.prisma.verificationToken.count({ where: { userId: user.id } }),
    ).toBe(3);
    await change({ email: 'new-admin-edit@example.test' });
    expect(
      await ctx.prisma.verificationToken.count({ where: { userId: user.id } }),
    ).toBe(0);
    const browser = new Browser(ctx.app);
    const page = await browser.get(`${base}/verify-email?token=${confirm}`);
    expect(page.text).toContain(
      'This verification link is invalid or has expired.',
    );
    const submitted = await browser.post(`${base}/reset-password`, {
      _csrf: csrf(page.text),
      token: reset!,
      password: 'dummy-StaleLink123!',
      confirmPassword: 'dummy-StaleLink123!',
    });
    expect(submitted.headers.location).toContain('/reset-password?error=');
    expect(
      await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
    ).toMatchObject({
      email: 'new-admin-edit@example.test',
      emailVerified: false,
      passwordHash: null,
    });
  });

  it('does not display or consume a reset token through another realm', async () => {
    const token = await verification.createEmailToken(
      owner.user.id,
      owner.user.email!,
      'password_reset',
      3600,
    );
    const browser = request.agent(ctx.app.getHttpServer());
    const other = await browser.get(
      `/realms/${foreign.name}/reset-password?token=${token}`,
    );
    expect(other.status).toBe(200);
    expect(other.text).toContain('invalid or has expired');
    expect(other.text).not.toContain(`value="${token}"`);
    const csrfForm = await browser.get(
      `/realms/${foreign.name}/forgot-password`,
    );
    const before = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: owner.user.id },
    });
    const changed = await browser
      .post(`/realms/${foreign.name}/reset-password`)
      .set('Cookie', cookies(csrfForm))
      .type('form')
      .send({
        token,
        password: 'ForeignPassword123!',
        confirmPassword: 'ForeignPassword123!',
        _csrf: csrf(csrfForm.text),
      });
    expect(changed.status).toBe(302);
    expect(changed.headers['location']).toContain('invalid');
    expect(
      (
        await ctx.prisma.user.findUniqueOrThrow({
          where: { id: owner.user.id },
        })
      ).passwordHash,
    ).toBe(before.passwordHash);
    expect(
      await verification.validateToken(
        token!,
        'password_reset',
        owner.realm.id,
      ),
    ).toEqual({ userId: owner.user.id, email: owner.user.email });
  });
  it('keeps email verification links bound to the owner realm', async () => {
    await ctx.prisma.user.update({
      where: { id: owner.user.id },
      data: { emailVerified: false },
    });
    const token = await verification.createEmailToken(
      owner.user.id,
      owner.user.email!,
      'email_verification',
      3600,
    );
    const other = await request(ctx.app.getHttpServer()).get(
      `/realms/${foreign.name}/verify-email?token=${token}`,
    );
    expect(other.status).toBe(200);
    expect(
      (
        await ctx.prisma.user.findUniqueOrThrow({
          where: { id: owner.user.id },
        })
      ).emailVerified,
    ).toBe(false);
    expect(other.text).toContain('Send the email again');
    const browser = new Browser(ctx.app);
    const path = `/realms/${owner.name}/verify-email`;
    const link = `${path}?token=${token}`;
    const preview = await browser.get(link);
    const valid = await browser.get(link);
    expect(preview.text).toContain('Confirm my email');
    expect(valid.status).toBe(200);
    expect(
      (
        await ctx.prisma.user.findUniqueOrThrow({
          where: { id: owner.user.id },
        })
      ).emailVerified,
    ).toBe(false);

    const confirmed = await browser.post(path, {
      token: token!,
      _csrf: csrf(valid.text),
    });
    expect(confirmed.status).toBe(303);
    expect(
      (
        await ctx.prisma.user.findUniqueOrThrow({
          where: { id: owner.user.id },
        })
      ).emailVerified,
    ).toBe(true);
    for (let i = 0; i < 2; i++) {
      const success = await browser.get(confirmed.headers.location as string);
      expect(success.text).toContain('Your email has been verified');
    }
    const used = await browser.get(link);
    expect(used.text).toContain('This email is already verified.');
    expect(used.text).toContain(`href="/realms/${owner.name}/login"`);
  });

  it('confirms a verification link issued before the upgrade', async () => {
    const user = await ctx.prisma.user.create({
      data: {
        realmId: owner.realm.id,
        username: 'pre-upgrade-verification',
        email: 'pre-upgrade@example.test',
      },
    });
    const link = await verification.createToken(
      user.id,
      'email_verification',
      86_400,
    );
    const browser = new Browser(ctx.app);
    const path = `/realms/${owner.name}/verify-email`;
    const page = await browser.get(`${path}?token=${link}`);
    expect(page.text).toContain('Confirm my email');
    const confirmed = await browser.post(path, {
      token: link,
      _csrf: csrf(page.text),
    });
    expect(confirmed.status).toBe(303);
    expect(
      await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
    ).toMatchObject({ emailVerified: true });
  });

  it('resends verification with the same answer for a known or unknown address', async () => {
    const browser = new Browser(ctx.app);
    const base = `/realms/${owner.name}`;
    const user = await ctx.prisma.user.create({
      data: {
        realmId: owner.realm.id,
        username: 'needs-verification',
        email: 'Needs-Verification@example.com',
      },
    });
    const invalid = await browser.get(`${base}/verify-email?token=invalid`);
    expect(invalid.text).toContain('Send the email again');
    const action = `${base}/resend-verification?client_id=test-client&state=verify-return`;
    const from = send.mock.calls.length;
    const unknown = await browser.post(action, {
      email: 'unknown@example.com',
      _csrf: csrf(invalid.text),
    });
    const known = await browser.post(action, {
      email: user.email!.toLowerCase(),
      _csrf: csrf(invalid.text),
    });
    expect(unknown.status).toBe(303);
    expect(known.headers.location).toBe(unknown.headers.location);
    const otherBrowser = new Browser(ctx.app);
    const otherForm = await otherBrowser.get(
      `${base}/verify-email?token=invalid`,
    );
    const throttled = await otherBrowser.post(action, {
      email: user.email!,
      _csrf: csrf(otherForm.text),
    });
    expect(throttled.headers.location).toBe(known.headers.location);
    expect(send.mock.calls.length).toBe(from + 1);
    expect(send.mock.calls.at(-1)![1]).toBe(user.email);
    expect(browser.raw.get('IDENPLANE_MAIL_RESUME')).toContain('Max-Age=86400');
    const link = mailLink('verify-email');
    expect(link.searchParams.has('state')).toBe(false);
    const page = await browser.get(link.pathname + link.search);
    expect(page.text).toContain('Confirm my email');
    expect(page.text).toContain('state&#x3D;verify-return');
    const confirmed = await browser.post(
      `${link.pathname}?resume=${link.searchParams.get('resume')}`,
      {
        token: link.searchParams.get('token')!,
        _csrf: csrf(page.text),
      },
    );
    expect(browser.jar.has('IDENPLANE_MAIL_RESUME')).toBe(false);
    expect(browser.raw.get('IDENPLANE_EMAIL_CONFIRMED')).toContain(
      'Max-Age=300',
    );
    const success = await browser.get(confirmed.headers.location as string);
    expect(success.text).toContain('state&#x3D;verify-return');
  });

  it('keeps the registration fields after errors and accepts repeated multi-select values', async () => {
    const browser = new Browser(ctx.app);
    const base = `/realms/${foreign.name}`;
    await ctx.prisma.realm.update({
      where: { id: foreign.realm.id },
      data: {
        registrationAllowed: true,
        requireEmailVerification: true,
        termsOfServiceUrl: 'https://example.com/terms',
      },
    });
    await ctx.app
      .get(CacheService)
      .invalidateRealmCache(foreign.realm.id, foreign.name);
    await ctx.prisma.customAttribute.create({
      data: {
        realmId: foreign.realm.id,
        name: 'colors',
        displayName: 'Colors',
        type: 'multi-select',
        options: ['blue', 'green'],
        required: true,
        showOnRegistration: true,
      },
    });
    const initial = await browser.get(`${base}/register`);
    const form = new URLSearchParams({
      username: 'multi-select',
      email: 'Multi-Select@example.com',
      firstName: 'Test',
      lastName: 'Person',
      password: 'dummy-Registration123!',
      confirmPassword: 'incorrect',
      terms_accepted: '1',
      _csrf: csrf(initial.text),
    });
    form.append('attr_colors', 'blue');
    form.append('attr_colors', 'green');
    const mismatch = await browser.post(`${base}/register`, form.toString());
    expect(mismatch.status).toBe(400);
    expect(mismatch.headers.location).toBeUndefined();
    expect(mismatch.text).toContain('value="Multi-Select@example.com"');
    expect(mismatch.text).toContain('value="Test"');
    expect(mismatch.text).toContain('value="Person"');
    expect(mismatch.text).toContain('value="1" checked');
    expect(mismatch.text).toContain('value="blue" selected');
    expect(mismatch.text).toContain('value="green" selected');
    expect(mismatch.text).not.toContain(form.get('password')!);
    expect(mismatch.text).not.toContain('value="incorrect"');
    form.set('confirmPassword', form.get('password')!);
    configured.mockResolvedValueOnce(false);
    const created = await browser.post(`${base}/register`, form.toString());
    const location = new URL(created.headers.location as string, 'http://x');
    expect(location.searchParams.get('info')).toContain('Ask an administrator');
    const saved = await ctx.prisma.user.findUniqueOrThrow({
      where: {
        realmId_username: {
          realmId: foreign.realm.id,
          username: 'multi-select',
        },
      },
    });
    expect(saved.email).toBe('Multi-Select@example.com');
    expect(
      await ctx.prisma.userAttribute.findFirst({
        where: { userId: saved.id, attribute: { name: 'colors' } },
      }),
    ).toMatchObject({ value: 'blue,green' });

    form.set('username', 'other-registration');
    form.set('email', 'multi-select@example.com');
    const duplicate = await browser.post(`${base}/register`, form.toString());
    expect(duplicate.status).toBe(400);
    expect(duplicate.text).toContain(
      'An account with that username or email already exists.',
    );
    expect(duplicate.text).toContain('value="other-registration"');
    const apiDuplicate = await request(ctx.app.getHttpServer())
      .post(`${base}/registration/register`)
      .send({
        username: 'api-registration',
        email: form.get('email'),
        password: form.get('password'),
        acceptTerms: true,
      });
    expect(apiDuplicate.status).toBe(409);

    form.set('email', 'invalid-email');
    const invalid = await browser.post(
      `${base}/register?lang=ar`,
      form.toString(),
    );
    expect(invalid.status).toBe(400);
    expect(invalid.text).toContain('أدخل عنوان بريد إلكتروني صالح');
  });

  it('does not accept an expired-password change token in another realm', async () => {
    const token = await verification.createToken(
      owner.user.id,
      'change_password',
      600,
    );
    const browser = request.agent(ctx.app.getHttpServer());
    const form = await browser.get(`/realms/${foreign.name}/forgot-password`);
    const result = await browser
      .post(`/realms/${foreign.name}/change-password`)
      .set('Cookie', cookies(form))
      .type('form')
      .send({
        token,
        currentPassword: 'NewThemePassword123!',
        newPassword: 'WrongRealmChange123!',
        confirmPassword: 'WrongRealmChange123!',
        _csrf: csrf(form.text),
      });
    expect(result.status).toBe(302);
    expect(result.headers['location']).toContain('expired');
    expect(
      await verification.peekToken(token, 'change_password', owner.realm.id),
    ).toEqual({ userId: owner.user.id });
  });
});
