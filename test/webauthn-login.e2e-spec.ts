import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import {
  SoftAuthenticator,
  expectedOrigin,
  type CreationOptions,
  type RequestOptions,
} from './helpers/soft-authenticator';
import { RiskAssessmentService } from '../src/risk-assessment/risk-assessment.service.js';
import { BruteForceService } from '../src/brute-force/brute-force.service.js';

/**
 * A passkey registered through the account endpoints signs in without a
 * username: the challenge is bound to the browser that asked for it, and the
 * sign-in yields an SSO session and a code at the WebAuthn level.
 * Characterizes today's passwordless path before the session issuance is
 * shared with the password sign-in.
 */
describe('WebAuthn passwordless login (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let authenticator: SoftAuthenticator;

  const REALM = 'e2e-webauthn-login';
  const RP_ID = 'localhost';
  const REDIRECT_URI = 'http://localhost:3000/callback';
  const ACR_WEBAUTHN = 'urn:idenplane:acr:webauthn';
  const oauthBody = {
    client_id: 'test-client',
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'openid',
    state: 'xyz',
  };
  const authorizeUrl = `/realms/${REALM}/protocol/openid-connect/auth?${new URLSearchParams(oauthBody).toString()}`;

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

  const codeFrom = (location: string) => {
    const url = new URL(location);
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT_URI);
    expect(url.searchParams.get('state')).toBe('xyz');
    const code = url.searchParams.get('code');
    expect(code).toBeTruthy();
    return code as string;
  };

  /** A usernameless passkey sign-in, as the login page's script does it. */
  const passkeySignIn = async (
    browser: Browser,
    body: Record<string, string> = oauthBody,
  ) => {
    const options = await browser.postJson(
      `/realms/${REALM}/webauthn/authenticate/options`,
      {},
    );
    expect(options.status).toBe(200);
    const requestOptions = options.body as RequestOptions & {
      allowCredentials?: unknown[];
    };
    // Usernameless: the browser offers any passkey for the site.
    expect(requestOptions.allowCredentials ?? []).toHaveLength(0);
    expect(browser.jar.has('IDENPLANE_WEBAUTHN_LOGIN')).toBe(true);

    return browser.postJson(`/realms/${REALM}/webauthn/authenticate/verify`, {
      response: authenticator.assert(requestOptions),
      ...body,
    });
  };

  const setClient = (data: Record<string, unknown>) =>
    ctx.prisma.client.update({ where: { id: seeded.client.id }, data });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    seeded = await ctx.seedTestRealm(REALM);
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { webAuthnEnabled: true },
    });
    authenticator = new SoftAuthenticator(RP_ID, expectedOrigin(RP_ID));
  }, 30_000);

  afterEach(async () => {
    jest.restoreAllMocks();
    await setClient({ requireConsent: false });
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { requireEmailVerification: false, adaptiveAuthEnabled: false },
    });
    await ctx.prisma.user.update({
      where: { id: seeded.user.id },
      data: { emailVerified: true, enabled: true, lockedUntil: null },
    });
  });

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('registers a passkey from a signed-in account session', async () => {
    const browser = new Browser(app);
    const page = await browser.get(`/realms/${REALM}/login`);
    const signedIn = await browser.post(`/realms/${REALM}/login`, {
      username: 'testuser',
      password: 'TestPassword123!',
      _csrf: csrfFrom(page.text),
    });
    expect(signedIn.headers['location']).toBe(`/realms/${REALM}/account`);

    const options = await browser.postJson(
      `/realms/${REALM}/webauthn/register/options`,
      {},
    );
    expect(options.status).toBe(200);

    const verified = await browser.postJson(
      `/realms/${REALM}/webauthn/register/verify`,
      {
        response: authenticator.register(options.body as CreationOptions),
        friendlyName: 'Soft key',
      },
    );
    expect(verified.status).toBe(200);
    expect(verified.body).toMatchObject({
      credentialId: authenticator.id,
      friendlyName: 'Soft key',
    });

    const stored = await ctx.prisma.webAuthnCredential.findUniqueOrThrow({
      where: { credentialId: authenticator.id },
    });
    expect(stored.userId).toBe(seeded.user.id);
  });

  it('signs in without a username and issues a WebAuthn-level code', async () => {
    const browser = new Browser(app);
    const res = await passkeySignIn(browser);

    expect(res.status).toBe(200);
    const { redirectUrl } = res.body as { redirectUrl: string };
    const claims = await idTokenClaims(codeFrom(redirectUrl));
    expect(claims['acr']).toBe(ACR_WEBAUTHN);
    expect(claims['amr']).toEqual(['hwk']);
    expect(claims['sub']).toBe(seeded.user.id);

    // The challenge handle is spent; the SSO session is set.
    expect(browser.jar.has('IDENPLANE_WEBAUTHN_LOGIN')).toBe(false);
    const cookie = browser.raw.get('IDENPLANE_SESSION') as string;
    expect(cookie).toBeTruthy();
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(new RegExp(`Path=/realms/${REALM}(;|$)`));
    expect(cookie).not.toMatch(/Max-Age|Expires/i);

    // Silent SSO from the passkey session keeps the WebAuthn level.
    const silent = await browser.get(authorizeUrl);
    expect(silent.status).toBe(302);
    const silentClaims = await idTokenClaims(
      codeFrom(silent.headers['location'] as string),
    );
    expect(silentClaims['acr']).toBe(ACR_WEBAUTHN);
    expect(silentClaims['amr']).toEqual(['hwk']);
  });

  it('opens the account page when there is no OAuth request', async () => {
    const browser = new Browser(app);
    const res = await passkeySignIn(browser, {});

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ redirectUrl: `/realms/${REALM}/account` });
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(true);
  });

  it('carries the WebAuthn level across the consent screen', async () => {
    await setClient({ requireConsent: true });
    const browser = new Browser(app);
    const res = await passkeySignIn(browser);

    expect(res.status).toBe(200);
    const { redirectUrl } = res.body as { redirectUrl: string };
    expect(redirectUrl).toMatch(new RegExp(`^/realms/${REALM}/consent\\?req=`));

    const consentPage = await browser.get(redirectUrl);
    expect(consentPage.status).toBe(200);
    const reqId = /name="auth_req_id" value="([^"]+)"/.exec(
      consentPage.text,
    )?.[1];
    const granted = await browser.post(`/realms/${REALM}/consent`, {
      _csrf: csrfFrom(consentPage.text),
      auth_req_id: reqId as string,
      action: 'grant',
    });
    expect(granted.status).toBe(302);
    const claims = await idTokenClaims(
      codeFrom(granted.headers['location'] as string),
    );
    expect(claims['acr']).toBe(ACR_WEBAUTHN);
    expect(claims['amr']).toEqual(['hwk']);
  });

  it('refuses an unverified email without creating a session', async () => {
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { requireEmailVerification: true },
    });
    await ctx.prisma.user.update({
      where: { id: seeded.user.id },
      data: { emailVerified: false },
    });
    const browser = new Browser(app);

    const res = await passkeySignIn(browser);

    expect(res.status).toBe(403);
    const retry = new URL(res.body.redirectUrl as string, 'http://x');
    expect(retry.pathname).toBe(`/realms/${REALM}/verify-email`);
    expect(retry.searchParams.get('client_id')).toBe(oauthBody.client_id);
    const page = await browser.get(retry.pathname + retry.search);
    expect(page.text).toContain('Send the email again');
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
  });

  it('refuses a sign-in without this browser’s challenge handle', async () => {
    const browser = new Browser(app);
    const options = await browser.postJson(
      `/realms/${REALM}/webauthn/authenticate/options`,
      {},
    );
    const res = await new Browser(app).postJson(
      `/realms/${REALM}/webauthn/authenticate/verify`,
      {
        response: authenticator.assert(options.body as RequestOptions),
        ...oauthBody,
      },
    );

    expect(res.status).toBe(400);
  });

  // ─── Parity with the password sign-in ──────────────────────────────────

  it('keeps "remember me" for 30 days, as the password form does', async () => {
    const browser = new Browser(app);
    const res = await passkeySignIn(browser, {
      ...oauthBody,
      rememberMe: 'true',
    });

    expect(res.status).toBe(200);
    codeFrom((res.body as { redirectUrl: string }).redirectUrl);
    expect(browser.raw.get('IDENPLANE_SESSION')).toMatch(/Max-Age=2592000/);
  });

  it('honours prompt=consent from the page', async () => {
    const browser = new Browser(app);
    const res = await passkeySignIn(browser, {
      ...oauthBody,
      prompt: 'consent',
    });

    expect((res.body as { redirectUrl: string }).redirectUrl).toMatch(
      new RegExp(`^/realms/${REALM}/consent\\?req=`),
    );
  });

  it('applies the risk gate: a blocked sign-in gets no session', async () => {
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { adaptiveAuthEnabled: true },
    });
    const risk = app.get(RiskAssessmentService);
    jest
      .spyOn(risk, 'assessRisk')
      .mockResolvedValue({ action: 'BLOCK', riskScore: 95 } as never);
    jest
      .spyOn(risk, 'sendBlockedLoginEmail')
      .mockResolvedValue(undefined as never);
    const browser = new Browser(app);

    const res = await passkeySignIn(browser);

    expect(res.status).toBe(200);
    const target = new URL(
      (res.body as { redirectUrl: string }).redirectUrl,
      'http://x',
    );
    expect(target.pathname).toBe(`/realms/${REALM}/login`);
    expect(target.searchParams.get('error')).toMatch(/suspicious activity/);
    expect(target.searchParams.get('client_id')).toBe('test-client');
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
  });

  it('a risk step-up is met by the passkey itself', async () => {
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { adaptiveAuthEnabled: true },
    });
    const risk = app.get(RiskAssessmentService);
    jest
      .spyOn(risk, 'assessRisk')
      .mockResolvedValue({ action: 'STEP_UP', riskScore: 85 } as never);
    jest.spyOn(risk, 'updateUserProfile').mockResolvedValue(undefined as never);

    const res = await passkeySignIn(new Browser(app));

    const claims = await idTokenClaims(
      codeFrom((res.body as { redirectUrl: string }).redirectUrl),
    );
    expect(claims['acr']).toBe(ACR_WEBAUTHN);
  });

  it('the login page script sends prompt, response mode and remember-me with the passkey', async () => {
    const query = new URLSearchParams({
      ...oauthBody,
      prompt: 'consent',
      response_mode: 'form_post',
    });
    const page = await new Browser(app).get(`/realms/${REALM}/login?${query}`);

    expect(page.text).toContain('name="response_mode" value="form_post"');
    const carriedFields =
      /\[([^\]]*'prompt'[^\]]*)\]\.forEach\(function\(name\)/.exec(
        page.text,
      )?.[1];
    expect(carriedFields?.match(/'[^']+'/g)).toEqual(
      expect.arrayContaining(["'prompt'", "'response_mode'"]),
    );
    expect(page.text).toContain("body.rememberMe = 'true'");
  });

  // ─── Passkey autofill (conditional mediation) ───────────────────────────

  it('the login page offers the passkeys in the username field, under the page CSP', async () => {
    const page = await new Browser(app).get(`/realms/${REALM}/login`);

    expect(page.status).toBe(200);
    expect(page.text).toContain('autocomplete="username webauthn"');
    expect(page.text).toContain("mediation: 'conditional'");
    const nonce = /script-src 'self' 'nonce-([^']+)'/.exec(
      page.headers['content-security-policy'] as string,
    )?.[1];
    expect(nonce).toBeTruthy();
    // The attribute is HTML-escaped (`=` as `&#x3D;`); the browser reads
    // the CSP nonce.
    const attr = /<script nonce="([^"]+)" data-passkey-autofill>/.exec(
      page.text,
    )?.[1];
    expect(attr?.replace(/&#x3D;/g, '=')).toBe(nonce);
  });

  it('without passkeys, the login page has no autofill request', async () => {
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { webAuthnEnabled: false },
    });
    try {
      const page = await new Browser(app).get(`/realms/${REALM}/login`);
      expect(page.status).toBe(200);
      expect(page.text).toContain('autocomplete="username"');
      expect(page.text).not.toContain('username webauthn');
      expect(page.text).not.toContain('data-passkey-autofill');
    } finally {
      await ctx.prisma.realm.update({
        where: { id: seeded.realm.id },
        data: { webAuthnEnabled: true },
      });
    }
  });

  it('refuses a disabled account without creating a session', async () => {
    await ctx.prisma.user.update({
      where: { id: seeded.user.id },
      data: { enabled: false },
    });
    const browser = new Browser(app);

    const res = await passkeySignIn(browser);

    expect(res.status).toBe(403);
    expect((res.body as { message: string }).message).toBe(
      'This account is disabled.',
    );
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
  });

  it('refuses a brute-force-locked account, as the password sign-in does, without creating a session', async () => {
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { bruteForceEnabled: true },
    });
    await ctx.prisma.user.update({
      where: { id: seeded.user.id },
      data: { lockedUntil: new Date(Date.now() + 15 * 60_000) },
    });
    const before = await ctx.prisma.webAuthnCredential.findFirst({
      where: { userId: seeded.user.id },
    });
    const browser = new Browser(app);

    const res = await passkeySignIn(browser);

    expect(res.status).toBe(401);
    expect((res.body as { message: string }).message).toBe(
      'Account is temporarily locked. Please try again later.',
    );
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
    // Refused before the sign-in counts as a use of the passkey.
    const after = await ctx.prisma.webAuthnCredential.findFirst({
      where: { userId: seeded.user.id },
    });
    expect(after?.lastUsedAt).toEqual(before?.lastUsedAt);

    // Once the lock is over, the same passkey signs in again.
    await ctx.prisma.user.update({
      where: { id: seeded.user.id },
      data: { lockedUntil: new Date(Date.now() - 1000) },
    });
    const again = await passkeySignIn(new Browser(app));
    expect(again.status).toBe(200);
  });

  it('refuses a sign-in from a blocked IP with the generic answer, before the passkey is checked', async () => {
    jest
      .spyOn(app.get(BruteForceService), 'checkIpLocked')
      .mockResolvedValue({ locked: true });
    const browser = new Browser(app);

    const res = await passkeySignIn(browser);

    expect(res.status).toBe(401);
    expect((res.body as { message: string }).message).toBe(
      'Invalid credentials',
    );
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
  });

  it('refuses an assertion whose userHandle names another account', async () => {
    const browser = new Browser(app);
    const options = await browser.postJson(
      `/realms/${REALM}/webauthn/authenticate/options`,
      {},
    );
    const response = authenticator.assert(options.body as RequestOptions);
    const forged = {
      ...response,
      response: {
        ...response.response,
        userHandle: Buffer.from('someone-else').toString('base64url'),
      },
    };

    const res = await browser.postJson(
      `/realms/${REALM}/webauthn/authenticate/verify`,
      { response: forged, ...oauthBody },
    );

    expect(res.status).toBe(403);
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
    // The challenge was spent: the genuine assertion cannot use it now.
    const retry = await browser.postJson(
      `/realms/${REALM}/webauthn/authenticate/verify`,
      { response: authenticator.assert(options.body as RequestOptions) },
    );
    expect(retry.status).toBe(400);
  });

  it("a newer options request replaces the browser's pending autofill challenge", async () => {
    // The page asks for options for the autofill request, then again when
    // the passkey button is used: only the newest challenge is accepted.
    const browser = new Browser(app);
    const autofill = await browser.postJson(
      `/realms/${REALM}/webauthn/authenticate/options`,
      {},
    );
    const button = await browser.postJson(
      `/realms/${REALM}/webauthn/authenticate/options`,
      {},
    );

    const stale = await browser.postJson(
      `/realms/${REALM}/webauthn/authenticate/verify`,
      {
        response: authenticator.assert(autofill.body as RequestOptions),
        ...oauthBody,
      },
    );
    expect(button.status).toBe(200);
    expect(stale.status).toBe(400);
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);

    // A fresh request (as the page makes after a failure) signs in.
    const res = await passkeySignIn(browser);
    expect(res.status).toBe(200);
  });
});
