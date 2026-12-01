import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import * as OTPAuth from 'otpauth';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { CryptoService } from '../src/crypto/crypto.service.js';

/**
 * An organization with requireMfa on holds its members to a second factor,
 * as the realm's "Require MFA" does, on a realm that does not require it:
 * an un-enrolled member enrols at sign-in, an existing password-only session
 * stops working, the password grant is refused, and the last factor cannot
 * be removed. Users outside the organization, and members of a disabled
 * one, are not affected.
 */
describe('Organization requireMfa (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM = 'e2e-org-mfa';
  const ORG = 'secure-org';
  const REDIRECT_URI = 'http://localhost:3000/callback';
  const ACR_MFA = 'urn:idenplane:acr:mfa';
  const oauthQuery = {
    client_id: 'test-client',
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'openid',
    state: 'xyz',
  };
  const api = () => request(app.getHttpServer());
  const admin = <T extends request.Test>(req: T) =>
    req.set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const signIn = async (browser: Browser) => {
    const page = await browser.get(
      `/realms/${REALM}/login?${new URLSearchParams(oauthQuery).toString()}`,
    );
    expect(page.status).toBe(200);
    return browser.post(`/realms/${REALM}/login`, {
      ...oauthQuery,
      username: 'testuser',
      password: 'TestPassword123!',
      _csrf: csrfFrom(page.text),
    });
  };

  const passwordGrant = () =>
    api()
      .post(`/realms/${REALM}/protocol/openid-connect/token`)
      .type('form')
      .send({
        grant_type: 'password',
        client_id: 'test-client',
        client_secret: 'test-client-secret',
        username: 'testuser',
        password: 'TestPassword123!',
        scope: 'openid',
      });

  const setOrg = (data: Record<string, unknown>) =>
    admin(api().put(`/admin/realms/${REALM}/organizations/${ORG}`))
      .send(data)
      .expect(200);

  const passwordSession = async () => {
    const crypto = app.get(CryptoService);
    const token = crypto.generateSecret(32);
    await ctx.prisma.loginSession.create({
      data: {
        userId: seeded.user.id,
        realmId: seeded.realm.id,
        tokenHash: crypto.sha256(token),
        satisfiedAcr: 'urn:idenplane:acr:password',
        amr: ['pwd'],
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    return token;
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    seeded = await ctx.seedTestRealm(REALM);
    await admin(api().post(`/admin/realms/${REALM}/organizations`))
      .send({ name: 'Secure Org', slug: ORG, requireMfa: true })
      .expect(201);
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  afterEach(async () => {
    await ctx.prisma.loginSession.deleteMany({
      where: { userId: seeded.user.id },
    });
  });

  it('does not affect a user outside the organization', async () => {
    const browser = new Browser(app);
    const res = await signIn(browser);
    expect(res.status).toBe(302);
    expect(res.headers['location']).toContain('code=');
    await passwordGrant().expect(200);
  });

  describe('for a member', () => {
    beforeAll(async () => {
      await admin(
        api().post(`/admin/realms/${REALM}/organizations/${ORG}/members`),
      )
        .send({ userId: seeded.user.id })
        .expect(201);
    });

    it('sends an un-enrolled member to enrol, without an SSO session', async () => {
      const browser = new Browser(app);
      const res = await signIn(browser);
      expect(res.status).toBe(302);
      expect(res.headers['location']).toContain(
        `/realms/${REALM}/account/totp-setup`,
      );
      expect(browser.jar.has('IDENPLANE_MFA_ENROLLMENT')).toBe(true);
      expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
    });

    it('refuses the password grant until a second factor is set up', async () => {
      const res = await passwordGrant().expect(400);
      expect(
        (res.body as { error_description: string }).error_description,
      ).toMatch(/MFA setup required/);
    });

    it('no longer accepts a password-only SSO session made before', async () => {
      const browser = new Browser(app);
      browser.jar.set('IDENPLANE_SESSION', await passwordSession());
      const authorize = await browser.get(
        `/realms/${REALM}/protocol/openid-connect/auth?${new URLSearchParams(oauthQuery).toString()}`,
      );
      expect(authorize.status).toBe(302);
      expect(authorize.headers['location']).not.toContain('code=');
      const account = await browser.get(`/realms/${REALM}/account`);
      expect(account.headers['location']).toBe(`/realms/${REALM}/login`);
    });

    it('a disabled organization requires nothing', async () => {
      await setOrg({ enabled: false });
      try {
        const browser = new Browser(app);
        browser.jar.set('IDENPLANE_SESSION', await passwordSession());
        const account = await browser.get(`/realms/${REALM}/account`);
        expect(account.status).toBe(200);
        await passwordGrant().expect(200);
      } finally {
        await setOrg({ enabled: true });
      }
    });

    it('enrols, signs in at the MFA level, and keeps the factor', async () => {
      const browser = new Browser(app);
      await signIn(browser);
      const setupPage = await browser.get(
        `/realms/${REALM}/account/totp-setup`,
      );
      expect(setupPage.status).toBe(200);
      const secret = /<code[^>]*>([A-Z2-7]+)<\/code>/.exec(setupPage.text)?.[1];
      expect(secret).toBeTruthy();
      const totp = new OTPAuth.TOTP({
        secret: OTPAuth.Secret.fromBase32(secret as string),
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
      });
      const activated = await browser.post(
        `/realms/${REALM}/account/totp-setup`,
        { code: totp.generate(), _csrf: csrfFrom(setupPage.text) },
      );
      const done = await browser.post(
        `/realms/${REALM}/mfa-enrollment/continue`,
        { _csrf: csrfFrom(activated.text) },
      );
      expect(done.status).toBe(302);
      const code = new URL(done.headers['location'] as string).searchParams.get(
        'code',
      );
      expect(code).toBeTruthy();
      const tokens = await api()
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
      const idToken = JSON.parse(
        Buffer.from(
          (tokens.body as { id_token: string }).id_token.split('.')[1],
          'base64url',
        ).toString(),
      ) as Record<string, unknown>;
      expect(idToken['acr']).toBe(ACR_MFA);

      // The next sign-in asks for the code.
      const again = await signIn(new Browser(app));
      expect(again.headers['location']).toBe(`/realms/${REALM}/totp`);

      // The member may not remove the only second factor.
      const account = await browser.get(`/realms/${REALM}/account`);
      expect(account.status).toBe(200);
      const disable = await browser.post(
        `/realms/${REALM}/account/totp-disable`,
        {
          currentPassword: 'TestPassword123!',
          _csrf: csrfFrom(account.text),
        },
      );
      expect(disable.headers['location']).toContain('error=');
      await expect(
        ctx.prisma.userCredential.count({
          where: { userId: seeded.user.id, type: 'totp', verified: true },
        }),
      ).resolves.toBe(1);
    });
  });
});
