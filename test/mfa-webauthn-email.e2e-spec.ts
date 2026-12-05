import type { INestApplication } from '@nestjs/common';
import * as argon2 from 'argon2';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import {
  SoftAuthenticator,
  expectedOrigin,
  type CreationOptions,
  type RequestOptions,
} from './helpers/soft-authenticator';
import { EmailService } from '../src/email/email.service.js';
import { BruteForceService } from '../src/brute-force/brute-force.service.js';
import { MfaService } from '../src/mfa/mfa.service.js';

/**
 * Passkeys and security keys, and email codes, as the second factor after a
 * password: enrolment in the account console, the second-factor page of the
 * default sign-in, step-up, required MFA, the lockout and the audit events.
 */
describe('Security keys and email codes as second factors (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let authenticator: SoftAuthenticator;
  const mail: { to: string; html: string }[] = [];

  const REALM = 'e2e-mfa-webauthn-email';
  const RP_ID = 'localhost';
  const PASSWORD = 'TestPassword123!';
  const REDIRECT_URI = 'http://localhost:3000/callback';
  const ACR_MFA = 'urn:idenplane:acr:mfa';
  const oauthQuery = {
    client_id: 'test-client',
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'openid',
    state: 'xyz',
  };

  const lastCode = () => {
    const html = mail[mail.length - 1]?.html ?? '';
    const match = /letter-spacing:0\.3rem;">(\d+)</.exec(html);
    expect(match).not.toBeNull();
    return (match as RegExpExecArray)[1];
  };
  const wrongCode = (code: string) => (code === '000000' ? '111111' : '000000');

  const codeFrom = (location: string) => {
    const url = new URL(location);
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT_URI);
    return url.searchParams.get('code') as string;
  };

  const idTokenClaims = async (code: string) => {
    const res = await request(app.getHttpServer())
      .post(`/realms/${REALM}/protocol/openid-connect/token`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: 'test-client',
        client_secret: 'test-client-secret',
      })
      .expect(200);
    const payload = (res.body as { id_token: string }).id_token.split('.')[1];
    return JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<
      string,
      unknown
    >;
  };

  /** Username and password on the sign-in page of an authorization request. */
  const signIn = async (browser: Browser) => {
    const page = await browser.get(
      `/realms/${REALM}/login?${new URLSearchParams(oauthQuery).toString()}`,
    );
    expect(page.status).toBe(200);
    return browser.post(`/realms/${REALM}/login`, {
      ...oauthQuery,
      username: 'testuser',
      password: PASSWORD,
      _csrf: csrfFrom(page.text),
    });
  };

  /** Login events are written in the background: wait for one. */
  const eventOf = async (type: string, since: Date) => {
    for (let i = 0; i < 50; i++) {
      const found = await ctx.prisma.loginEvent.findFirst({
        where: { realmId: seeded.realm.id, type, createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
      });
      if (found) return found;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`no ${type} event`);
  };

  const setRealm = (data: Record<string, unknown>) =>
    ctx.prisma.realm.update({ where: { id: seeded.realm.id }, data });

  let signedIn: Browser;

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    seeded = await ctx.seedTestRealm(REALM);
    await setRealm({
      webAuthnEnabled: true,
      webAuthnMfaEnabled: true,
      emailMfaEnabled: true,
      eventsEnabled: true,
    });
    authenticator = new SoftAuthenticator(RP_ID, expectedOrigin(RP_ID));
  }, 30_000);

  beforeEach(async () => {
    const email = app.get(EmailService);
    jest.spyOn(email, 'isConfigured').mockResolvedValue(true);
    jest
      .spyOn(email, 'sendEmail')
      .mockImplementation(async (_realm, to, _subject, html) => {
        mail.push({ to, html });
      });
    // Sign-ins are capped at 5 MFA challenges per user per 5 minutes.
    await ctx.prisma.pendingAction.deleteMany({
      where: { type: 'mfa_challenge' },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  describe('email codes', () => {
    it('are turned on in the account console with the password and an emailed code', async () => {
      const since = new Date();
      const browser = new Browser(app);
      const page = await browser.get(`/realms/${REALM}/login`);
      const login = await browser.post(`/realms/${REALM}/login`, {
        username: 'testuser',
        password: PASSWORD,
        _csrf: csrfFrom(page.text),
      });
      expect(login.headers['location']).toBe(`/realms/${REALM}/account`);

      const account = await browser.get(`/realms/${REALM}/account`);
      expect(account.text).toContain(
        `href="/realms/${REALM}/account/email-otp-setup"`,
      );

      const setup = await browser.get(
        `/realms/${REALM}/account/email-otp-setup`,
      );
      expect(setup.status).toBe(200);
      expect(setup.text).toContain('name="currentPassword"');

      const badPassword = await browser.post(
        `/realms/${REALM}/account/email-otp-setup/send`,
        { currentPassword: 'wrong', _csrf: csrfFrom(setup.text) },
      );
      expect(badPassword.headers['location']).toContain('error=');
      expect(mail).toHaveLength(0);

      const send = await browser.post(
        `/realms/${REALM}/account/email-otp-setup/send`,
        { currentPassword: PASSWORD, _csrf: csrfFrom(setup.text) },
      );
      expect(send.headers['location']).toContain('email-otp-setup?info=');
      expect(mail[mail.length - 1].to).toBe('testuser@example.com');

      const codePage = await browser.get(
        `/realms/${REALM}/account/email-otp-setup`,
      );
      expect(codePage.text).toContain('email-otp-setup/verify');
      const wrong = await browser.post(
        `/realms/${REALM}/account/email-otp-setup/verify`,
        { code: wrongCode(lastCode()), _csrf: csrfFrom(codePage.text) },
      );
      expect(wrong.headers['location']).toContain('error=');
      await expect(
        ctx.prisma.userCredential.count({
          where: { userId: seeded.user.id, type: 'email' },
        }),
      ).resolves.toBe(0);

      const activated = await browser.post(
        `/realms/${REALM}/account/email-otp-setup/verify`,
        { code: lastCode(), _csrf: csrfFrom(codePage.text) },
      );
      expect(activated.status).toBe(201);
      await expect(
        ctx.prisma.userCredential.count({
          where: { userId: seeded.user.id, type: 'email', verified: true },
        }),
      ).resolves.toBe(1);
      // Recovery codes come with the first factor.
      await expect(
        ctx.prisma.recoveryCode.count({ where: { userId: seeded.user.id } }),
      ).resolves.toBe(10);
      const event = await eventOf('UPDATE_CREDENTIAL', since);
      expect(event.details).toEqual({ credentialType: 'email' });
      // Only keyed hashes of the codes were stored.
      const rows = await ctx.prisma.otpAttempt.findMany({
        where: { userId: seeded.user.id },
      });
      for (const row of rows) {
        expect(JSON.stringify(row)).not.toContain(lastCode());
      }
      signedIn = browser;
    });

    it('answer the second-factor page: a wrong code counts, the emailed code signs in (amr otp)', async () => {
      const failures = jest.spyOn(
        app.get(BruteForceService),
        'recordTotpFailure',
      );
      const browser = new Browser(app);
      const res = await signIn(browser);
      expect(res.headers['location']).toBe(`/realms/${REALM}/totp`);

      const page = await browser.get(`/realms/${REALM}/totp`);
      expect(page.text).toContain('name="emailCode"');
      expect(page.text).not.toContain('name="code"');
      const sent = await browser.post(`/realms/${REALM}/totp/email`, {
        _csrf: csrfFrom(page.text),
      });
      expect(sent.headers['location']).toContain('method=email&info=');

      const codePage = await browser.get(`/realms/${REALM}/totp?method=email`);
      const wrong = await browser.post(`/realms/${REALM}/totp`, {
        emailCode: wrongCode(lastCode()),
        _csrf: csrfFrom(codePage.text),
      });
      expect(wrong.headers['location']).toContain('method=email');
      expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
      expect(failures).toHaveBeenCalledTimes(1);

      const retry = await browser.get(`/realms/${REALM}/totp?method=email`);
      const ok = await browser.post(`/realms/${REALM}/totp`, {
        emailCode: lastCode(),
        _csrf: csrfFrom(retry.text),
      });
      expect(ok.status).toBe(302);
      const claims = await idTokenClaims(
        codeFrom(ok.headers['location'] as string),
      );
      expect(claims['acr']).toBe(ACR_MFA);
      expect(claims['amr']).toEqual(['pwd', 'otp']);
    });

    it('refuse a code that was sent for a different sign-in', async () => {
      const first = new Browser(app);
      await signIn(first);
      const firstPage = await first.get(`/realms/${REALM}/totp`);
      await first.post(`/realms/${REALM}/totp/email`, {
        _csrf: csrfFrom(firstPage.text),
      });
      const codeForFirst = lastCode();

      const second = new Browser(app);
      await signIn(second);
      const page = await second.get(`/realms/${REALM}/totp?method=email`);
      const res = await second.post(`/realms/${REALM}/totp`, {
        emailCode: codeForFirst,
        _csrf: csrfFrom(page.text),
      });
      expect(res.headers['location']).toContain('error=');
      expect(second.jar.has('IDENPLANE_SESSION')).toBe(false);
    });

    it('answer an MFA step-up', async () => {
      await ctx.prisma.stepUpRecord.deleteMany({});
      const challenge = await signedIn.get(
        `/realms/${REALM}/step-up/challenge?acr=${encodeURIComponent(ACR_MFA)}&client_id=test-client`,
      );
      expect(challenge.body).toMatchObject({
        status: 'challenge_required',
        challenge_type: 'email',
        methods: ['email', 'recovery'],
      });
      const mfaToken = challenge.body.mfa_token as string;

      const send = await signedIn.postJson(`/realms/${REALM}/step-up/email`, {
        mfa_token: mfaToken,
      });
      expect(send.status).toBe(201);
      expect(send.body.status).toBe('sent');

      const verify = await signedIn.postJson(
        `/realms/${REALM}/step-up/verify`,
        {
          acr: ACR_MFA,
          client_id: 'test-client',
          mfa_token: mfaToken,
          otp: lastCode(),
          method: 'email',
        },
      );
      expect(verify.status).toBe(201);
      expect(verify.body).toMatchObject({
        status: 'success',
        amr: ['pwd', 'otp'],
      });
    });

    it('are visible to admins', async () => {
      const status = await request(app.getHttpServer())
        .get(`/admin/realms/${REALM}/users/${seeded.user.id}/mfa/status`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY);
      expect(status.status).toBe(200);
      expect(JSON.stringify(status.body)).toContain('email');
    });
  });

  describe('security keys', () => {
    it('are registered from the account session and email codes turned off', async () => {
      const since = new Date();
      const options = await signedIn.postJson(
        `/realms/${REALM}/webauthn/register/options`,
        {},
      );
      expect(options.status).toBe(200);
      const verified = await signedIn.postJson(
        `/realms/${REALM}/webauthn/register/verify`,
        {
          response: authenticator.register(options.body as CreationOptions),
          friendlyName: 'Soft key',
        },
      );
      expect(verified.status).toBe(200);
      expect((await eventOf('UPDATE_CREDENTIAL', since)).details).toEqual({
        credentialType: 'webauthn',
      });

      const account = await signedIn.get(`/realms/${REALM}/account`);
      const off = await signedIn.post(
        `/realms/${REALM}/account/email-otp-disable`,
        { currentPassword: PASSWORD, _csrf: csrfFrom(account.text) },
      );
      expect(off.headers['location']).toContain('/account?success=');
      await expect(
        ctx.prisma.userCredential.count({
          where: { userId: seeded.user.id, type: 'email' },
        }),
      ).resolves.toBe(0);
      expect((await eventOf('REMOVE_CREDENTIAL', since)).details).toEqual({
        credentialType: 'email',
      });
      // The passkey is still a factor: the recovery codes stay.
      await expect(
        ctx.prisma.recoveryCode.count({ where: { userId: seeded.user.id } }),
      ).resolves.toBe(10);
    });

    it('answer the second-factor page with the user’s own key (amr hwk)', async () => {
      const since = new Date();
      const browser = new Browser(app);
      const res = await signIn(browser);
      expect(res.headers['location']).toBe(`/realms/${REALM}/totp`);

      const page = await browser.get(`/realms/${REALM}/totp`);
      expect(page.text).toContain(
        `data-options-url="/realms/${REALM}/totp/webauthn/options"`,
      );
      const options = await browser.postJson(
        `/realms/${REALM}/totp/webauthn/options`,
        { _csrf: csrfFrom(page.text) },
      );
      expect(options.status).toBe(201);
      const requestOptions = options.body as RequestOptions & {
        allowCredentials?: { id: string }[];
      };
      expect(requestOptions.allowCredentials?.map((c) => c.id)).toEqual([
        authenticator.id,
      ]);
      expect((await eventOf('MFA_CHALLENGE', since)).details).toEqual({
        method: 'webauthn',
      });

      const ok = await browser.post(`/realms/${REALM}/totp`, {
        webauthnResponse: JSON.stringify(authenticator.assert(requestOptions)),
        _csrf: csrfFrom(page.text),
      });
      expect(ok.status).toBe(302);
      const claims = await idTokenClaims(
        codeFrom(ok.headers['location'] as string),
      );
      expect(claims['acr']).toBe(ACR_MFA);
      expect(claims['amr']).toEqual(['pwd', 'hwk']);
    });

    it('count an answer that is not an assertion as a failed second factor', async () => {
      const failures = jest.spyOn(
        app.get(BruteForceService),
        'recordTotpFailure',
      );
      const browser = new Browser(app);
      await signIn(browser);
      const page = await browser.get(`/realms/${REALM}/totp`);
      const res = await browser.post(`/realms/${REALM}/totp`, {
        webauthnResponse: '{"id":"x"}',
        _csrf: csrfFrom(page.text),
      });
      expect(res.headers['location']).toContain('error=');
      expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
      expect(failures).toHaveBeenCalledTimes(1);
    });

    it('refuse an assertion for another sign-in’s challenge', async () => {
      const first = new Browser(app);
      await signIn(first);
      const firstPage = await first.get(`/realms/${REALM}/totp`);
      const firstOptions = await first.postJson(
        `/realms/${REALM}/totp/webauthn/options`,
        { _csrf: csrfFrom(firstPage.text) },
      );

      const second = new Browser(app);
      await signIn(second);
      const page = await second.get(`/realms/${REALM}/totp`);
      const res = await second.post(`/realms/${REALM}/totp`, {
        webauthnResponse: JSON.stringify(
          authenticator.assert(firstOptions.body as RequestOptions),
        ),
        _csrf: csrfFrom(page.text),
      });
      expect(res.headers['location']).toContain('error=');
      expect(second.jar.has('IDENPLANE_SESSION')).toBe(false);
    });

    it('answer an MFA step-up', async () => {
      await ctx.prisma.stepUpRecord.deleteMany({});
      const challenge = await signedIn.get(
        `/realms/${REALM}/step-up/challenge?acr=${encodeURIComponent(ACR_MFA)}&client_id=test-client`,
      );
      expect(challenge.body).toMatchObject({
        status: 'challenge_required',
        challenge_type: 'webauthn',
        methods: ['webauthn', 'recovery'],
      });
      const verify = await signedIn.postJson(
        `/realms/${REALM}/step-up/verify`,
        {
          acr: ACR_MFA,
          client_id: 'test-client',
          mfa_token: challenge.body.mfa_token as string,
          method: 'webauthn',
          ...authenticator.assert(
            challenge.body.webauthn_options as RequestOptions,
          ),
        },
      );
      expect(verify.status).toBe(201);
      expect(verify.body).toMatchObject({
        status: 'success',
        acr: ACR_MFA,
        amr: ['pwd', 'hwk'],
      });
    });

    it('satisfy required MFA, and the last one stays while MFA is required', async () => {
      await setRealm({ mfaRequired: true });
      try {
        const browser = new Browser(app);
        const res = await signIn(browser);
        // No authenticator-app enrolment forced on a security-key user.
        expect(res.headers['location']).toBe(`/realms/${REALM}/totp`);

        const removal = await request(app.getHttpServer())
          .delete(
            `/realms/${REALM}/account/webauthn/credentials/${encodeURIComponent(authenticator.id)}`,
          )
          .set(
            'Cookie',
            `IDENPLANE_SESSION=${signedIn.jar.get('IDENPLANE_SESSION')}`,
          );
        expect(removal.status).toBe(400);
        await expect(
          ctx.prisma.webAuthnCredential.count({
            where: { userId: seeded.user.id },
          }),
        ).resolves.toBe(1);
      } finally {
        await setRealm({ mfaRequired: false });
      }
    });

    it('do not count as a second factor in a realm that has not turned it on', async () => {
      await setRealm({ webAuthnMfaEnabled: false });
      try {
        const browser = new Browser(app);
        const res = await signIn(browser);
        const claims = await idTokenClaims(
          codeFrom(res.headers['location'] as string),
        );
        expect(claims['amr']).toEqual(['pwd']);
      } finally {
        await setRealm({ webAuthnMfaEnabled: true });
      }
    });

    it.each(['idenplane', 'midnight'])(
      'are listed with their second-factor note in the %s account page, under the CSP nonce',
      async (theme) => {
        await setRealm({ accountTheme: theme });
        try {
          const stored = await ctx.prisma.webAuthnCredential.findFirstOrThrow({
            where: { userId: seeded.user.id },
          });
          const account = await signedIn.get(`/realms/${REALM}/account`);
          expect(account.status).toBe(200);
          expect(account.text).toContain('id="passkeys-section"');
          expect(account.text).toContain('Soft key');
          expect(account.text).toContain(`data-credential-id="${stored.id}"`);
          expect(account.text).toContain('id="register-passkey-btn"');
          expect(account.text).toContain(
            'Your passkeys and security keys also work as a second step after your password.',
          );
          // The page's script calls the same registration endpoints.
          expect(account.text).toContain('/webauthn/register/options');
          expect(account.text).toContain('/account/webauthn/credentials/');
          expect(account.text).not.toMatch(/<script(?![^>]*nonce=)/);
        } finally {
          await setRealm({ accountTheme: 'idenplane' });
        }
      },
    );
  });

  describe('required-MFA enrolment with a security key', () => {
    const USERNAME = 'keyenrol';
    let userId: string;
    let key: SoftAuthenticator;

    /** Password sign-in of the enrolling user, paused for enrolment. */
    const signInEnrolling = async (browser: Browser) => {
      const page = await browser.get(
        `/realms/${REALM}/login?${new URLSearchParams(oauthQuery).toString()}`,
      );
      const res = await browser.post(`/realms/${REALM}/login`, {
        ...oauthQuery,
        username: USERNAME,
        password: PASSWORD,
        _csrf: csrfFrom(page.text),
      });
      expect(res.headers['location']).toContain(
        `/realms/${REALM}/account/totp-setup?info=`,
      );
      return res;
    };

    beforeAll(async () => {
      const user = await ctx.prisma.user.create({
        data: {
          realmId: seeded.realm.id,
          username: USERNAME,
          email: 'keyenrol@example.com',
          emailVerified: true,
          enabled: true,
          passwordHash: await argon2.hash(PASSWORD),
        },
      });
      userId = user.id;
      key = new SoftAuthenticator(RP_ID, expectedOrigin(RP_ID));
      await setRealm({ mfaRequired: true });
    });

    afterAll(async () => {
      await setRealm({ mfaRequired: false });
    });

    it('is offered on the enrolment page, bound to that sign-in, and finishes it at MFA (amr hwk)', async () => {
      const since = new Date();
      const browser = new Browser(app);
      await signInEnrolling(browser);

      const totpSetup = await browser.get(
        `/realms/${REALM}/account/totp-setup`,
      );
      expect(totpSetup.text).toContain(
        `href="/realms/${REALM}/account/security-key-setup"`,
      );

      // The midnight theme has the page too.
      await setRealm({ accountTheme: 'midnight' });
      try {
        const midnight = await browser.get(
          `/realms/${REALM}/account/security-key-setup`,
        );
        expect(midnight.text).toContain('id="securityKeySetupBtn"');
        expect(midnight.text).not.toMatch(/<script(?![^>]*nonce=)/);
      } finally {
        await setRealm({ accountTheme: 'idenplane' });
      }

      const page = await browser.get(
        `/realms/${REALM}/account/security-key-setup`,
      );
      expect(page.status).toBe(200);
      expect(page.text).toContain(
        `data-options-url="/realms/${REALM}/account/security-key-setup/options"`,
      );
      // The page's script runs under the CSP nonce.
      expect(page.text).toMatch(/<script nonce="[^"]+">/);

      const options = await browser.postJson(
        `/realms/${REALM}/account/security-key-setup/options`,
        { _csrf: csrfFrom(page.text) },
      );
      expect(options.status).toBe(201);
      expect(options.body.rp.id).toBe(RP_ID);

      // Another sign-in of the same user cannot answer these options.
      const other = new Browser(app);
      await signInEnrolling(other);
      const otherPage = await other.get(
        `/realms/${REALM}/account/security-key-setup`,
      );
      const foreign = await other.post(
        `/realms/${REALM}/account/security-key-setup`,
        {
          webauthnResponse: JSON.stringify(
            new SoftAuthenticator(RP_ID, expectedOrigin(RP_ID)).register(
              options.body as CreationOptions,
            ),
          ),
          _csrf: csrfFrom(otherPage.text),
        },
      );
      expect(foreign.headers['location']).toContain(
        `/realms/${REALM}/account/security-key-setup?error=`,
      );

      const activated = await browser.post(
        `/realms/${REALM}/account/security-key-setup`,
        {
          webauthnResponse: JSON.stringify(
            key.register(options.body as CreationOptions),
          ),
          _csrf: csrfFrom(page.text),
        },
      );
      expect(activated.status).toBe(201);
      expect(activated.text).toContain(
        `action="/realms/${REALM}/mfa-enrollment/continue"`,
      );
      await expect(
        ctx.prisma.webAuthnCredential.count({ where: { userId } }),
      ).resolves.toBe(1);
      await expect(
        ctx.prisma.recoveryCode.count({ where: { userId } }),
      ).resolves.toBe(10);
      const event = await eventOf('UPDATE_CREDENTIAL', since);
      expect(event.userId).toBe(userId);
      expect(event.details).toEqual({ credentialType: 'webauthn' });

      const done = await browser.post(
        `/realms/${REALM}/mfa-enrollment/continue`,
        { _csrf: csrfFrom(activated.text) },
      );
      expect(done.status).toBe(302);
      const claims = await idTokenClaims(
        codeFrom(done.headers['location'] as string),
      );
      expect(claims['acr']).toBe(ACR_MFA);
      expect(claims['amr']).toEqual(['pwd', 'hwk']);
    });

    it('is not offered, and refused, when passkeys do not count as a second factor', async () => {
      await setRealm({ webAuthnMfaEnabled: false });
      try {
        const user = await ctx.prisma.user.create({
          data: {
            realmId: seeded.realm.id,
            username: 'keyenrol2',
            email: 'keyenrol2@example.com',
            emailVerified: true,
            enabled: true,
            passwordHash: await argon2.hash(PASSWORD),
          },
        });
        const browser = new Browser(app);
        const page = await browser.get(
          `/realms/${REALM}/login?${new URLSearchParams(oauthQuery).toString()}`,
        );
        await browser.post(`/realms/${REALM}/login`, {
          ...oauthQuery,
          username: user.username,
          password: PASSWORD,
          _csrf: csrfFrom(page.text),
        });
        const totpSetup = await browser.get(
          `/realms/${REALM}/account/totp-setup`,
        );
        expect(totpSetup.text).not.toContain('security-key-setup');
        const options = await browser.postJson(
          `/realms/${REALM}/account/security-key-setup/options`,
          { _csrf: csrfFrom(totpSetup.text) },
        );
        expect(options.status).toBe(400);
      } finally {
        await setRealm({ webAuthnMfaEnabled: true });
      }
    });
  });

  describe('the token API password grant', () => {
    const tokenUrl = `/realms/${REALM}/protocol/openid-connect/token`;
    const client = {
      client_id: 'test-client',
      client_secret: 'test-client-secret',
    };
    let userId: string;

    const passwordGrant = async () => {
      const res = await request(app.getHttpServer())
        .post(tokenUrl)
        .type('form')
        .send({
          ...client,
          grant_type: 'password',
          username: 'apiemail',
          password: PASSWORD,
          scope: 'openid',
        });
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('mfa_required');
      return res.body as { mfa_token: string; mfa_methods: string[] };
    };
    const sendCode = (mfaToken: string) =>
      request(app.getHttpServer())
        .post(`/realms/${REALM}/protocol/openid-connect/mfa/email`)
        .type('form')
        .send({ ...client, mfa_token: mfaToken });
    const answer = (mfaToken: string, otp: string) =>
      request(app.getHttpServer())
        .post(tokenUrl)
        .type('form')
        .send({
          ...client,
          grant_type: 'mfa_otp',
          mfa_token: mfaToken,
          mfa_method: 'email',
          otp,
        });

    beforeAll(async () => {
      const user = await ctx.prisma.user.create({
        data: {
          realmId: seeded.realm.id,
          username: 'apiemail',
          email: 'apiemail@example.com',
          emailVerified: true,
          enabled: true,
          passwordHash: await argon2.hash(PASSWORD),
        },
      });
      userId = user.id;
      await app.get(MfaService).enableEmail(userId);
    });

    it('answers mfa_required with an emailed code (amr otp); a wrong code counts', async () => {
      const failures = jest.spyOn(
        app.get(BruteForceService),
        'recordTotpFailure',
      );
      const challenge = await passwordGrant();
      expect(challenge.mfa_methods).toEqual(['email', 'recovery']);

      const sent = await sendCode(challenge.mfa_token);
      expect(sent.status).toBe(200);
      expect(sent.body).toMatchObject({ expires_in: expect.any(Number) });
      expect(sent.body.masked_email).not.toContain('apiemail@');
      expect(mail[mail.length - 1].to).toBe('apiemail@example.com');

      const wrong = await answer(challenge.mfa_token, wrongCode(lastCode()));
      expect(wrong.status).toBe(400);
      expect(wrong.body.error).toBe('invalid_grant');
      expect(failures).toHaveBeenCalledTimes(1);

      const ok = await answer(challenge.mfa_token, lastCode());
      expect(ok.status).toBe(200);
      const payload = (ok.body as { id_token: string }).id_token.split('.')[1];
      const claims = JSON.parse(
        Buffer.from(payload, 'base64url').toString(),
      ) as Record<string, unknown>;
      expect(claims['acr']).toBe(ACR_MFA);
      expect(claims['amr']).toEqual(['pwd', 'otp']);
    });

    it('refuses a code sent for another challenge, and an emailed code without mfa_method', async () => {
      const first = await passwordGrant();
      await sendCode(first.mfa_token);
      const codeForFirst = lastCode();

      const second = await passwordGrant();
      const foreign = await answer(second.mfa_token, codeForFirst);
      expect(foreign.body.error).toBe('invalid_grant');

      // Without mfa_method=email the code is tried as an authenticator or
      // recovery code only.
      const plain = await request(app.getHttpServer())
        .post(tokenUrl)
        .type('form')
        .send({
          ...client,
          grant_type: 'mfa_otp',
          mfa_token: first.mfa_token,
          otp: codeForFirst,
        });
      expect(plain.body.error).toBe('invalid_grant');
    });

    it('checks no code while the user is locked out of second factors', async () => {
      const challenge = await passwordGrant();
      await sendCode(challenge.mfa_token);
      jest
        .spyOn(app.get(BruteForceService), 'checkTotpRateLimit')
        .mockResolvedValue({ blocked: true, remainingAttempts: 0 } as never);
      const verify = jest.spyOn(app.get(MfaService), 'verifySecondFactor');
      const res = await answer(challenge.mfa_token, lastCode());
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_grant');
      expect(verify).not.toHaveBeenCalled();
    });

    it('sends no code once the user turned email codes off, nor for an unknown token', async () => {
      const challenge = await passwordGrant();
      await ctx.prisma.userCredential.deleteMany({
        where: { userId, type: 'email' },
      });
      const sent = mail.length;
      const off = await sendCode(challenge.mfa_token);
      expect(off.status).toBe(400);
      expect(off.body.error).toBe('invalid_request');
      const unknown = await sendCode('not-a-token');
      expect(unknown.status).toBe(400);
      expect(unknown.body.error).toBe('invalid_grant');
      expect(mail).toHaveLength(sent);
    });
  });
});
