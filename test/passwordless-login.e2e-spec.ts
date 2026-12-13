import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { forgetCachedRealm } from './helpers/realm-cache';
import {
  REDIRECT_URI,
  codeFrom,
  createUser,
  enrolTotp,
  idTokenClaims,
} from './helpers/auth-flow';
import { EmailService } from '../src/email/email.service.js';
import { PASSWORDLESS_COOKIE } from '../src/login/passwordless-login.service.js';

/**
 * Passwordless sign-in on the standard hosted login page: "Email me a
 * sign-in link" and "Email me a code". Either one ends in the same session
 * pipeline as a password: MFA, lockouts and the disabled check still apply,
 * and nothing tells whether an account exists.
 */
describe('Passwordless sign-in on the login page (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let userSeq = 0;
  const mail: Array<{ to: string; subject: string; html: string }> = [];

  const REALM = 'e2e-passwordless';
  const OAUTH = {
    client_id: 'test-client',
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'openid',
    state: 'xyz',
    nonce: 'n-1',
  };

  const newUser = () =>
    createUser(ctx.prisma, seeded.realm.id, `pwless-${++userSeq}`);

  /**
   * Changes the realm with Prisma, then drops the cached realm: the app
   * learns of the write from a database notification, asynchronously, so
   * the next page could otherwise still be served from the old realm.
   */
  const setRealm = async (data: Record<string, unknown>) => {
    await ctx.prisma.realm.update({ where: { id: seeded.realm.id }, data });
    await forgetCachedRealm(seeded.realm);
  };

  /** The login page of an authorization request. */
  const loginPage = async (browser: Browser) => {
    const page = await browser.get(
      `/realms/${REALM}/login?${new URLSearchParams(OAUTH).toString()}`,
    );
    expect(page.status).toBe(200);
    return page;
  };

  /** The login form's passwordless button, as a browser posts it. */
  const ask = async (
    browser: Browser,
    method: 'link' | 'code',
    username: string,
  ) => {
    const page = await loginPage(browser);
    return browser.post(`/realms/${REALM}/login/passwordless`, {
      ...OAUTH,
      _csrf: csrfFrom(page.text),
      username,
      password: '',
      passwordless: method,
    });
  };

  const mailTo = (to: string) => mail.filter((m) => m.to === to);
  const codeIn = (html: string) => {
    const match = /letter-spacing:0\.3rem;">(\d{6})</.exec(html);
    expect(match).not.toBeNull();
    return (match as RegExpExecArray)[1];
  };
  /** The link of an email, as a path on this server. */
  const linkIn = (html: string) => {
    const decoded = html.replaceAll('&#x3D;', '=').replaceAll('&amp;', '&');
    const match = /href="([^"]+\/login\/passwordless\/link\?token=[^"]+)"/.exec(
      decoded,
    );
    expect(match).not.toBeNull();
    const url = new URL((match as RegExpExecArray)[1]);
    return `${url.pathname}${url.search}`;
  };
  /** Lets the email, sent after the answer, go out. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  /** Asks for a code and returns it and the code page's CSRF token. */
  const toCode = async (browser: Browser, username: string, to: string) => {
    const asked = await ask(browser, 'code', username);
    expect(asked.status).toBe(303);
    expect(asked.headers['location']).toBe(
      `/realms/${REALM}/login/passwordless`,
    );
    await settle();
    const page = await browser.get(`/realms/${REALM}/login/passwordless`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('/login/passwordless/code');
    const sent = mailTo(to);
    expect(sent).toHaveLength(1);
    return { code: codeIn(sent[0].html), csrf: csrfFrom(page.text) };
  };

  const postCode = (browser: Browser, csrf: string, code: string) =>
    browser.post(`/realms/${REALM}/login/passwordless/code`, {
      _csrf: csrf,
      code,
    });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
  }, 30_000);

  beforeEach(async () => {
    mail.length = 0;
    jest
      .spyOn(app.get(EmailService), 'sendEmail')
      .mockImplementation(async (_realm, to, subject, html) => {
        mail.push({ to, subject, html });
      });
    await setRealm({
      // Email is "configured" (an SMTP host); sending is captured above.
      smtpHost: 'smtp.example.test',
      smtpFrom: 'idp@example.test',
      magicLinkEnabled: true,
      emailOtpLoginEnabled: true,
      magicLinkExpirySeconds: 300,
      magicLinkRateLimitPerEmail: 5,
      magicLinkRateLimitWindowSeconds: 900,
      mfaRequired: false,
      bruteForceEnabled: false,
      requireEmailVerification: false,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('offers the buttons only when the realm turns them on', async () => {
    const page = await loginPage(new Browser(app));
    expect(page.text).toContain('name="passwordless" value="link"');
    expect(page.text).toContain('name="passwordless" value="code"');
    expect(page.text).toContain(
      `formaction="/realms/${REALM}/login/passwordless"`,
    );

    await setRealm({ magicLinkEnabled: false, emailOtpLoginEnabled: false });
    const off = await loginPage(new Browser(app));
    expect(off.text).not.toContain('name="passwordless"');
    const user = await newUser();
    const asked = await ask(new Browser(app), 'code', user.username);
    const location = new URL(asked.headers['location'] as string, 'http://x');
    expect(location.pathname).toBe(`/realms/${REALM}/login`);
    expect(location.searchParams.get('error')).toBe(
      'This sign-in method is not available.',
    );
    await settle();
    expect(mail).toHaveLength(0);
  });

  it('link: opening it in another browser shows a confirmation and uses nothing; confirming signs in, once', async () => {
    const user = await newUser();
    const asker = new Browser(app);
    const asked = await ask(asker, 'link', user.email as string);
    expect(asked.status).toBe(303);
    const cookie = asker.raw.get(PASSWORDLESS_COOKIE) ?? '';
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(new RegExp(`Path=/realms/${REALM}`, 'i'));
    await settle();
    const sent = mailTo(user.email as string);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe('Sign in to Idenplane');
    const link = linkIn(sent[0].html);

    const page = await asker.get(`/realms/${REALM}/login/passwordless`);
    expect(page.text).toContain('If an account matches what you entered');

    // A mail scanner or chat preview fetching the link (twice) uses nothing.
    const other = new Browser(app);
    for (let i = 0; i < 2; i++) {
      const preview = await new Browser(app).get(link);
      expect(preview.status).toBe(200);
      expect(preview.headers['referrer-policy']).toBe('no-referrer');
    }
    const confirm = await other.get(link);
    expect(confirm.status).toBe(200);
    expect(confirm.text).toContain('passwordless-link-form');
    const token = new URL(link, 'http://x').searchParams.get('token') as string;

    const done = await other.post(`/realms/${REALM}/login/passwordless/link`, {
      _csrf: csrfFrom(confirm.text),
      token,
    });
    expect(done.status).toBe(302);
    const claims = await idTokenClaims(
      app,
      REALM,
      codeFrom(done.headers['location'] as string),
    );
    expect(claims['sub']).toBe(user.id);
    expect(claims['amr']).toEqual(['email']);
    expect(claims['acr']).toBe('urn:idenplane:acr:password');
    expect(other.jar.has('IDENPLANE_SESSION')).toBe(true);
    const row = await ctx.prisma.magicLinkRequest.findFirst({
      where: { userId: user.id },
    });
    expect(row?.status).toBe('COMPLETED');

    // Used: neither the page nor the confirmation works again.
    const again = await other.get(link);
    expect(again.status).toBe(400);
    const replay = await other.post(
      `/realms/${REALM}/login/passwordless/link`,
      {
        _csrf: csrfFrom(confirm.text),
        token,
      },
    );
    expect(replay.status).toBe(400);
  });

  it('link: the confirmation needs the page’s CSRF token (no GET or cross-site POST uses it)', async () => {
    const user = await newUser();
    await ask(new Browser(app), 'link', user.username);
    await settle();
    const link = linkIn(mailTo(user.email as string)[0].html);
    const token = new URL(link, 'http://x').searchParams.get('token') as string;
    const forgedBrowser = new Browser(app);
    const forged = await forgedBrowser.post(
      `/realms/${REALM}/login/passwordless/link`,
      { token },
    );
    expect(forged.status).toBe(303);
    const retry = await forgedBrowser.get(forged.headers.location as string);
    expect(retry.text).toContain('This page has expired. Please try again.');
    expect(csrfFrom(retry.text)).toBeTruthy();
    // Still usable.
    const browser = new Browser(app);
    const page = await browser.get(link);
    const done = await browser.post(
      `/realms/${REALM}/login/passwordless/link`,
      {
        _csrf: csrfFrom(page.text),
        token,
      },
    );
    expect(done.status).toBe(302);
    codeFrom(done.headers['location'] as string);
  });

  it('link: an expired link signs nobody in', async () => {
    const user = await newUser();
    await ask(new Browser(app), 'link', user.username);
    await settle();
    const link = linkIn(mailTo(user.email as string)[0].html);
    await ctx.prisma.pendingAction.updateMany({
      where: { type: 'passwordless_login', expiresAt: { gt: new Date() } },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const page = await new Browser(app).get(link);
    expect(page.status).toBe(400);
  });

  it('code: a wrong code says so, then the emailed code signs in with amr ["email"]', async () => {
    const user = await newUser();
    const browser = new Browser(app);
    const { code, csrf } = await toCode(
      browser,
      user.username,
      user.email as string,
    );
    expect(mailTo(user.email as string)[0].subject).toBe('Your sign-in code');

    const wrong = await postCode(
      browser,
      csrf,
      code === '000000' ? '111111' : '000000',
    );
    expect(wrong.status).toBe(303);
    const location = new URL(wrong.headers['location'] as string, 'http://x');
    expect(location.pathname).toBe(`/realms/${REALM}/login/passwordless`);
    expect(location.searchParams.get('error')).toBe(
      'Invalid code. 4 attempt(s) remaining.',
    );

    const ok = await postCode(
      browser,
      csrf,
      `${code.slice(0, 3)} ${code.slice(3)}`,
    );
    expect(ok.status).toBe(302);
    const claims = await idTokenClaims(
      app,
      REALM,
      codeFrom(ok.headers['location'] as string),
    );
    expect(claims['sub']).toBe(user.id);
    expect(claims['amr']).toEqual(['email']);
    expect(browser.jar.has(PASSWORDLESS_COOKIE)).toBe(false);

    // Reused: the sign-in is over.
    const reused = await postCode(browser, csrf, code);
    expect(
      new URL(
        reused.headers['location'] as string,
        'http://x',
      ).searchParams.get('error'),
    ).toBe('Your sign-in expired. Please sign in again.');
  });

  it('code: five wrong codes end the sign-in, and the right one no longer works', async () => {
    const user = await newUser();
    const browser = new Browser(app);
    const { code, csrf } = await toCode(
      browser,
      user.username,
      user.email as string,
    );
    const wrong = code === '000000' ? '111111' : '000000';
    let last;
    for (let i = 0; i < 5; i++) last = await postCode(browser, csrf, wrong);
    const location = new URL(last!.headers['location'] as string, 'http://x');
    expect(location.pathname).toBe(`/realms/${REALM}/login`);
    expect(location.searchParams.get('error')).toBe(
      'Too many incorrect codes. Please sign in again.',
    );
    expect(location.searchParams.get('client_id')).toBe('test-client');
    const late = await postCode(browser, csrf, code);
    expect(late.headers['location']).not.toContain('code=');
  });

  it('code: an expired code is refused', async () => {
    const user = await newUser();
    const browser = new Browser(app);
    const { code, csrf } = await toCode(
      browser,
      user.username,
      user.email as string,
    );
    await ctx.prisma.pendingAction.updateMany({
      where: { type: 'passwordless_login', expiresAt: { gt: new Date() } },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const res = await postCode(browser, csrf, code);
    expect(
      new URL(res.headers['location'] as string, 'http://x').searchParams.get(
        'error',
      ),
    ).toBe('The code has expired. Please request a new one.');
  });

  it('code: only works in the browser that asked for it', async () => {
    const user = await newUser();
    const { code } = await toCode(
      new Browser(app),
      user.username,
      user.email as string,
    );
    const thief = new Browser(app);
    const page = await loginPage(thief);
    const res = await postCode(thief, csrfFrom(page.text), code);
    expect(res.headers['location']).not.toContain('code=');
  });

  it('MFA is still required: an enrolled user gets the TOTP challenge, then amr ["email","otp"]', async () => {
    const user = await newUser();
    const totp = await enrolTotp(
      app,
      ctx.prisma,
      user.id,
      REALM,
      user.username,
    );
    const browser = new Browser(app);
    const { code, csrf } = await toCode(
      browser,
      user.username,
      user.email as string,
    );
    const res = await postCode(browser, csrf, code);
    expect(res.headers['location']).toBe(`/realms/${REALM}/totp`);
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);

    const totpPage = await browser.get(`/realms/${REALM}/totp`);
    const done = await browser.post(`/realms/${REALM}/totp`, {
      _csrf: csrfFrom(totpPage.text),
      code: await totp.code(),
    });
    const claims = await idTokenClaims(
      app,
      REALM,
      codeFrom(done.headers['location'] as string),
    );
    expect(claims['amr']).toEqual(['email', 'otp']);
    expect(claims['acr']).toBe('urn:idenplane:acr:mfa');
  });

  it('MFA is still required: a realm that requires it sends an unenrolled user to enrol, with no session', async () => {
    await setRealm({ mfaRequired: true });
    const user = await newUser();
    const browser = new Browser(app);
    const { code, csrf } = await toCode(
      browser,
      user.username,
      user.email as string,
    );
    const res = await postCode(browser, csrf, code);
    expect(res.headers['location']).toMatch(
      new RegExp(`^/realms/${REALM}/account/totp-setup`),
    );
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
  });

  it('a disabled account gets no email, and one disabled after the email cannot sign in', async () => {
    const disabled = await newUser();
    await ctx.prisma.user.update({
      where: { id: disabled.id },
      data: { enabled: false },
    });
    const asked = await ask(new Browser(app), 'code', disabled.username);
    expect(asked.headers['location']).toBe(
      `/realms/${REALM}/login/passwordless`,
    );
    await settle();
    expect(mail).toHaveLength(0);

    const user = await newUser();
    const browser = new Browser(app);
    const { code, csrf } = await toCode(
      browser,
      user.username,
      user.email as string,
    );
    await ctx.prisma.user.update({
      where: { id: user.id },
      data: { enabled: false },
    });
    const res = await postCode(browser, csrf, code);
    const location = new URL(res.headers['location'] as string, 'http://x');
    expect(location.pathname).toBe(`/realms/${REALM}/login`);
    expect(location.searchParams.get('error')).toBe('Invalid credentials');
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
  });

  it('a brute-force-locked account cannot sign in by email either', async () => {
    await setRealm({ bruteForceEnabled: true });
    const user = await newUser();
    const browser = new Browser(app);
    const { code, csrf } = await toCode(
      browser,
      user.username,
      user.email as string,
    );
    await ctx.prisma.user.update({
      where: { id: user.id },
      data: { lockedUntil: new Date(Date.now() + 60_000) },
    });
    const res = await postCode(browser, csrf, code);
    expect(
      new URL(res.headers['location'] as string, 'http://x').searchParams.get(
        'error',
      ),
    ).toBe('Account is temporarily locked. Please try again later.');
  });

  it('no enumeration: an unknown address gets the same answer, cookie and page', async () => {
    await setRealm({ requireEmailVerification: true });
    const user = await newUser();
    const known = new Browser(app);
    const unknown = new Browser(app);
    const a = await ask(known, 'code', user.email as string);
    const b = await ask(unknown, 'code', 'nobody-here@example.test');
    expect(b.status).toBe(a.status);
    expect(b.headers['location']).toBe(a.headers['location']);
    // The attributes, without the value and Expires: the two requests can
    // land on different seconds, and Max-Age says the same thing.
    const strip = (cookie: string | undefined) =>
      (cookie ?? '')
        .replace(/^[^=]+=[^;]*/, '')
        .replace(/;\s*Expires=[^;]*/i, '');
    expect(strip(unknown.raw.get(PASSWORDLESS_COOKIE))).toBe(
      strip(known.raw.get(PASSWORDLESS_COOKIE)),
    );
    const pageA = await known.get(`/realms/${REALM}/login/passwordless`);
    const pageB = await unknown.get(`/realms/${REALM}/login/passwordless`);
    const normalize = (html: string) =>
      html
        .replace(/name="_csrf" value="[^"]+"/g, '')
        .replace(/nonce="[^"]+"/g, '');
    expect(normalize(pageB.text)).toBe(normalize(pageA.text));
    expect(pageA.text).not.toContain('/resend-verification');
    await settle();
    expect(mail.map((m) => m.to)).toEqual([user.email]);

    // Any code fails the same way for the unknown address.
    const wrong = await postCode(unknown, csrfFrom(pageB.text), '123456');
    expect(
      new URL(wrong.headers['location'] as string, 'http://x').searchParams.get(
        'error',
      ),
    ).toBe('Invalid code. 4 attempt(s) remaining.');

    // The JSON API answers the same too.
    const api = (email: string) =>
      request(app.getHttpServer())
        .post(`/realms/${REALM}/protocol/openid-connect/magic-link/request`)
        .send({ email, clientId: 'test-client' });
    const apiKnown = await api(user.email as string);
    const apiUnknown = await api('nobody-here@example.test');
    expect(apiKnown.status).toBe(200);
    expect(apiUnknown.body).toEqual(apiKnown.body);
  });

  it('rate limit: over magicLinkRateLimitPerEmail, nothing more is sent and the answer is the same', async () => {
    await setRealm({ magicLinkRateLimitPerEmail: 2 });
    const user = await newUser();
    const answers: Array<string | undefined> = [];
    for (let i = 0; i < 3; i++) {
      const res = await ask(
        new Browser(app),
        i % 2 ? 'link' : 'code',
        user.username,
      );
      answers.push(res.headers['location'] as string | undefined);
    }
    await settle();
    expect(new Set(answers)).toEqual(
      new Set([`/realms/${REALM}/login/passwordless`]),
    );
    expect(mailTo(user.email as string)).toHaveLength(2);
  });

  it('asks for an identifier', async () => {
    const res = await ask(new Browser(app), 'link', '   ');
    expect(
      new URL(res.headers['location'] as string, 'http://x').searchParams.get(
        'error',
      ),
    ).toBe('Enter your email address or username.');
  });

  it('shows the pages in the page language', async () => {
    const user = await newUser();
    const browser = new Browser(app);
    await ask(browser, 'code', user.username);
    const page = await browser.get(
      `/realms/${REALM}/login/passwordless?lang=de`,
    );
    expect(page.text).toContain('Wenn ein Konto zu Ihrer Eingabe passt');
  });
});
