import * as OTPAuth from 'otpauth';
import { MfaService } from '../src/mfa/mfa.service.js';
import { createTestApp, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import {
  ACR,
  PASSWORD,
  REDIRECT_URI,
  authorizeUrl,
  codeFrom,
  createClient,
  createUser,
  enrolTotp,
  idTokenClaims,
} from './helpers/auth-flow';

describe('Hosted MFA step-up (e2e)', () => {
  const realm = 'e2e-mfa-step-up';
  const base = `/realms/${realm}`;
  const setup = `${base}/account/totp-setup`;
  const client = 'requires-mfa';
  const mandatory = authorizeUrl(realm, {
    client_id: client,
    state: 'pending & state',
    nonce: 'step-up-nonce',
  });
  let ctx: TestContext;
  let realmId: string;
  let sequence = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    useThemeViews(ctx.app);
    realmId = (await ctx.seedTestRealm(realm)).realm.id;
    await createClient(ctx.prisma, realmId, client, { requiredAcr: ACR.mfa });
  }, 30_000);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { id: realmId } });
    await ctx.cleanup();
  });

  async function passwordSession() {
    const user = await createUser(ctx.prisma, realmId, `sso-${++sequence}`);
    const browser = new Browser(ctx.app);
    const auth = await browser.get(authorizeUrl(realm));
    const page = await browser.get(auth.headers.location as string);
    const login = await browser.post(`${base}/login`, {
      ...Object.fromEntries(
        new URL(authorizeUrl(realm), REDIRECT_URI).searchParams,
      ),
      username: user.username,
      password: PASSWORD,
      _csrf: csrfFrom(page.text),
    });
    codeFrom(login.headers.location);
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(true);
    return { browser, user };
  }

  async function activate(browser: Browser) {
    const start = await browser.get(mandatory);
    expect(start.headers.location).toContain(setup);
    const page = await browser.get(start.headers.location as string);
    expect(page.status).toBe(200);
    const secret = /<code[^>]*>([A-Z2-7]+)<\/code>/.exec(page.text)?.[1];
    expect(secret).toBeTruthy();
    const totp = new OTPAuth.TOTP({
      secret: OTPAuth.Secret.fromBase32(secret as string),
    });
    const activated = await browser.post(setup, {
      code: totp.generate(),
      _csrf: csrfFrom(page.text),
    });
    expect(activated.text).toContain(`${base}/mfa-enrollment/continue`);
    return { _csrf: csrfFrom(activated.text) };
  }

  function expectUnmet(location: string) {
    const url = new URL(location);
    expect(url.origin + url.pathname).toBe(REDIRECT_URI);
    expect(url.searchParams.get('state')).toBe('pending & state');
    expect(url.searchParams.get('error')).toBe(
      'unmet_authentication_requirements',
    );
    expect(url.searchParams.has('code')).toBe(false);
  }

  it('cancels once with the original state and lets a fresh authorization finish', async () => {
    const { browser } = await passwordSession();
    const state = 'cancel + & state';
    const start = await browser.get(
      authorizeUrl(realm, { client_id: client, state }),
    );
    expect(start.headers.location).toContain(setup);
    const page = await browser.get(start.headers.location as string);
    const cancel = `${base}/mfa-enrollment/cancel`;
    expect(page.text).toContain(`<form method="POST" action="${cancel}">`);
    const cookie = 'IDENPLANE_MFA_ENROLLMENT';
    const token = browser.jar.get(cookie) as string;
    const mfa = ctx.app.get(MfaService);
    const invalid = await browser.post(cancel, {});
    expect(invalid.status).toBe(303);
    expect(invalid.headers.location).toContain(setup);
    expect(await mfa.getMfaEnrollment(token)).not.toBeNull();

    const retry = await browser.get(invalid.headers.location as string);
    const form = { _csrf: csrfFrom(retry.text) };
    const cancelled = await browser.post(
      `${cancel}?redirect_uri=https://invalid.example&state=changed`,
      form,
    );
    const url = new URL(cancelled.headers.location as string);
    expect(url.origin + url.pathname).toBe(REDIRECT_URI);
    expect(url.searchParams.get('error')).toBe('access_denied');
    expect(url.searchParams.get('error_description')).toBeTruthy();
    expect(url.searchParams.get('state')).toBe(state);
    expect(url.searchParams.has('code')).toBe(false);
    expect(browser.jar.has(cookie)).toBe(false);
    expect(await mfa.getMfaEnrollment(token)).toBeNull();

    browser.jar.set(cookie, token);
    const replay = await browser.post(`${base}/mfa-enrollment/continue`, form);
    expect(replay.headers.location).toContain(`${base}/login?error=`);
    const done = await browser.post(
      `${base}/mfa-enrollment/continue`,
      await activate(browser),
    );
    codeFrom(done.headers.location, 'pending & state');
  });

  it('enrols, resumes the pending client and caches MFA on the original session', async () => {
    const { browser } = await passwordSession();
    const original = browser.jar.get('IDENPLANE_SESSION');
    const form = await activate(browser);
    const done = await browser.post(`${base}/mfa-enrollment/continue`, form);
    const code = codeFrom(done.headers.location, 'pending & state');
    const claims = await idTokenClaims(ctx.app, realm, code, client);
    expect(claims).toMatchObject({
      acr: ACR.mfa,
      amr: ['pwd', 'otp'],
      nonce: 'step-up-nonce',
    });
    expect(browser.jar.get('IDENPLANE_SESSION')).toBe(original);
    expect(browser.jar.has('IDENPLANE_MFA_ENROLLMENT')).toBe(false);
    const silent = await browser.get(`${mandatory}&prompt=none`);
    codeFrom(silent.headers.location, 'pending & state');
  });

  it('does not revive the session after logout during enrolment', async () => {
    const { browser, user } = await passwordSession();
    const form = await activate(browser);
    await ctx.prisma.loginSession.deleteMany({ where: { userId: user.id } });
    const done = await browser.post(`${base}/mfa-enrollment/continue`, form);
    expectUnmet(done.headers.location as string);
    expect(
      await ctx.prisma.loginSession.count({ where: { userId: user.id } }),
    ).toBe(0);
  });

  it('preserves consent and MFA when an enrolled user answers the hosted challenge', async () => {
    const { browser, user } = await passwordSession();
    const totp = await enrolTotp(
      ctx.app,
      ctx.prisma,
      user.id,
      realm,
      user.username,
    );
    const challenge = await browser.get(`${mandatory}&prompt=consent`);
    expect(challenge.headers.location).toBe(`${base}/totp`);
    const page = await browser.get(`${base}/totp`);
    const verified = await browser.post(`${base}/totp`, {
      code: await totp.code(),
      _csrf: csrfFrom(page.text),
    });
    expect(verified.headers.location).toContain(`${base}/consent?req=`);
    const consent = await browser.get(verified.headers.location as string);
    const requestId = /name="auth_req_id" value="([^"]+)"/.exec(
      consent.text,
    )?.[1];
    expect(requestId).toBeTruthy();
    const done = await browser.post(`${base}/consent`, {
      auth_req_id: requestId as string,
      action: 'grant',
      _csrf: csrfFrom(consent.text),
    });
    const code = codeFrom(done.headers.location, 'pending & state');
    expect(await idTokenClaims(ctx.app, realm, code, client)).toMatchObject({
      acr: ACR.mfa,
      amr: ['pwd', 'otp'],
    });
  });

  it('keeps acr_values voluntary without a factor and honours prompt=none for mandatory MFA', async () => {
    const { browser } = await passwordSession();
    const optional = await browser.get(
      authorizeUrl(realm, { acr_values: ACR.mfa }),
    );
    const code = codeFrom(optional.headers.location);
    expect(await idTokenClaims(ctx.app, realm, code)).toMatchObject({
      acr: ACR.password,
      amr: ['pwd'],
    });
    const silent = await browser.get(`${mandatory}&prompt=none`);
    expect(
      new URL(silent.headers.location as string).searchParams.get('error'),
    ).toBe('interaction_required');
    expect(browser.jar.has('IDENPLANE_MFA_ENROLLMENT')).toBe(false);
  });

  it('returns an OIDC error if setup is unavailable', async () => {
    const { browser } = await passwordSession();
    const start = await browser.get(mandatory);
    jest
      .spyOn(ctx.app.get(MfaService), 'setupTotp')
      .mockRejectedValueOnce(new Error('unavailable'));
    const failure = await browser.get(start.headers.location as string);
    expectUnmet(failure.headers.location as string);
  });

  it('renders a hosted error if the callback is removed while MFA is pending', async () => {
    const { browser } = await passwordSession();
    const temporary = await createClient(
      ctx.prisma,
      realmId,
      'changed-callback',
      {
        requiredAcr: ACR.mfa,
      },
    );
    const start = await browser.get(
      authorizeUrl(realm, { client_id: temporary.clientId }),
    );
    expect(start.headers.location).toContain(setup);
    await ctx.prisma.client.update({
      where: { id: temporary.id },
      data: { redirectUris: [] },
    });
    jest
      .spyOn(ctx.app.get(MfaService), 'setupTotp')
      .mockRejectedValueOnce(new Error('unavailable'));
    const failure = await browser.get(start.headers.location as string);
    expect(failure.status).toBe(400);
    expect(failure.headers.location).toBeUndefined();
    expect(failure.text).toContain(`href="${base}/login"`);
  });

  it('sends an untrusted continuation to the realm login page with the reason', async () => {
    const browser = new Browser(ctx.app);
    const response = await browser.get(
      `${base}/step-up/challenge?client_id=${client}&acr=${ACR.mfa}&lang=fr&continue=https://invalid.example`,
    );
    expect(response.status).toBe(302);
    expect(response.headers.location).toMatch(
      new RegExp(`^${base}/login\\?error=`),
    );
  });
});
