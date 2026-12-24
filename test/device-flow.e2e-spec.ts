import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import {
  ACR,
  PASSWORD,
  createClient,
  createUser,
  enrolTotp,
} from './helpers/auth-flow';

/**
 * The device authorization grant (RFC 8628) end to end: the device asks for
 * a code, the user enters it on the verification page, signs in through the
 * regular hosted login (or reuses their session), confirms on the
 * confirmation screen, and the device gets tokens that say how the user
 * signed in.
 */
describe('Device authorization: verification through the hosted login (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let userSeq = 0;

  const REALM = 'e2e-device-flow';
  const CLIENT = 'tv-app';
  const SECRET = 'test-client-secret';
  const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
  const DEVICE_COOKIE = 'IDENPLANE_DEVICE_REQUEST';
  const SESSION = 'IDENPLANE_SESSION';
  const base = `/realms/${REALM}`;
  const SAML_COOKIE = 'IDENPLANE_SAML_REQUEST';
  const SP_ENTITY = 'https://sp.example.test/metadata';
  const ACS = 'https://sp.example.test/acs';

  /** A service provider's AuthnRequest (HTTP-Redirect binding). */
  const authnRequestUrl = () => {
    const xml = `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_${randomUUID()}" Version="2.0" IssueInstant="${new Date().toISOString()}" AssertionConsumerServiceURL="${ACS}"><saml:Issuer>${SP_ENTITY}</saml:Issuer></samlp:AuthnRequest>`;
    const qs = new URLSearchParams({
      SAMLRequest: Buffer.from(xml).toString('base64'),
    });
    return `${base}/protocol/saml?${qs.toString()}`;
  };

  const newUser = () =>
    createUser(ctx.prisma, seeded.realm.id, `device-user-${++userSeq}`);

  /** What the device does first. */
  const startDevice = async (scope = 'openid profile') => {
    const res = await request(app.getHttpServer())
      .post(`${base}/protocol/openid-connect/auth/device`)
      .type('form')
      .send({ client_id: CLIENT, client_secret: SECRET, scope })
      .expect(200);
    return res.body as { device_code: string; user_code: string };
  };

  /** One poll of the token endpoint, never too early (no slow_down). */
  const poll = async (deviceCode: string, resource?: string) => {
    await ctx.prisma.deviceCode.updateMany({
      where: { deviceCode },
      data: { lastPolledAt: null },
    });
    return request(app.getHttpServer())
      .post(`${base}/protocol/openid-connect/token`)
      .type('form')
      .send({
        grant_type: DEVICE_GRANT,
        device_code: deviceCode,
        client_id: CLIENT,
        client_secret: SECRET,
        resource,
      });
  };

  const claimsOf = (jwt: string) =>
    JSON.parse(
      Buffer.from(jwt.split('.')[1], 'base64url').toString('utf-8'),
    ) as Record<string, unknown>;

  /** Types the code on the verification page. */
  const enterCode = async (browser: Browser, userCode: string) => {
    const page = await browser.get(
      `${base}/device?user_code=${encodeURIComponent(userCode)}`,
    );
    expect(page.status).toBe(200);
    return browser.post(`${base}/device`, {
      user_code: userCode.toLowerCase(),
      _csrf: csrfFrom(page.text),
    });
  };

  const signInWithPassword = async (browser: Browser, username: string) => {
    const page = await browser.get(`${base}/login`);
    expect(page.status).toBe(200);
    return browser.post(`${base}/login`, {
      username,
      password: PASSWORD,
      _csrf: csrfFrom(page.text),
    });
  };

  const decide = async (browser: Browser, action: 'approve' | 'deny') => {
    const screen = await browser.get(`${base}/device/continue`);
    expect(screen.status).toBe(200);
    return browser.post(`${base}/device/continue`, {
      action,
      _csrf: csrfFrom(screen.text),
    });
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
    await createClient(ctx.prisma, seeded.realm.id, CLIENT, {
      name: 'Living Room TV',
      grantTypes: [DEVICE_GRANT],
      redirectUris: [],
      requireConsent: true,
    });
    await ctx.prisma.samlServiceProvider.create({
      data: {
        realmId: seeded.realm.id,
        entityId: SP_ENTITY,
        name: 'Test SP',
        acsUrl: ACS,
        validRedirectUris: [],
      },
    });
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('signs a user without a session in through the login page, then issues tokens once', async () => {
    const user = await newUser();
    const { device_code, user_code } = await startDevice();
    const browser = new Browser(app);

    const entered = await enterCode(browser, user_code);
    expect(entered.status).toBe(303);
    expect(entered.headers['location']).toBe(`${base}/device/continue`);
    // Only an opaque handle is in the browser, never the code.
    const handle = browser.jar.get(DEVICE_COOKIE) as string;
    expect(handle).toBeTruthy();
    expect(handle).not.toContain(user_code);
    expect(browser.raw.get(DEVICE_COOKIE)).toMatch(/HttpOnly/i);
    expect(browser.raw.get(DEVICE_COOKIE)).toMatch(/Secure/i);

    const toLogin = await browser.get(`${base}/device/continue`);
    expect(toLogin.status).toBe(302);
    expect(toLogin.headers['location']).toBe(`${base}/login`);
    expect(toLogin.headers['location']).not.toContain(user_code);

    const login = await signInWithPassword(browser, user.username);
    expect(login.headers['location']).toBe(`${base}/device/continue`);

    const screen = await browser.get(`${base}/device/continue`);
    expect(screen.status).toBe(200);
    expect(screen.text).toContain(user_code);
    expect(screen.text).toContain('Living Room TV');
    expect(screen.text).toContain(user.email as string);

    expect((await poll(device_code)).body.error).toBe('authorization_pending');

    const approved = await browser.post(`${base}/device/continue`, {
      action: 'approve',
      _csrf: csrfFrom(screen.text),
    });
    expect(approved.status).toBe(200);
    expect(approved.text).toContain('Device authorized successfully');
    expect(browser.jar.has(DEVICE_COOKIE)).toBe(false);

    // The approval remembers the consent, as the code flow's screen does.
    const consent = await ctx.prisma.userConsent.findFirst({
      where: { userId: user.id },
    });
    expect(consent?.scopes).toEqual(['openid', 'profile']);

    const tokens = await poll(device_code);
    expect(tokens.status).toBe(200);
    const access = claimsOf(tokens.body.access_token as string);
    expect(access['sub']).toBe(user.id);
    expect(access['acr']).toBe(ACR.password);
    expect(access['amr']).toEqual(['pwd']);
    expect(access['sid']).toBeTruthy();
    const id = claimsOf(tokens.body.id_token as string);
    expect(id['auth_time']).toEqual(expect.any(Number));

    // Single use: neither the device code nor the user code works again.
    expect((await poll(device_code)).status).toBe(400);
    const again = await enterCode(new Browser(app), user_code);
    expect(again.status).toBe(200);
    expect(again.text).toContain('This code is not valid');
  });

  it('reuses an existing session without signing in again', async () => {
    const user = await newUser();
    const browser = new Browser(app);
    const login = await signInWithPassword(browser, user.username);
    expect(login.headers['location']).toBe(`${base}/account`);
    expect(browser.jar.has(SESSION)).toBe(true);

    const { device_code, user_code } = await startDevice('openid');
    await enterCode(browser, user_code);
    const approved = await decide(browser, 'approve');
    expect(approved.status).toBe(200);

    const tokens = await poll(device_code);
    expect(tokens.status).toBe(200);
    expect(claimsOf(tokens.body.access_token as string)['sub']).toBe(user.id);
  });

  it('refuses a resource on an empty device grant and still allows redemption for the device', async () => {
    const resource = 'https://api.example.com';
    await createClient(ctx.prisma, seeded.realm.id, 'device-api', {
      resourceIdentifier: resource,
    });
    const user = await newUser();
    const browser = new Browser(app);
    await signInWithPassword(browser, user.username);
    const { device_code, user_code } = await startDevice('');
    await enterCode(browser, user_code);
    expect((await decide(browser, 'approve')).status).toBe(200);

    const refused = await poll(device_code, resource);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('invalid_scope');
    expect(refused.body).not.toHaveProperty('access_token');
    const retry = await poll(device_code);
    expect(retry.status).toBe(200);
    const token = claimsOf(retry.body.access_token);
    expect(token.aud).toBe(CLIENT);
    expect(token).not.toHaveProperty('scope');
  });

  it('takes a user with TOTP through the second factor, and the tokens say so', async () => {
    const user = await newUser();
    const totp = await enrolTotp(
      app,
      ctx.prisma,
      user.id,
      REALM,
      user.username,
    );
    const { device_code, user_code } = await startDevice();
    const browser = new Browser(app);
    await enterCode(browser, user_code);
    await browser.get(`${base}/device/continue`);

    const login = await signInWithPassword(browser, user.username);
    expect(login.headers['location']).toBe(`${base}/totp`);
    const page = await browser.get(`${base}/totp`);
    const answered = await browser.post(`${base}/totp`, {
      code: await totp.code(),
      _csrf: csrfFrom(page.text),
    });
    expect(answered.headers['location']).toBe(`${base}/device/continue`);

    expect((await decide(browser, 'approve')).status).toBe(200);
    const tokens = await poll(device_code);
    expect(tokens.status).toBe(200);
    const access = claimsOf(tokens.body.access_token as string);
    expect(access['acr']).toBe(ACR.mfa);
    expect(access['amr']).toEqual(expect.arrayContaining(['pwd', 'otp']));
  });

  it('asks a user whose session predates their TOTP to sign in again', async () => {
    const user = await newUser();
    const browser = new Browser(app);
    await signInWithPassword(browser, user.username);
    await enrolTotp(app, ctx.prisma, user.id, REALM, user.username);

    const { user_code } = await startDevice();
    await enterCode(browser, user_code);
    const next = await browser.get(`${base}/device/continue`);
    expect(next.status).toBe(302);
    expect(next.headers['location']).toBe(`${base}/login`);
  });

  it('refuses to deny without a signed-in session', async () => {
    const { device_code, user_code } = await startDevice();
    const browser = new Browser(app);
    const entry = await browser.get(`${base}/device`);
    const entered = await browser.post(`${base}/device`, {
      user_code,
      _csrf: csrfFrom(entry.text),
    });
    expect(entered.status).toBe(303);

    const denied = await browser.post(`${base}/device/continue`, {
      action: 'deny',
      _csrf: csrfFrom(entry.text),
    });
    expect(denied.status).toBe(403);
    expect((await poll(device_code)).body.error).toBe('authorization_pending');
  });

  it('tells the device access_denied when the user denies on the confirmation screen', async () => {
    const user = await newUser();
    const { device_code, user_code } = await startDevice();
    const browser = new Browser(app);
    await signInWithPassword(browser, user.username);
    await enterCode(browser, user_code);

    const denied = await decide(browser, 'deny');
    expect(denied.status).toBe(200);
    expect(denied.text).toContain('Device authorization denied');
    expect((await poll(device_code)).body.error).toBe('access_denied');

    // Decided: the code cannot be entered again.
    const again = await enterCode(browser, user_code);
    expect(again.text).toContain('This code has already been used');
  });

  it('says clearly that a code has expired, in the page language', async () => {
    const { device_code, user_code } = await startDevice();
    await ctx.prisma.deviceCode.updateMany({
      where: { deviceCode: device_code },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const browser = new Browser(app);
    const entered = await enterCode(browser, user_code);
    expect(entered.text).toContain('This code has expired');
    expect(browser.jar.has(DEVICE_COOKIE)).toBe(false);

    const page = await browser.get(`${base}/device`);
    const arabic = await browser.post(`${base}/device`, {
      user_code,
      ui_locales: 'ar',
      _csrf: csrfFrom(page.text),
    });
    expect(arabic.text).toContain('dir="rtl"');
    expect(arabic.text).toContain('انتهت صلاحية هذا الرمز');
  });

  it('no longer accepts a username and password on the verification page', async () => {
    const user = await newUser();
    const { device_code, user_code } = await startDevice();
    const browser = new Browser(app);
    const page = await browser.get(`${base}/device`);
    const res = await browser.post(`${base}/device`, {
      user_code,
      action: 'approve',
      username: user.username,
      password: PASSWORD,
      _csrf: csrfFrom(page.text),
    });
    // The code is accepted, but nobody is signed in or approved by it.
    expect(res.status).toBe(303);
    expect(browser.jar.has(SESSION)).toBe(false);
    expect((await poll(device_code)).body.error).toBe('authorization_pending');
  });

  // A browser holds one sign-in without an OAuth client at a time: the
  // request started last (a device code entered, or a SAML AuthnRequest)
  // is the one the sign-in goes back to.
  it('goes back to the device, not to a SAML request the browser left waiting', async () => {
    const user = await newUser();
    const browser = new Browser(app);
    const sso = await browser.get(authnRequestUrl());
    expect(sso.status).toBe(302);
    expect(browser.jar.has(SAML_COOKIE)).toBe(true);

    const { device_code, user_code } = await startDevice('openid');
    await enterCode(browser, user_code);
    expect(browser.jar.has(SAML_COOKIE)).toBe(false);
    expect(browser.jar.has(DEVICE_COOKIE)).toBe(true);

    const login = await signInWithPassword(browser, user.username);
    expect(login.headers['location']).toBe(`${base}/device/continue`);
    const approved = await decide(browser, 'approve');
    expect(approved.status).toBe(200);
    expect((await poll(device_code)).status).toBe(200);
  });

  it('answers a SAML request started after a device code was entered', async () => {
    const user = await newUser();
    const browser = new Browser(app);
    const { device_code, user_code } = await startDevice('openid');
    await enterCode(browser, user_code);
    expect(browser.jar.has(DEVICE_COOKIE)).toBe(true);

    const sso = await browser.get(authnRequestUrl());
    expect(sso.status).toBe(302);
    expect(browser.jar.has(SAML_COOKIE)).toBe(true);
    expect(browser.jar.has(DEVICE_COOKIE)).toBe(false);

    const login = await signInWithPassword(browser, user.username);
    expect(login.headers['location']).toBe(`${base}/protocol/saml/resume`);
    const resumed = await browser.get(`${base}/protocol/saml/resume`);
    expect(resumed.status).toBe(200);
    expect(resumed.text).toContain(`action="${ACS}"`);
    // The device was never approved.
    expect((await poll(device_code)).body.error).toBe('authorization_pending');
  });
});
