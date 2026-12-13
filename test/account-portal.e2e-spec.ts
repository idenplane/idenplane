import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { forgetCachedRealm } from './helpers/realm-cache';
import { EmailService } from '../src/email/email.service.js';
import { CryptoService } from '../src/crypto/crypto.service.js';
import { routeSafeHttpThroughFetch } from './helpers/safe-http-via-fetch';

/**
 * The account console pages for a user's own sessions, applications
 * (consents), email address and linked accounts: each works on the signed-in
 * user only, never on another user's rows, and the changes have their full
 * effect (tokens revoked, a verified address, a link gone).
 */
describe('Account console: sessions, applications, email, linked accounts (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let send: jest.SpyInstance;

  const REALM = 'e2e-account-portal';
  const PASSWORD = 'TestPassword123!';
  const BOB_PASSWORD = 'BobPassword123!';
  let bobId: string;

  const signIn = async (username = 'testuser', password = PASSWORD) => {
    const browser = new Browser(app);
    const page = await browser.get(`/realms/${REALM}/login`);
    expect(page.status).toBe(200);
    const res = await browser.post(`/realms/${REALM}/login`, {
      username,
      password,
      _csrf: csrfFrom(page.text),
    });
    expect(res.status).toBe(302);
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(true);
    return browser;
  };

  /** Opens an account page and posts one of its forms. */
  const submit = async (
    browser: Browser,
    page: string,
    action: string,
    form: Record<string, string>,
  ) => {
    const shown = await browser.get(`/realms/${REALM}/account/${page}`);
    expect(shown.status).toBe(200);
    // A page with nothing to act on has no form: the account page's token
    // is as good (one CSRF cookie per realm).
    const csrf = /name="_csrf"/.test(shown.text)
      ? csrfFrom(shown.text)
      : csrfFrom((await browser.get(`/realms/${REALM}/account`)).text);
    return browser.post(`/realms/${REALM}/account/${action}`, {
      ...form,
      _csrf: csrf,
    });
  };

  /** A browser with an SSO session made for the user directly. */
  const sessionFor = async (userId: string) => {
    const token = `session-of-${userId}`;
    await ctx.prisma.loginSession.create({
      data: {
        userId,
        realmId: seeded.realm.id,
        tokenHash: app.get(CryptoService).sha256(token),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const browser = new Browser(app);
    browser.jar.set('IDENPLANE_SESSION', token);
    return browser;
  };

  const locationOf = (res: { headers: Record<string, unknown> }) =>
    decodeURIComponent(String(res.headers['location'] ?? ''));

  const setRealm = async (data: Record<string, unknown>) => {
    await ctx.prisma.realm.update({ where: { id: seeded.realm.id }, data });
    await forgetCachedRealm(seeded.realm);
  };

  /** An OAuth session of `userId` for the seeded client, with a refresh token. */
  const oauthSession = (userId: string, offline = false) =>
    ctx.prisma.session.create({
      data: {
        userId,
        realmId: seeded.realm.id,
        clientId: 'test-client',
        ipAddress: '198.51.100.20',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) Firefox/133.0',
        expiresAt: new Date(Date.now() + 3_600_000),
        refreshTokens: {
          create: {
            tokenHash: `rt-${userId}-${Math.random()}`,
            clientId: 'test-client',
            isOffline: offline,
            expiresAt: new Date(Date.now() + 3_600_000),
          },
        },
      },
      include: { refreshTokens: true },
    });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    useThemeViews(app);
    seeded = await ctx.seedTestRealm(REALM);
    const crypto = app.get(CryptoService);
    const bob = await ctx.prisma.user.create({
      data: {
        realmId: seeded.realm.id,
        username: 'bob',
        email: 'bob@example.com',
        emailVerified: true,
        enabled: true,
        passwordHash: await crypto.hashPassword(BOB_PASSWORD),
      },
    });
    bobId = bob.id;
    const email = app.get(EmailService);
    jest.spyOn(email, 'isConfigured').mockResolvedValue(true);
    send = jest.spyOn(email, 'sendEmail').mockResolvedValue(undefined);
  }, 30_000);

  afterEach(() => send.mockClear());

  afterAll(async () => {
    await ctx.prisma.realm
      .delete({ where: { name: REALM } })
      .catch(() => undefined);
    await ctx.cleanup();
  });

  it('links every new page from the account page, in both themes', async () => {
    const alice = await signIn();
    for (const theme of ['idenplane', 'midnight']) {
      await setRealm({ accountTheme: theme });
      const home = await alice.get(`/realms/${REALM}/account`);
      expect(home.status).toBe(200);
      for (const page of [
        'sessions',
        'applications',
        'email',
        'linked-accounts',
        'my-applications',
      ]) {
        expect(home.text).toContain(`/realms/${REALM}/account/${page}"`);
        const shown = await alice.get(`/realms/${REALM}/account/${page}`);
        expect([theme, page, shown.status]).toEqual([theme, page, 200]);
        // CSP-safe: the only script is the nonced one.
        expect(shown.text).not.toMatch(/<script(?![^>]*nonce=)/);
      }
    }
    await setRealm({ accountTheme: 'idenplane' });
  });

  it('sends a signed-out browser to sign in and refuses a form without its CSRF token', async () => {
    const stranger = new Browser(app);
    const page = await stranger.get(`/realms/${REALM}/account/sessions`);
    expect(page.status).toBe(302);
    expect(page.headers['location']).toBe(`/realms/${REALM}/login`);

    const alice = await signIn();
    const res = await alice.post(
      `/realms/${REALM}/account/sessions/sign-out-others`,
      {},
    );
    expect(res.status).toBe(303);
    const retry = await alice.get(res.headers.location as string);
    expect(retry.text).toContain('This page has expired. Please try again.');
    expect(csrfFrom(retry.text)).toBeTruthy();
  });

  describe('sessions', () => {
    beforeEach(async () => {
      await ctx.prisma.loginSession.deleteMany({
        where: { realmId: seeded.realm.id },
      });
      await ctx.prisma.session.deleteMany({
        where: { realmId: seeded.realm.id },
      });
    });

    it('lists, and signs out, only the signed-in user’s own sessions', async () => {
      const alice = await signIn();
      const aliceElsewhere = await signIn();
      const bob = await signIn('bob', BOB_PASSWORD);
      const app1 = await oauthSession(seeded.user.id);
      const bobApp = await oauthSession(bobId);

      const mine = await ctx.prisma.loginSession.findMany({
        where: { userId: seeded.user.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(mine).toHaveLength(2);
      const [here, elsewhere] = mine;
      const bobSso = await ctx.prisma.loginSession.findFirstOrThrow({
        where: { userId: bobId },
      });

      const page = await alice.get(`/realms/${REALM}/account/sessions`);
      expect(page.status).toBe(200);
      // This browser is marked, and not offered for sign-out (the account
      // page's Sign out does that); the other one is.
      expect(page.text).not.toContain(here.id);
      expect(page.text).toContain(elsewhere.id);
      expect(page.text).toContain(app1.id);
      expect(page.text).toContain('This device');
      expect(page.text).toContain('Test Client');
      expect(page.text).toContain('198.51.100.20');
      expect(page.text).not.toContain(bobSso.id);
      expect(page.text).not.toContain(bobApp.id);

      // Bob cannot sign Alice out of anything, whichever id he sends.
      for (const [sessionId, type] of [
        [elsewhere.id, 'sso'],
        [app1.id, 'oauth'],
      ]) {
        const res = await submit(bob, 'sessions', 'sessions/sign-out', {
          sessionId,
          type,
        });
        expect(locationOf(res)).toContain('That session was not found');
      }
      expect(
        await ctx.prisma.loginSession.count({ where: { id: elsewhere.id } }),
      ).toBe(1);
      expect(await ctx.prisma.session.count({ where: { id: app1.id } })).toBe(
        1,
      );

      // Alice signs her other browser out: it is sent to sign in again.
      const res = await submit(alice, 'sessions', 'sessions/sign-out', {
        sessionId: elsewhere.id,
        type: 'sso',
      });
      expect(locationOf(res)).toContain('The session has been signed out.');
      const signedOut = await aliceElsewhere.get(`/realms/${REALM}/account`);
      expect(signedOut.headers['location']).toBe(`/realms/${REALM}/login`);

      // And an application session: its refresh token stops working.
      await submit(alice, 'sessions', 'sessions/sign-out', {
        sessionId: app1.id,
        type: 'oauth',
      });
      expect(await ctx.prisma.session.count({ where: { id: app1.id } })).toBe(
        0,
      );

      // Bob's own sessions were never touched.
      expect(
        await ctx.prisma.loginSession.count({ where: { id: bobSso.id } }),
      ).toBe(1);
      expect(await ctx.prisma.session.count({ where: { id: bobApp.id } })).toBe(
        1,
      );
    });

    it('signs out every other session, offline ones included, and keeps this one', async () => {
      const alice = await signIn();
      await signIn();
      const offline = await oauthSession(seeded.user.id, true);
      await signIn('bob', BOB_PASSWORD);
      const bobApp = await oauthSession(bobId);

      const res = await submit(
        alice,
        'sessions',
        'sessions/sign-out-others',
        {},
      );
      expect(locationOf(res)).toContain(
        'You have been signed out of every other session.',
      );

      expect(
        await ctx.prisma.loginSession.count({
          where: { userId: seeded.user.id },
        }),
      ).toBe(1);
      expect(
        await ctx.prisma.session.count({ where: { id: offline.id } }),
      ).toBe(0);
      expect(
        await ctx.prisma.refreshToken.count({
          where: { id: offline.refreshTokens[0].id, revoked: false },
        }),
      ).toBe(0);
      // Still signed in here.
      expect((await alice.get(`/realms/${REALM}/account`)).status).toBe(200);
      // Bob is untouched.
      expect(await ctx.prisma.session.count({ where: { id: bobApp.id } })).toBe(
        1,
      );
      expect(
        await ctx.prisma.loginSession.count({ where: { userId: bobId } }),
      ).toBe(1);
    });
  });

  describe('applications', () => {
    it('lists and revokes only the user’s own consents, with their tokens', async () => {
      const consent = await ctx.prisma.userConsent.create({
        data: {
          userId: seeded.user.id,
          clientId: seeded.client.id,
          scopes: ['openid', 'email'],
        },
      });
      const session = await oauthSession(seeded.user.id, true);
      const alice = await signIn();
      const bob = await signIn('bob', BOB_PASSWORD);

      const page = await alice.get(`/realms/${REALM}/account/applications`);
      expect(page.text).toContain('Test Client');
      expect(page.text).toContain('openid, email');
      const bobPage = await bob.get(`/realms/${REALM}/account/applications`);
      expect(bobPage.text).not.toContain('Test Client');

      // Bob has granted the client nothing: his request changes nothing.
      const refused = await submit(bob, 'applications', 'applications/revoke', {
        clientId: seeded.client.id,
      });
      expect(locationOf(refused)).toContain('That application was not found.');
      expect(
        await ctx.prisma.userConsent.count({ where: { id: consent.id } }),
      ).toBe(1);
      expect(
        await ctx.prisma.session.count({ where: { id: session.id } }),
      ).toBe(1);

      const res = await submit(alice, 'applications', 'applications/revoke', {
        clientId: seeded.client.id,
      });
      expect(locationOf(res)).toContain(
        'Access for Test Client has been revoked.',
      );
      expect(
        await ctx.prisma.userConsent.count({ where: { id: consent.id } }),
      ).toBe(0);
      expect(
        await ctx.prisma.session.count({ where: { id: session.id } }),
      ).toBe(0);
      expect(
        await ctx.prisma.userConsentHistory.count({
          where: { userId: seeded.user.id, action: 'revoked' },
        }),
      ).toBe(1);
      // Alice's browser session is not an application session: still in.
      expect((await alice.get(`/realms/${REALM}/account`)).status).toBe(200);
    });
  });

  describe('email address', () => {
    const tokenFrom = (html: string) => {
      // Handlebars writes the link's `=` as `&#x3D;`.
      const match = /email\/confirm\?token(?:=|&#x3D;)([0-9a-f]+)/.exec(html);
      if (!match) throw new Error('no confirmation link in the email');
      return match[1];
    };

    afterEach(async () => {
      await ctx.prisma.pendingAction.deleteMany({
        where: { type: 'email_change' },
      });
      await setRealm({ allowedEmailDomains: [] });
    });

    it('changes the address only after the link is opened, once', async () => {
      await ctx.prisma.user.update({
        where: { id: seeded.user.id },
        data: { locale: 'ar' },
      });
      const alice = await signIn();

      const wrong = await submit(alice, 'email', 'email', {
        email: 'alice.new@example.com',
        currentPassword: 'WrongPassword1!',
      });
      expect(locationOf(wrong)).toContain('error=Password is incorrect.');
      expect(send).not.toHaveBeenCalled();

      const res = await submit(alice, 'email', 'email', {
        email: 'alice.new@example.com',
        currentPassword: PASSWORD,
      });
      expect(locationOf(res)).toContain(
        'We sent a confirmation link to alice.new@example.com.',
      );
      expect(send).toHaveBeenCalledTimes(1);
      const [realmName, to, subject, html] = send.mock.calls[0] as string[];
      expect([realmName, to]).toEqual([REALM, 'alice.new@example.com']);
      // In the user's language.
      expect(subject).toBe('أكّد عنوان بريدك الإلكتروني الجديد');
      const token = tokenFrom(html);

      // Nothing changed yet.
      let user = await ctx.prisma.user.findUniqueOrThrow({
        where: { id: seeded.user.id },
      });
      expect(user.email).toBe('testuser@example.com');
      const pending = await alice.get(`/realms/${REALM}/account/email`);
      expect(pending.text).toContain('alice.new@example.com');

      // Opened in another browser, signed out.
      const other = new Browser(app);
      const confirm = await other.get(
        `/realms/${REALM}/account/email/confirm?token=${token}`,
      );
      expect(confirm.status).toBe(302);
      expect(locationOf(confirm)).toContain(
        `/realms/${REALM}/login?info=Your email address has been changed to alice.new@example.com.`,
      );
      user = await ctx.prisma.user.findUniqueOrThrow({
        where: { id: seeded.user.id },
      });
      expect(user.email).toBe('alice.new@example.com');
      expect(user.emailVerified).toBe(true);
      expect(user.username).toBe('testuser');

      // The old address was told.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(send.mock.calls[1]?.[1]).toBe('testuser@example.com');

      // Single use.
      const again = await other.get(
        `/realms/${REALM}/account/email/confirm?token=${token}`,
      );
      expect(locationOf(again)).toContain(
        'This email change link is invalid or has expired.',
      );

      // Put the seeded address back for the next tests.
      await ctx.prisma.user.update({
        where: { id: seeded.user.id },
        data: { email: 'testuser@example.com', locale: null },
      });
    });

    it("does not reveal or take another account's address", async () => {
      const alice = await signIn();
      const res = await submit(alice, 'email', 'email', {
        email: 'BOB@example.com',
        currentPassword: PASSWORD,
      });
      // The same answer as for a free address, and nothing sent.
      expect(locationOf(res)).toContain(
        'We sent a confirmation link to BOB@example.com.',
      );
      expect(send).not.toHaveBeenCalled();
      expect(
        await ctx.prisma.pendingAction.count({
          where: { type: 'email_change' },
        }),
      ).toBe(0);
    });

    it("keeps to the realm's allowed domains", async () => {
      await setRealm({ allowedEmailDomains: ['example.com'] });
      const alice = await signIn();
      const res = await submit(alice, 'email', 'email', {
        email: 'alice@elsewhere.example',
        currentPassword: PASSWORD,
      });
      expect(locationOf(res)).toContain(
        'Only addresses in these domains can be used: example.com',
      );
      expect(send).not.toHaveBeenCalled();
    });

    it('changes the username of a user who signs in with their address', async () => {
      const crypto = app.get(CryptoService);
      const carol = await ctx.prisma.user.create({
        data: {
          realmId: seeded.realm.id,
          username: 'carol@example.com',
          email: 'carol@example.com',
          emailVerified: true,
          enabled: true,
          passwordHash: await crypto.hashPassword(PASSWORD),
        },
      });
      const browser = await signIn('carol@example.com');
      const page = await browser.get(`/realms/${REALM}/account/email`);
      expect(page.text).toContain('Your username is your email address');
      await submit(browser, 'email', 'email', {
        email: 'carol.new@example.com',
        currentPassword: PASSWORD,
      });
      const confirm = await browser.get(
        `/realms/${REALM}/account/email/confirm?token=${tokenFrom(send.mock.calls[0][3] as string)}`,
      );
      // Signed in here as Carol: back to the page, which says so.
      expect(locationOf(confirm)).toContain(
        `/realms/${REALM}/account/email?success=`,
      );
      const after = await ctx.prisma.user.findUniqueOrThrow({
        where: { id: carol.id },
      });
      expect([after.username, after.email]).toEqual([
        'carol.new@example.com',
        'carol.new@example.com',
      ]);
      // And she signs in with the new address.
      await signIn('carol.new@example.com');
    });

    it('refuses an LDAP user, whose address comes from the directory', async () => {
      await ctx.prisma.user.update({
        where: { id: bobId },
        data: { federationLink: 'ldap-directory' },
      });
      try {
        // An LDAP user signs in against the directory (none here).
        const bob = await sessionFor(bobId);
        const page = await bob.get(`/realms/${REALM}/account/email`);
        expect(page.text).toContain('directory and cannot be changed here');
        expect(page.text).not.toContain('name="currentPassword"');
        const res = await submit(bob, 'email', 'email', {
          email: 'bob.new@example.com',
          currentPassword: BOB_PASSWORD,
        });
        expect(locationOf(res)).toContain("organization's directory");
        expect(send).not.toHaveBeenCalled();
      } finally {
        await ctx.prisma.user.update({
          where: { id: bobId },
          data: { federationLink: null },
        });
      }
    });
  });

  describe('linked accounts', () => {
    let idpId: string;

    beforeAll(async () => {
      const idp = await ctx.prisma.identityProvider.create({
        data: {
          realmId: seeded.realm.id,
          alias: 'corp-sso',
          displayName: 'Corp SSO',
          clientId: 'idenplane',
          clientSecret: 'placeholder',
          authorizationUrl: 'https://sso.example.com/authorize',
          tokenUrl: 'https://sso.example.com/token',
        },
      });
      idpId = idp.id;
    });

    it('lists and unlinks only the user’s own links', async () => {
      const link = await ctx.prisma.federatedIdentity.create({
        data: {
          userId: seeded.user.id,
          identityProviderId: idpId,
          externalUserId: 'ext-alice',
          externalUsername: 'alice@corp',
        },
      });
      const alice = await signIn();
      const bob = await signIn('bob', BOB_PASSWORD);

      const page = await alice.get(`/realms/${REALM}/account/linked-accounts`);
      expect(page.text).toContain('Corp SSO');
      expect(page.text).toContain('alice@corp');
      expect(
        (await bob.get(`/realms/${REALM}/account/linked-accounts`)).text,
      ).not.toContain('alice@corp');

      const refused = await submit(
        bob,
        'linked-accounts',
        'linked-accounts/unlink',
        { linkId: link.id, currentPassword: BOB_PASSWORD },
      );
      expect(locationOf(refused)).toContain(
        'That linked account was not found.',
      );
      expect(
        await ctx.prisma.federatedIdentity.count({ where: { id: link.id } }),
      ).toBe(1);

      const wrong = await submit(
        alice,
        'linked-accounts',
        'linked-accounts/unlink',
        {
          linkId: link.id,
          currentPassword: 'WrongPassword1!',
        },
      );
      expect(locationOf(wrong)).toContain('Password is incorrect.');

      const res = await submit(
        alice,
        'linked-accounts',
        'linked-accounts/unlink',
        {
          linkId: link.id,
          currentPassword: PASSWORD,
        },
      );
      expect(locationOf(res)).toContain(
        'Corp SSO has been unlinked from your account.',
      );
      expect(
        await ctx.prisma.federatedIdentity.count({ where: { id: link.id } }),
      ).toBe(0);
    });

    it('keeps the only way a user signs in', async () => {
      const dave = await ctx.prisma.user.create({
        data: {
          realmId: seeded.realm.id,
          username: 'dave',
          email: 'dave@example.com',
          enabled: true,
        },
      });
      const link = await ctx.prisma.federatedIdentity.create({
        data: {
          userId: dave.id,
          identityProviderId: idpId,
          externalUserId: 'ext-dave',
        },
      });
      // Dave signs in through the provider; here, a session made for him.
      const browser = await sessionFor(dave.id);

      const page = await browser.get(
        `/realms/${REALM}/account/linked-accounts`,
      );
      expect(page.status).toBe(200);
      expect(page.text).toContain('This is your only way to sign in');
      // No form on that page: the account page's CSRF token will do.
      const home = await browser.get(`/realms/${REALM}/account`);
      const res = await browser.post(
        `/realms/${REALM}/account/linked-accounts/unlink`,
        { linkId: link.id, _csrf: csrfFrom(home.text) },
      );
      expect(locationOf(res)).toContain(
        'This account is your only way to sign in, so it cannot be unlinked.',
      );
      expect(
        await ctx.prisma.federatedIdentity.count({ where: { id: link.id } }),
      ).toBe(1);
    });
  });
  describe('my applications', () => {
    afterAll(async () => {
      await ctx.prisma.client.deleteMany({
        where: {
          realmId: seeded.realm.id,
          clientId: { in: ['billing', 'grafana-proxy', 'ops-proxy', 'hidden'] },
        },
      });
    });

    it('lists the applications the user may open, with their links', async () => {
      const client = (clientId: string, data: Record<string, unknown> = {}) =>
        ctx.prisma.client.create({
          data: {
            realmId: seeded.realm.id,
            clientId,
            clientType: 'PUBLIC',
            enabled: true,
            redirectUris: [],
            ...data,
          },
        });
      await client('billing', {
        name: 'Billing',
        baseUrl: 'https://billing.example.com/',
      });
      await client('hidden', {
        name: 'Disabled app',
        enabled: false,
        baseUrl: 'https://hidden.example.com/',
      });
      const proxyApp = async (
        clientId: string,
        name: string,
        allowedRoles: string[],
      ) => {
        const c = await client(clientId, { description: `${name} dashboards` });
        await ctx.prisma.proxyApplication.create({
          data: {
            realmId: seeded.realm.id,
            slug: clientId,
            name,
            clientId: c.id,
            allowedRedirectUris: [`https://${clientId}.example.com/*`],
            cookieDomain: `${clientId}.example.com`,
            allowedRoles,
          },
        });
      };
      await proxyApp('grafana-proxy', 'Grafana', []);
      await proxyApp('ops-proxy', 'Ops console', ['role-nobody-has']);

      const alice = await signIn();
      const page = await alice.get(`/realms/${REALM}/account/my-applications`);
      expect(page.status).toBe(200);
      expect(page.text).toContain('Billing');
      expect(page.text).toContain('href="https://billing.example.com/"');
      expect(page.text).toContain('Grafana');
      expect(page.text).toContain('href="https://grafana-proxy.example.com/"');
      expect(page.text).not.toContain('Ops console');
      expect(page.text).not.toContain('Disabled app');
      expect(page.text).not.toContain('Test Client');
    });
  });

  describe('linking an account', () => {
    const ALIAS = 'link-idp';
    const START = `/realms/${REALM}/account/linked-accounts/link`;

    beforeAll(async () => {
      await ctx.prisma.identityProvider.create({
        data: {
          realmId: seeded.realm.id,
          alias: ALIAS,
          displayName: 'Link IdP',
          clientId: 'idenplane',
          clientSecret: 'placeholder',
          authorizationUrl: 'https://idp.example.test/authorize',
          tokenUrl: 'https://idp.example.test/token',
          userinfoUrl: 'https://idp.example.test/userinfo',
        },
      });
    });

    afterEach(() => jest.restoreAllMocks());

    /** The provider answers with `sub` for any code. */
    const provider = (sub: string) => {
      const realFetch = global.fetch;
      routeSafeHttpThroughFetch();
      jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const json = (body: unknown) =>
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        if (url === 'https://idp.example.test/token') {
          return json({ access_token: 'at' });
        }
        if (url === 'https://idp.example.test/userinfo') {
          return json({ sub, preferred_username: `${sub}@idp` });
        }
        return realFetch(input, init);
      });
    };

    /** Starts a link from the account page; returns the provider's state. */
    const start = async (browser: Browser, password = PASSWORD) => {
      const page = await browser.get(
        `/realms/${REALM}/account/linked-accounts`,
      );
      expect(page.text).toContain(`value="${ALIAS}"`);
      const res = await browser.post(START, {
        alias: ALIAS,
        currentPassword: password,
        _csrf: csrfFrom(page.text),
      });
      return res;
    };
    const stateOf = (res: { headers: Record<string, unknown> }) => {
      const url = new URL(String(res.headers['location']));
      expect(url.origin + url.pathname).toBe(
        'https://idp.example.test/authorize',
      );
      return url.searchParams.get('state') as string;
    };
    const callback = (browser: Browser, state: string) =>
      browser.get(
        `/realms/${REALM}/broker/${ALIAS}/callback?code=c&state=${encodeURIComponent(state)}`,
      );

    it('links the account the provider vouches for, in the browser that asked', async () => {
      provider('ext-alice-link');
      const alice = await signIn();
      const res = await start(alice);
      expect(res.status).toBe(302);
      expect(alice.raw.get('IDENPLANE_IDP_LINK')).toMatch(
        new RegExp(`Path=/realms/${REALM}/broker/${ALIAS};.*HttpOnly`, 'i'),
      );
      const back = await callback(alice, stateOf(res));
      expect(back.status).toBe(302);
      expect(locationOf(back)).toBe(
        `/realms/${REALM}/account/linked-accounts?success=Link IdP has been linked to your account.`,
      );
      expect(alice.jar.has('IDENPLANE_IDP_LINK')).toBe(false);
      const link = await ctx.prisma.federatedIdentity.findFirst({
        where: { externalUserId: 'ext-alice-link' },
      });
      expect(link?.userId).toBe(seeded.user.id);
      // Linked now: no longer offered.
      const page = await alice.get(`/realms/${REALM}/account/linked-accounts`);
      expect(page.text).not.toContain(`value="${ALIAS}"`);
      await ctx.prisma.federatedIdentity.deleteMany({
        where: { externalUserId: 'ext-alice-link' },
      });
    });

    it('refuses a wrong password and an unknown provider', async () => {
      const alice = await signIn();
      const wrong = await start(alice, 'WrongPassword1!');
      expect(locationOf(wrong)).toContain('Password is incorrect.');
      const page = await alice.get(`/realms/${REALM}/account/linked-accounts`);
      const unknown = await alice.post(START, {
        alias: 'no-such-idp',
        currentPassword: PASSWORD,
        _csrf: csrfFrom(page.text),
      });
      expect(locationOf(unknown)).toContain(
        'That identity provider is not available.',
      );
      expect(alice.jar.has('IDENPLANE_IDP_LINK')).toBe(false);
    });

    it('links nothing when the callback comes back in another browser', async () => {
      provider('ext-bob-link');
      const bob = await signIn('bob', BOB_PASSWORD);
      const state = stateOf(await start(bob, BOB_PASSWORD));
      // Another browser, even one signed in as Bob, lacks the link cookie.
      const elsewhere = await signIn('bob', BOB_PASSWORD);
      const back = await callback(elsewhere, state);
      expect(locationOf(back)).toContain(
        'The account could not be linked: start again from this browser',
      );
      expect(
        await ctx.prisma.federatedIdentity.count({
          where: { externalUserId: 'ext-bob-link' },
        }),
      ).toBe(0);
    });

    it('links nothing once the session that started it has ended', async () => {
      provider('ext-bob-link');
      const bob = await signIn('bob', BOB_PASSWORD);
      const state = stateOf(await start(bob, BOB_PASSWORD));
      await ctx.prisma.loginSession.deleteMany({ where: { userId: bobId } });
      const back = await callback(bob, state);
      expect(locationOf(back)).toBe(
        `/realms/${REALM}/login?error=Your session ended before the account was linked. Sign in and try again.`,
      );
      expect(
        await ctx.prisma.federatedIdentity.count({
          where: { externalUserId: 'ext-bob-link' },
        }),
      ).toBe(0);
    });

    it('will not move an account linked to another user', async () => {
      const idp = await ctx.prisma.identityProvider.findFirstOrThrow({
        where: { realmId: seeded.realm.id, alias: ALIAS },
      });
      await ctx.prisma.federatedIdentity.create({
        data: {
          userId: seeded.user.id,
          identityProviderId: idp.id,
          externalUserId: 'ext-taken',
        },
      });
      provider('ext-taken');
      const bob = await signIn('bob', BOB_PASSWORD);
      const back = await callback(bob, stateOf(await start(bob, BOB_PASSWORD)));
      expect(locationOf(back)).toContain(
        'That Link IdP account is already linked to another user.',
      );
      const link = await ctx.prisma.federatedIdentity.findFirst({
        where: { externalUserId: 'ext-taken' },
      });
      expect(link?.userId).toBe(seeded.user.id);
      await ctx.prisma.federatedIdentity.deleteMany({
        where: { externalUserId: 'ext-taken' },
      });
    });
  });
});
