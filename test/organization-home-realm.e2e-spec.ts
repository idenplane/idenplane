import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import {
  PASSWORD,
  REDIRECT_URI,
  authorizeUrl,
  codeFrom,
  createUser,
} from './helpers/auth-flow';
import { routeSafeHttpThroughFetch } from './helpers/safe-http-via-fetch';

/**
 * Organization home-realm discovery and automatic membership, against a
 * stub OIDC provider (global.fetch answers for https://idp.example.test):
 *
 * - an address in a verified domain of an organization that routes by
 *   domain goes to its identity provider through the broker (PKCE and
 *   nonce towards the provider as for any federated sign-in);
 * - an address in a domain the organization has not verified, or no
 *   organization's, takes the password sign-in, with the same answers for
 *   existing and unknown accounts;
 * - the first sign-in through the organization's provider makes the user a
 *   member.
 */
describe('Organization home-realm discovery (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let orgId: string;

  const REALM = 'e2e-org-home-realm';
  const IDP = 'corp-idp';
  const IDP_HOST = 'https://idp.example.test';

  /** /auth → the login page, in `browser`. */
  const loginPage = async (
    browser: Browser,
    params: Record<string, string> = {},
  ) => {
    const auth = await browser.get(authorizeUrl(REALM, params));
    expect(auth.status).toBe(302);
    return browser.get(auth.headers['location'] as string);
  };

  /** The sign-in form posted as the page renders it. */
  const submit = async (
    browser: Browser,
    username: string,
    password: string,
  ) => {
    const page = await loginPage(browser);
    expect(page.status).toBe(200);
    const form: Record<string, string> = {
      username,
      password,
      _csrf: csrfFrom(page.text),
    };
    for (const m of page.text.matchAll(
      /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
    )) {
      if (m[1] !== '_csrf') {
        form[m[1]] = m[2]
          .replaceAll('&quot;', '"')
          .replaceAll('&#x3D;', '=')
          .replaceAll('&amp;', '&');
      }
    }
    return browser.post(`/realms/${REALM}/login`, form);
  };

  /** The redirect target of a response. */
  const locationOf = (res: { headers: Record<string, unknown> }) =>
    res.headers['location'] as string;

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
    await ctx.prisma.identityProvider.create({
      data: {
        realmId: seeded.realm.id,
        alias: IDP,
        displayName: 'Corp SSO',
        clientId: 'idenplane',
        clientSecret: 'idp-secret',
        authorizationUrl: `${IDP_HOST}/authorize`,
        tokenUrl: `${IDP_HOST}/token`,
        userinfoUrl: `${IDP_HOST}/userinfo`,
        trustEmail: true,
      },
    });
    const org = await ctx.prisma.organization.create({
      data: {
        realmId: seeded.realm.id,
        slug: 'corp',
        name: 'Corp',
        verifiedDomains: ['corp.example'],
        ssoRedirectByEmailDomain: true,
        autoAssignMembers: true,
        ssoConnections: {
          create: {
            type: 'oidc',
            name: 'Corp SSO',
            config: {},
            identityProviderAlias: IDP,
          },
        },
      },
    });
    orgId = org.id;
    // Routes by domain too, but has not verified its domain.
    await ctx.prisma.organization.create({
      data: {
        realmId: seeded.realm.id,
        slug: 'pending',
        name: 'Pending',
        verifiedDomains: [],
        ssoRedirectByEmailDomain: true,
        autoAssignMembers: true,
        ssoConnections: {
          create: {
            type: 'oidc',
            name: 'Pending SSO',
            config: {},
            identityProviderAlias: IDP,
          },
        },
      },
    });
  }, 30_000);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('lets the password be left empty on the page while an organization routes by domain', async () => {
    const page = await loginPage(new Browser(app));
    expect(page.text).toContain('id="organization-sso-hint"');
    expect(page.text).not.toMatch(/name="password" required/);
  });

  it('sends an address in a verified domain to the organization identity provider, with PKCE and a nonce', async () => {
    const browser = new Browser(app);
    const res = await submit(browser, 'Bob@Corp.Example', '');
    expect(res.status).toBe(302);
    const toBroker = new URL(locationOf(res), 'http://localhost');
    expect(toBroker.pathname).toBe(`/realms/${REALM}/broker/${IDP}/login`);
    expect(toBroker.searchParams.get('client_id')).toBe('test-client');
    expect(toBroker.searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
    expect(toBroker.searchParams.get('login_hint')).toBe('Bob@Corp.Example');

    const toIdp = await browser.get(`${toBroker.pathname}${toBroker.search}`);
    expect(toIdp.status).toBe(302);
    const authorize = new URL(locationOf(toIdp));
    expect(`${authorize.origin}${authorize.pathname}`).toBe(
      `${IDP_HOST}/authorize`,
    );
    expect(authorize.searchParams.get('login_hint')).toBe('Bob@Corp.Example');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorize.searchParams.get('code_challenge')).toBeTruthy();
    expect(authorize.searchParams.get('nonce')).toBeTruthy();
  });

  it('routes a login_hint and a kc_idp_hint from the authorization request', async () => {
    const byHint = await loginPage(new Browser(app), {
      login_hint: 'carol@corp.example',
    });
    expect(byHint.status).toBe(302);
    expect(locationOf(byHint)).toContain(
      `/realms/${REALM}/broker/${IDP}/login?`,
    );

    const byIdp = await loginPage(new Browser(app), { kc_idp_hint: IDP });
    expect(byIdp.status).toBe(302);
    expect(locationOf(byIdp)).toContain(
      `/realms/${REALM}/broker/${IDP}/login?`,
    );

    // An unknown provider or an unrouted address shows the page.
    const page = await loginPage(new Browser(app), {
      kc_idp_hint: 'nope',
      login_hint: 'dave@pending.example',
    });
    expect(page.status).toBe(200);
    expect(page.text).toContain('value="dave@pending.example"');
  });

  it('keeps the password sign-in for a domain the organization has not verified', async () => {
    const dave = await createUser(ctx.prisma, seeded.realm.id, 'dave');
    await ctx.prisma.user.update({
      where: { id: dave.id },
      data: { email: 'dave@pending.example' },
    });
    const res = await submit(
      new Browser(app),
      'dave@pending.example',
      PASSWORD,
    );
    codeFrom(locationOf(res));
  });

  it('answers the same for existing and unknown accounts, routed or not', async () => {
    await createUser(ctx.prisma, seeded.realm.id, 'erin');
    // erin@example.test exists; frank@example.test does not.
    const existing = await submit(new Browser(app), 'erin@example.test', 'x');
    const unknown = await submit(new Browser(app), 'frank@example.test', 'x');
    expect(existing.status).toBe(unknown.status);
    expect(locationOf(existing)).toBe(locationOf(unknown));
    expect(locationOf(existing)).toContain('/login?error=');

    // In a routed domain, whether the account exists changes nothing.
    await ctx.prisma.user.create({
      data: {
        realmId: seeded.realm.id,
        username: 'gina',
        email: 'gina@corp.example',
        emailVerified: true,
        enabled: true,
      },
    });
    const routedExisting = await submit(
      new Browser(app),
      'gina@corp.example',
      '',
    );
    const routedUnknown = await submit(
      new Browser(app),
      'hank@corp.example',
      '',
    );
    expect(routedExisting.status).toBe(routedUnknown.status);
    expect(locationOf(routedExisting).replace('gina', 'X')).toBe(
      locationOf(routedUnknown).replace('hank', 'X'),
    );
  });

  it('makes the user a member on the first sign-in through the organization provider', async () => {
    routeSafeHttpThroughFetch();
    const realFetch = global.fetch;
    let tokenRequest = '';
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === `${IDP_HOST}/token`) {
        tokenRequest = String(init?.body ?? '');
        return new Response(JSON.stringify({ access_token: 'at' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === `${IDP_HOST}/userinfo`) {
        return new Response(
          JSON.stringify({
            sub: 'corp-ivy',
            email: 'ivy@corp.example',
            email_verified: true,
            preferred_username: 'ivy',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return realFetch(input, init);
    });

    const browser = new Browser(app);
    const res = await submit(browser, 'ivy@corp.example', '');
    const toIdp = await browser.get(locationOf(res));
    const state = new URL(locationOf(toIdp)).searchParams.get(
      'state',
    ) as string;
    const back = await browser.get(
      `/realms/${REALM}/broker/${IDP}/callback?code=c&state=${encodeURIComponent(state)}`,
    );
    codeFrom(locationOf(back));
    // PKCE towards the provider was kept.
    expect(tokenRequest).toContain('code_verifier=');

    const ivy = await ctx.prisma.user.findFirstOrThrow({
      where: { realmId: seeded.realm.id, email: 'ivy@corp.example' },
    });
    const membership = await ctx.prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: { organizationId: orgId, userId: ivy.id },
      },
    });
    expect(membership?.role).toBe('member');
  });

  it('does not route once the organization turns the redirect off', async () => {
    await ctx.prisma.organization.update({
      where: { id: orgId },
      data: { ssoRedirectByEmailDomain: false },
    });
    try {
      const res = await submit(new Browser(app), 'jack@corp.example', 'x');
      expect(locationOf(res)).toContain('/login?error=');
    } finally {
      await ctx.prisma.organization.update({
        where: { id: orgId },
        data: { ssoRedirectByEmailDomain: true },
      });
    }
  });
});
