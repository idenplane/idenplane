import type { INestApplication } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { App } from 'supertest/types';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { REDIRECT_URI, codeFrom } from './helpers/auth-flow';
import { Browser, useThemeViews } from './helpers/browser';
import { routeSafeHttpThroughFetch } from './helpers/safe-http-via-fetch';

describe('Built-in identity-provider sign-in (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let providerId: string;
  let privateKey: CryptoKey;
  let jwk: Record<string, unknown>;
  const codes = new Map<string, string>();
  let tokenRequests: number;
  let userinfo: Record<string, unknown>;
  let tokenClaims: Record<string, unknown>;

  const REALM = 'e2e-broker-signin';
  const BROKER = `/realms/${REALM}/broker/entra`;
  const COOKIE = 'IDENPLANE_BROKER_LOGIN';
  const ISSUER = 'https://login.microsoftonline.com/test-tenant/v2.0';
  const TOKEN_URL =
    'https://login.microsoftonline.com/test-tenant/oauth2/v2.0/token';
  const JWKS_URL =
    'https://login.microsoftonline.com/test-tenant/discovery/v2.0/keys';
  const USERINFO_URL = 'https://graph.microsoft.com/oidc/userinfo';
  const CLIENT_PARAMS = {
    client_id: 'test-client',
    redirect_uri: REDIRECT_URI,
    scope: 'openid email',
    state: 'client&state',
    nonce: 'client-nonce',
    code_challenge: 'a'.repeat(43),
    code_challenge_method: 'S256',
  };

  const start = async (browser: Browser) => {
    const response = await browser.get(
      `${BROKER}/login?${new URLSearchParams(CLIENT_PARAMS)}`,
    );
    expect(response.status).toBe(302);
    const upstream = new URL(response.headers['location'] as string);
    const nonce = upstream.searchParams.get('nonce')!;
    const code = `code-${nonce}`;
    codes.set(code, nonce);
    return {
      code,
      callback: `${BROKER}/callback?${new URLSearchParams({ state: upstream.searchParams.get('state')! })}`,
    };
  };

  const signIn = async () => {
    const browser = new Browser(app);
    const { callback, code } = await start(browser);
    return browser.get(`${callback}&code=${code}`);
  };

  const createUser = (
    username: string,
    email: string | null,
    emailVerified = true,
    passwordHash?: string,
  ) =>
    ctx.prisma.user.create({
      data: {
        realmId: seeded.realm.id,
        username,
        email,
        emailVerified,
        passwordHash,
      },
    });

  const linkFor = (subject: string) =>
    ctx.prisma.federatedIdentity.findUnique({
      where: {
        identityProviderId_externalUserId: {
          identityProviderId: providerId,
          externalUserId: subject,
        },
      },
      include: { user: true },
    });

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256', { extractable: true });
    privateKey = pair.privateKey;
    jwk = {
      ...(await exportJWK(pair.publicKey)),
      kid: 'entra-key',
      alg: 'RS256',
    };
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
    const provider = await ctx.prisma.identityProvider.create({
      data: {
        realmId: seeded.realm.id,
        alias: 'entra',
        displayName: 'Microsoft Entra',
        providerType: 'oidc',
        clientId: 'idenplane',
        clientSecret: 'idp-secret',
        issuer: ISSUER,
        authorizationUrl: TOKEN_URL.replace('/token', '/authorize'),
        tokenUrl: TOKEN_URL,
        userinfoUrl: USERINFO_URL,
        jwksUrl: JWKS_URL,
        trustEmail: true,
      },
    });
    providerId = provider.id;
  }, 30_000);

  beforeEach(() => {
    codes.clear();
    tokenRequests = 0;
    tokenClaims = {};
    userinfo = { sub: 'browser-bound-user' };
    routeSafeHttpThroughFetch();
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TOKEN_URL) {
        tokenRequests++;
        const code = new URLSearchParams(String(init?.body)).get('code') ?? '';
        const nonce = codes.get(code);
        if (!nonce)
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        codes.delete(code);
        const token = await new SignJWT({ ...tokenClaims, nonce })
          .setProtectedHeader({ alg: 'RS256', kid: 'entra-key' })
          .setIssuer(ISSUER)
          .setAudience('idenplane')
          .setSubject(userinfo['sub'] as string)
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey);
        return Response.json({ access_token: 'at', id_token: token });
      }
      if (url === USERINFO_URL) return Response.json(userinfo);
      if (url === JWKS_URL) return Response.json({ keys: [jwk] });
      throw new Error(`Unexpected upstream URL: ${url}`);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } });
    await ctx.cleanup();
  });

  it('exchanges a code only in the browser that started the redirect and lets the provider reject code reuse', async () => {
    const other = new Browser(app);
    await start(other);
    const browser = new Browser(app);
    const { callback, code } = await start(browser);
    const url = `${callback}&code=${code}`;
    expect(browser.raw.get(COOKIE)).toContain(`Path=${BROKER};`);
    expect(browser.raw.get(COOKIE)).toMatch(/; HttpOnly; Secure; SameSite=Lax/);

    for (const visitor of [new Browser(app), other]) {
      const refused = await visitor.get(url);
      expect(refused.status).toBe(403);
      expect(refused.text).toContain('the browser where it started');
    }
    expect(tokenRequests).toBe(0);
    expect(await linkFor('browser-bound-user')).toBeNull();

    const accepted = await browser.get(url);
    codeFrom(accepted.headers['location'], CLIENT_PARAMS.state);
    expect(browser.jar.has(COOKIE)).toBe(true);
    expect((await browser.get(url)).status).toBe(401);
    expect(tokenRequests).toBe(2);
  });

  it('finishes both tabs after starting another sign-in with the same provider', async () => {
    const browser = new Browser(app);
    userinfo = { sub: 'two-tabs' };
    const first = await start(browser);
    const cookie = browser.jar.get(COOKIE);
    const second = await start(browser);
    expect(browser.jar.get(COOKIE)).toBe(cookie);
    expect(browser.raw.get(COOKIE)).toContain('Max-Age=600');
    for (const attempt of [second, first]) {
      const result = await browser.get(
        `${attempt.callback}&code=${attempt.code}`,
      );
      codeFrom(result.headers['location'], CLIENT_PARAMS.state);
    }
    expect(tokenRequests).toBe(2);
  });

  it('matches First_Last@example.test to a verified first_last@example.test account', async () => {
    const local = await createUser('case-match', 'first_last@example.test');
    userinfo = {
      sub: 'case-match',
      email: 'First_Last@example.test',
      email_verified: true,
    };
    try {
      codeFrom((await signIn()).headers['location'], CLIENT_PARAMS.state);
      expect((await linkFor('case-match'))?.userId).toBe(local.id);
    } finally {
      await ctx.prisma.user.delete({ where: { id: local.id } });
    }
  });

  it('does not match first_last@example.test to a firstXlast@example.test account', async () => {
    const local = await createUser('lookalike', 'firstXlast@example.test');
    userinfo = {
      sub: 'underscore-email',
      email: 'first_last@example.test',
      email_verified: true,
    };
    codeFrom((await signIn()).headers['location'], CLIENT_PARAMS.state);
    const link = await linkFor('underscore-email');
    expect(link?.userId).not.toBe(local.id);
    expect(link?.user.email).toBe('first_last@example.test');
  });

  it('links and verifies a provisioned account that has no credentials', async () => {
    const local = await createUser(
      'provisioned',
      'provisioned@example.test',
      false,
    );
    userinfo = { sub: 'provisioned', email: local.email, email_verified: true };
    codeFrom((await signIn()).headers['location'], CLIENT_PARAMS.state);
    expect((await linkFor('provisioned'))?.user).toMatchObject({
      id: local.id,
      emailVerified: true,
    });
  });

  it.each(['passkey', 'totp', 'federated-identity', 'ldap'] as const)(
    'refuses to claim an unverified account with %s',
    async (name) => {
      const realmId = seeded.realm.id;
      const credentials: Record<
        typeof name,
        Partial<Prisma.UserUncheckedCreateInput>
      > = {
        passkey: {
          webAuthnCredentials: {
            create: {
              realmId,
              credentialId: 'local-passkey',
              publicKey: Buffer.from([1]),
              transports: [],
              deviceType: 'singleDevice',
            },
          },
        },
        totp: {
          userCredentials: {
            create: { type: 'totp', verified: true, secretKey: 'totp-secret' },
          },
        },
        'federated-identity': {
          federatedIdentities: {
            create: {
              identityProviderId: providerId,
              externalUserId: 'already-linked',
            },
          },
        },
        ldap: { federationLink: 'ldap-provider' },
      };
      const email = `${name}@example.test`;
      const local = await ctx.prisma.user.create({
        data: { realmId, username: name, email, ...credentials[name] },
      });
      userinfo = { sub: name, email, email_verified: true };

      const result = await signIn();
      expect(result.status).toBe(401);
      expect(result.text).toContain(
        'An account with this email address already exists.',
      );
      expect(await linkFor(name)).toBeNull();
      expect(
        await ctx.prisma.user.findUnique({ where: { id: local.id } }),
      ).toMatchObject({ emailVerified: false });
    },
  );

  it.each([
    [
      'unverified-local',
      [{ email: 'Unverified-Local@example.test', verified: false }],
      { email_verified: true },
    ],
    [
      'ambiguous',
      [
        { email: 'Ambiguous@example.test', verified: true },
        { email: 'AMBIGUOUS@example.test', verified: true },
      ],
      { email_verified: true },
    ],
    [
      'no-upstream-proof',
      [{ email: 'no-upstream-proof@example.test', verified: true }],
      {},
    ],
  ])(
    'refuses the existing email for %s without creating or linking an account',
    async (name, accounts, claims) => {
      for (const [index, account] of accounts.entries()) {
        const { passwordHash } = account.verified
          ? { passwordHash: undefined }
          : await ctx.prisma.user.findUniqueOrThrow({
              where: { id: seeded.user.id },
              select: { passwordHash: true },
            });
        await createUser(
          `${name}-${index}`,
          account.email,
          account.verified,
          passwordHash ?? undefined,
        );
      }
      tokenClaims = { email: `${name}@example.test`, ...claims };
      userinfo = { sub: name };
      const count = () =>
        ctx.prisma.user.count({ where: { realmId: seeded.realm.id } });
      const before = await count();

      const result = await signIn();
      expect(result.status).toBe(401);
      expect(result.text).toContain(
        'An account with this email address already exists.',
      );
      expect(result.text).toContain(
        'link the identity provider from the account page',
      );
      expect(await linkFor(name)).toBeNull();
      expect(await count()).toBe(before);
    },
  );

  it('uses verified ID-token profile claims, suffixes a taken username and leaves the Entra email unverified', async () => {
    await createUser('entra-user', null);
    await createUser('entra-user-1', null);
    userinfo = { sub: 'entra-first-login' };
    tokenClaims = {
      email: 'new-entra@example.test',
      preferred_username: 'entra-user',
      name: 'New User',
    };

    codeFrom((await signIn()).headers['location'], CLIENT_PARAMS.state);
    expect((await linkFor('entra-first-login'))?.user).toMatchObject({
      username: 'entra-user-2',
      email: 'new-entra@example.test',
      emailVerified: false,
      firstName: 'New',
      lastName: 'User',
    });
  });

  it.each([false, true])(
    'tries the provider subject after 20 taken usernames (fallback taken: %s)',
    async (taken) => {
      const subject = `suffix-limit-${taken}`;
      const base = `preferred-${taken}`;
      const fallback = `entra-${subject}`;
      userinfo = { sub: subject, preferred_username: base };
      const usernames = [
        base,
        ...Array.from({ length: 19 }, (_, index) => `${base}-${index + 1}`),
      ];
      if (taken) usernames.push(fallback);
      await ctx.prisma.user.createMany({
        data: usernames.map((username) => ({
          realmId: seeded.realm.id,
          username,
        })),
      });

      const result = await signIn();
      if (taken) {
        expect(result.status).toBe(409);
        expect(result.text).toContain(
          'Sign-in could not be completed. Please try again.',
        );
        expect(await linkFor(subject)).toBeNull();
      } else {
        codeFrom(result.headers['location'], CLIENT_PARAMS.state);
        expect((await linkFor(subject))?.user.username).toBe(fallback);
      }
    },
  );

  it('renders a translated cancellation and returns to the original sign-in request', async () => {
    const browser = new Browser(app);
    const { callback } = await start(browser);
    const description =
      '<em data-provider-error="untrusted">Provider detail</em>';
    const descriptionParam = new URLSearchParams({
      error_description: description,
    });
    const message =
      /<div class="auth-error-page">\s*<h2>[^<]*<\/h2>\s*<p>([^<]*)<\/p>/;
    const decodeUrl = (value: string) =>
      value.replaceAll('&#x3D;', '=').replaceAll('&amp;', '&');
    const cancelled = await browser.get(
      `${callback}&error=access_denied&${descriptionParam}&lang=ar`,
    );
    expect(cancelled.status).toBe(400);
    expect(cancelled.text).toContain('lang="ar" dir="rtl"');
    expect(message.exec(cancelled.text)?.[1]).toBe(
      'أُلغي تسجيل الدخول عبر مزوّد الهوية.',
    );
    expect(browser.jar.has(COOKIE)).toBe(true);

    const englishOption = /<option value="([^"]+)">English<\/option>/.exec(
      cancelled.text,
    )?.[1];
    expect(englishOption).toBeDefined();
    const english = await browser.get(decodeUrl(englishOption!));
    expect(english.status).toBe(400);
    expect(english.text).toContain('lang="en" dir="ltr"');
    expect(message.exec(english.text)?.[1]).toBe(
      'Sign-in with the identity provider was cancelled.',
    );
    for (const page of [cancelled, english]) {
      expect(page.text).not.toContain(description);
      expect(page.text).not.toContain(`&${descriptionParam}`);
    }
    expect(tokenRequests).toBe(0);

    const back =
      /href="(\/realms\/[^"?]+\/login\?[^"\s]+)" class="btn-secondary"/.exec(
        english.text,
      )?.[1];
    expect(back).toBeDefined();
    const href = decodeUrl(back!);
    expect(Object.fromEntries(new URL(href, ISSUER).searchParams)).toEqual({
      ...CLIENT_PARAMS,
      response_type: 'code',
    });
    expect((await browser.get(href)).status).toBe(200);
  });
});
