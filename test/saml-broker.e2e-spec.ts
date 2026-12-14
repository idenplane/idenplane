import type { INestApplication } from '@nestjs/common';
import { inflateRawSync } from 'zlib';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { Browser, useThemeViews } from './helpers/browser';
import {
  REDIRECT_URI,
  TXN_COOKIE,
  authorizeUrl,
  bindRealm,
  codeFrom,
  createFlow,
  createUser,
  withRuntimeEnv,
  type Steps,
} from './helpers/auth-flow';
import {
  encodeResponse,
  makeFakeIdp,
  newId,
  responseXml,
  type FakeIdp,
  type FakeResponseOptions,
} from '../src/broker/saml/__mocks__/fake-saml-idp';
import { spEndpoints } from '../src/broker/saml/saml-sp-messages';
import {
  buildLogoutRequest,
  buildLogoutResponse,
  readLogoutRequest,
  redirectBindingUrl,
} from '../src/saml/saml-messages';
import { parseStrictXml } from '../src/saml/saml-request-verifier';
import { SAML_BROKER_COOKIE } from '../src/broker/saml/saml-broker.service';
import { routeSafeHttpThroughFetch } from './helpers/safe-http-via-fetch';

/**
 * Sign-in through a SAML 2.0 identity provider (Idenplane as the SP), end
 * to end: the login page's button → the start link → an AuthnRequest to a
 * fake IdP → a Response signed with the IdP's test key posted to the ACS →
 * back in the browser that started → signed in, linked, code issued. Also:
 * replay, another browser, account linking by trusted email, a flow's
 * `social` step, and the SP metadata. Then encrypted assertions and Single
 * Logout in both directions.
 */
describe('SAML identity-provider broker (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let idp: FakeIdp;
  let userSeq = 0;

  const REALM = 'e2e-saml-broker';
  const ALIAS = 'okta';
  const SSO_URL = 'https://idp.example.test/saml/sso';
  const sp = () =>
    spEndpoints(
      process.env['BASE_URL'] ?? 'http://localhost:3000',
      REALM,
      ALIAS,
    );

  beforeAll(async () => {
    idp = await makeFakeIdp('https://idp.example.test/saml');
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
    await ctx.prisma.identityProvider.create({
      data: {
        realmId: seeded.realm.id,
        alias: ALIAS,
        displayName: 'Okta SAML',
        providerType: 'saml',
        clientId: '',
        clientSecret: '',
        authorizationUrl: '',
        tokenUrl: '',
        defaultScopes: '',
        trustEmail: true,
        samlConfig: {
          entityId: idp.entityId,
          ssoUrl: SSO_URL,
          ssoBinding: 'redirect',
          signingCertificates: [idp.certificatePem],
          nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
          signAuthnRequests: true,
          wantAssertionsSigned: true,
          wantResponseSigned: false,
          allowSha1: false,
          sloUrl: null,
          clockSkewSeconds: 60,
          subjectAttribute: null,
          usernameSource: 'email',
          attributes: {},
        },
      },
    });
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  /** /auth → the login page → the SAML button → the IdP; returns the request. */
  const toIdp = async (browser: Browser) => {
    const auth = await browser.get(authorizeUrl(REALM));
    expect(auth.status).toBe(302);
    const page = await browser.get(auth.headers['location'] as string);
    expect(page.status).toBe(200);
    const button = new RegExp(
      `href="(/realms/${REALM}/broker/${ALIAS}/login[^"]*)"`,
    ).exec(page.text);
    expect(button).not.toBeNull();
    const href = (button as RegExpExecArray)[1]
      .replaceAll('&#x3D;', '=')
      .replaceAll('&amp;', '&');
    return startAtIdp(browser, href);
  };

  /** The broker login link → the start link → the AuthnRequest at the IdP. */
  const startAtIdp = async (browser: Browser, loginHref: string) => {
    const toStart = await browser.get(loginHref);
    expect(toStart.status).toBe(302);
    const startUrl = toStart.headers['location'] as string;
    expect(startUrl).toMatch(
      new RegExp(`^/realms/${REALM}/broker/${ALIAS}/saml/start\\?h=`),
    );
    const toIdpRes = await browser.get(startUrl);
    expect(toIdpRes.status).toBe(302);
    expect(browser.jar.has(SAML_BROKER_COOKIE)).toBe(true);
    expect(browser.raw.get(SAML_BROKER_COOKIE)).toMatch(/HttpOnly/i);
    expect(browser.raw.get(SAML_BROKER_COOKIE)).toMatch(/SameSite=Lax/i);
    const url = new URL(toIdpRes.headers['location'] as string);
    expect(`${url.origin}${url.pathname}`).toBe(SSO_URL);
    expect(url.searchParams.get('SigAlg')).toBe(
      'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    );
    expect(url.searchParams.get('Signature')).toBeTruthy();
    const xml = inflateRawSync(
      Buffer.from(url.searchParams.get('SAMLRequest') as string, 'base64'),
    ).toString('utf-8');
    expect(xml).toContain(`AssertionConsumerServiceURL="${sp().acsUrl}"`);
    expect(xml).toContain(`<saml:Issuer>${sp().entityId}</saml:Issuer>`);
    return {
      requestId: /ID="([^"]+)"/.exec(xml)![1],
      relayState: url.searchParams.get('RelayState') as string,
    };
  };

  /** What the fake IdP posts back for `requestId`. */
  const idpResponse = (
    requestId: string,
    over: Partial<FakeResponseOptions> = {},
  ) =>
    encodeResponse(
      responseXml({
        idp,
        spEntityId: sp().entityId,
        acsUrl: sp().acsUrl,
        requestId,
        attributes: {
          email: ['jane.saml@example.test'],
          firstName: ['Jane'],
          lastName: ['Saml'],
        },
        ...over,
      }),
    );

  /** The IdP's cross-site POST: it carries no cookies. */
  const postToAcs = (samlResponse: string, relayState: string) =>
    request(app.getHttpServer())
      .post(`/realms/${REALM}/broker/${ALIAS}/saml/acs`)
      .type('form')
      .send({ SAMLResponse: samlResponse, RelayState: relayState });

  it('publishes the SP metadata with the entity ID, ACS URL and signing certificate', async () => {
    const res = await request(app.getHttpServer()).get(
      `/realms/${REALM}/broker/${ALIAS}/saml/metadata`,
    );
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/samlmetadata\+xml/);
    expect(res.text).toContain(`entityID="${sp().entityId}"`);
    expect(res.text).toContain(`Location="${sp().acsUrl}"`);
    expect(res.text).toMatch(/<ds:X509Certificate>[A-Za-z0-9+/=]{200,}</);
    expect(res.text).toContain('AuthnRequestsSigned="true"');
  });

  it('keeps the MFA challenge on the provider return and offers the enrolled passkey', async () => {
    const user = await createUser(
      ctx.prisma,
      seeded.realm.id,
      `passkey-broker-${++userSeq}`,
    );
    const where = { id: seeded.realm.id };
    const old = await ctx.prisma.realm.findUniqueOrThrow({
      where,
      select: { webAuthnEnabled: true, webAuthnMfaEnabled: true },
    });
    await ctx.prisma.realm.update({
      where,
      data: { webAuthnEnabled: true, webAuthnMfaEnabled: true },
    });
    await ctx.prisma.webAuthnCredential.create({
      data: {
        userId: user.id,
        realmId: seeded.realm.id,
        credentialId: 'saml-broker-mfa-passkey',
        publicKey: Buffer.from('test-passkey'),
        transports: ['internal'],
        deviceType: 'singleDevice',
      },
    });
    try {
      const browser = new Browser(app);
      const { requestId, relayState } = await toIdp(browser);
      const acs = await postToAcs(
        idpResponse(requestId, {
          nameId: 'passkey-broker-subject',
          attributes: { email: [user.email!] },
        }),
        relayState,
      );
      expect(acs.status).toBe(303);
      const callback = await browser.get(acs.headers['location']);
      expect(callback.headers['location']).toBe(`/realms/${REALM}/totp`);
      expect(browser.raw.get('IDENPLANE_MFA_CHALLENGE')).toMatch(
        /SameSite=Lax/i,
      );
      const page = await browser.get(callback.headers['location']);
      expect(page.status).toBe(200);
      expect(page.text).toContain('totp/webauthn/options');
    } finally {
      await ctx.prisma.realm.update({ where, data: old });
    }
  });

  it('keeps the enrolment cookie on the provider return when the realm requires MFA', async () => {
    const user = await createUser(
      ctx.prisma,
      seeded.realm.id,
      `enrol-broker-${++userSeq}`,
    );
    const where = { id: seeded.realm.id };
    const old = await ctx.prisma.realm.findUniqueOrThrow({
      where,
      select: { mfaRequired: true },
    });
    await ctx.prisma.realm.update({ where, data: { mfaRequired: true } });
    try {
      const browser = new Browser(app);
      const { requestId, relayState } = await toIdp(browser);
      const acs = await postToAcs(
        idpResponse(requestId, {
          nameId: 'enrol-broker-subject',
          attributes: { email: [user.email!] },
        }),
        relayState,
      );
      expect(acs.status).toBe(303);
      const callback = await browser.get(acs.headers['location']);
      expect(callback.headers['location']).toContain(
        `/realms/${REALM}/account/totp-setup`,
      );
      expect(browser.raw.get('IDENPLANE_MFA_ENROLLMENT')).toMatch(
        /SameSite=Lax/i,
      );
      expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
      const setup = await browser.get(callback.headers['location']);
      expect(setup.status).toBe(200);
      expect(setup.text).toContain('/account/totp-setup');
    } finally {
      await ctx.prisma.realm.update({ where, data: old });
    }
  });

  it('signs a new user in through the IdP and links the account', async () => {
    const browser = new Browser(app);
    const { requestId, relayState } = await toIdp(browser);

    const acs = await postToAcs(
      idpResponse(requestId, { nameId: 'okta-user-1' }),
      relayState,
    );
    expect(acs.status).toBe(303);
    const complete = acs.headers['location'] as string;
    expect(complete).toMatch(
      new RegExp(`^/realms/${REALM}/broker/${ALIAS}/saml/complete\\?id=`),
    );

    const back = await browser.get(complete);
    const code = codeFrom(back.headers['location']);
    expect(browser.jar.has(SAML_BROKER_COOKIE)).toBe(false);

    const link = await ctx.prisma.federatedIdentity.findFirst({
      where: { externalUserId: 'okta-user-1' },
      include: { user: true },
    });
    expect(link?.user).toMatchObject({
      realmId: seeded.realm.id,
      email: 'jane.saml@example.test',
      emailVerified: true,
      firstName: 'Jane',
      lastName: 'Saml',
    });

    const token = await request(app.getHttpServer())
      .post(`/realms/${REALM}/protocol/openid-connect/token`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: 'test-client',
        client_secret: 'test-client-secret',
      });
    expect(token.status).toBe(200);
    expect(token.body.access_token).toBeTruthy();

    // Signing in again uses the same account.
    const again = new Browser(app);
    const second = await toIdp(again);
    const acs2 = await postToAcs(
      idpResponse(second.requestId, { nameId: 'okta-user-1' }),
      second.relayState,
    );
    codeFrom(
      (await again.get(acs2.headers['location'] as string)).headers['location'],
    );
    expect(
      await ctx.prisma.federatedIdentity.count({
        where: { externalUserId: 'okta-user-1' },
      }),
    ).toBe(1);
  });

  it('links an existing account by its trusted email address', async () => {
    const user = await createUser(
      ctx.prisma,
      seeded.realm.id,
      `saml-user-${++userSeq}`,
    );
    const browser = new Browser(app);
    const { requestId, relayState } = await toIdp(browser);
    const acs = await postToAcs(
      idpResponse(requestId, {
        nameId: 'okta-existing-1',
        attributes: { email: [user.email as string] },
      }),
      relayState,
    );
    codeFrom(
      (await browser.get(acs.headers['location'] as string)).headers[
        'location'
      ],
    );
    const link = await ctx.prisma.federatedIdentity.findFirst({
      where: { externalUserId: 'okta-existing-1' },
    });
    expect(link?.userId).toBe(user.id);
  });

  it("applies the provider's mappers: an IdP group grants a role and a group, and FORCE takes them back", async () => {
    const admin = (method: 'get' | 'post' | 'delete', path: string) =>
      request(app.getHttpServer())
        [method](
          `/admin/realms/${REALM}/identity-providers/${ALIAS}/mappers${path}`,
        )
        .set('x-admin-api-key', TEST_ADMIN_API_KEY);
    const role = await ctx.prisma.role.create({
      data: { realmId: seeded.realm.id, name: 'engineer' },
    });
    const group = await ctx.prisma.group.create({
      data: { realmId: seeded.realm.id, name: 'engineering' },
    });
    const roleMapper = await admin('post', '')
      .send({
        name: 'eng-role',
        mapperType: 'role',
        claim: 'memberOf',
        claimValue: 'cn=engineering',
        target: 'engineer',
      })
      .expect(201);
    expect(roleMapper.body).toMatchObject({ syncMode: 'FORCE' });
    await admin('post', '')
      .send({
        name: 'eng-group',
        mapperType: 'group',
        claim: 'memberOf',
        claimValue: 'cn=engineering',
        target: 'engineering',
      })
      .expect(201);
    // A role the realm does not have, and a duplicate name, are refused.
    await admin('post', '')
      .send({ name: 'x', mapperType: 'role', target: 'no-such-role' })
      .expect(400);
    await admin('post', '')
      .send({ name: 'eng-role', mapperType: 'role', target: 'engineer' })
      .expect(409);
    expect((await admin('get', '').expect(200)).body).toHaveLength(2);

    const signIn = async (memberOf: string[]) => {
      const browser = new Browser(app);
      const { requestId, relayState } = await toIdp(browser);
      const acs = await postToAcs(
        idpResponse(requestId, {
          nameId: 'okta-mapped-1',
          attributes: { email: ['mapped.saml@example.test'], memberOf },
        }),
        relayState,
      );
      codeFrom(
        (await browser.get(acs.headers['location'] as string)).headers[
          'location'
        ],
      );
      const link = await ctx.prisma.federatedIdentity.findFirstOrThrow({
        where: { externalUserId: 'okta-mapped-1' },
      });
      const [roles, groups] = await Promise.all([
        ctx.prisma.userRole.count({
          where: { userId: link.userId, roleId: role.id },
        }),
        ctx.prisma.userGroup.count({
          where: { userId: link.userId, groupId: group.id },
        }),
      ]);
      return { roles, groups };
    };

    try {
      expect(await signIn(['cn=engineering', 'cn=all'])).toEqual({
        roles: 1,
        groups: 1,
      });
      expect(await signIn(['cn=all'])).toEqual({ roles: 0, groups: 0 });
    } finally {
      for (const m of (await admin('get', '').expect(200)).body as {
        id: string;
      }[]) {
        await admin('delete', `/${m.id}`).expect(204);
      }
    }
  });

  it('refuses a replayed response', async () => {
    const browser = new Browser(app);
    const { requestId, relayState } = await toIdp(browser);
    const posted = idpResponse(requestId, { nameId: 'okta-replay' });
    expect((await postToAcs(posted, relayState)).status).toBe(303);
    const replay = await postToAcs(posted, relayState);
    expect(replay.status).toBe(400);
    expect(replay.text).toMatch(/already completed/);
  });

  it('refuses a response signed by another key, an XSW-tampered one and one for another request', async () => {
    const other = await makeFakeIdp(idp.entityId);
    const browser = new Browser(app);
    const { requestId, relayState } = await toIdp(browser);

    const forged = await postToAcs(
      idpResponse(requestId, { signingKeyPem: other.privateKeyPem }),
      relayState,
    );
    expect(forged.status).toBe(401);
    expect(forged.text).toMatch(/signature is not valid/);

    const tampered = await postToAcs(
      encodeResponse(
        Buffer.from(idpResponse(requestId), 'base64')
          .toString('utf-8')
          .replace('user-123', 'admin'),
      ),
      relayState,
    );
    expect(tampered.status).toBe(401);

    const otherRequest = await postToAcs(
      idpResponse('_not-our-request'),
      relayState,
    );
    expect(otherRequest.status).toBe(401);

    // The sign-in still works with the real answer.
    const ok = await postToAcs(idpResponse(requestId), relayState);
    expect(ok.status).toBe(303);
  });

  it('only the browser that started can finish the sign-in', async () => {
    const browser = new Browser(app);
    const { requestId, relayState } = await toIdp(browser);
    const acs = await postToAcs(
      idpResponse(requestId, { nameId: 'okta-csrf' }),
      relayState,
    );
    const elsewhere = await new Browser(app).get(
      acs.headers['location'] as string,
    );
    expect(elsewhere.status).toBe(403);
    expect(
      await ctx.prisma.federatedIdentity.count({
        where: { externalUserId: 'okta-csrf' },
      }),
    ).toBe(0);
  });

  it('accepts a response larger than the 100 KB default form limit', async () => {
    const browser = new Browser(app);
    const { requestId, relayState } = await toIdp(browser);
    // Entra ID and ADFS can send hundreds of group claims.
    const groups = Array.from(
      { length: 2500 },
      (_, i) => `cn=group-${i},ou=groups,dc=corp,dc=example,dc=test`,
    );
    const big = idpResponse(requestId, {
      nameId: 'okta-big',
      attributes: { email: ['big.saml@example.test'], groups },
    });
    expect(big.length).toBeGreaterThan(150 * 1024);
    const acs = await postToAcs(big, relayState);
    expect(acs.status).toBe(303);
    codeFrom(
      (await browser.get(acs.headers['location'] as string)).headers[
        'location'
      ],
    );
  });

  it('keeps the 100 KB form limit on other routes', async () => {
    const res = await request(app.getHttpServer())
      .post(`/realms/${REALM}/broker/${ALIAS}/saml/complete`)
      .type('form')
      .send({ x: 'a'.repeat(200 * 1024) });
    expect(res.status).toBe(413);
  });

  it('refuses an account already linked to the provider with another subject, and records it', async () => {
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { eventsEnabled: true },
    });
    try {
      const user = await createUser(
        ctx.prisma,
        seeded.realm.id,
        `saml-user-${++userSeq}`,
      );
      const signIn = async (nameId: string) => {
        const browser = new Browser(app);
        const { requestId, relayState } = await toIdp(browser);
        const acs = await postToAcs(
          idpResponse(requestId, {
            nameId,
            attributes: { email: [user.email as string] },
          }),
          relayState,
        );
        return browser.get(acs.headers['location'] as string);
      };
      codeFrom((await signIn('okta-first-subject')).headers['location']);

      // The IdP now sends another subject for the same address (a changed
      // NameID format, or another IdP account with that email).
      const second = await signIn('okta-second-subject');
      expect(second.status).toBe(409);
      expect(second.text).toMatch(
        /already linked to Okta SAML through a different/,
      );
      const links = await ctx.prisma.federatedIdentity.findMany({
        where: { userId: user.id },
      });
      expect(links.map((l) => l.externalUserId)).toEqual([
        'okta-first-subject',
      ]);
      const findEvent = () =>
        ctx.prisma.loginEvent.findFirst({
          where: {
            realmId: seeded.realm.id,
            userId: user.id,
            error: 'federated_identity_conflict',
          },
        });
      const deadline = Date.now() + 3000;
      let event = await findEvent();
      while (!event && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        event = await findEvent();
      }
      expect(event?.type).toBe('LOGIN_ERROR');
      expect(event?.details).toMatchObject({
        identityProvider: ALIAS,
        providerType: 'saml',
        externalUserId: 'okta-second-subject',
        linkedExternalUserId: 'okta-first-subject',
        username: expect.any(String),
      });
    } finally {
      await ctx.prisma.realm.update({
        where: { id: seeded.realm.id },
        data: { eventsEnabled: false },
      });
    }
  });

  it('OIDC too: an account linked to the provider with another subject gets a 409, not a 500', async () => {
    const OIDC = 'mockoidc';
    const IDP_BASE = 'https://oidc.example.test';
    await ctx.prisma.identityProvider.create({
      data: {
        realmId: seeded.realm.id,
        alias: OIDC,
        displayName: 'Mock OIDC',
        clientId: 'idenplane',
        clientSecret: 'idp-secret',
        authorizationUrl: `${IDP_BASE}/authorize`,
        tokenUrl: `${IDP_BASE}/token`,
        userinfoUrl: `${IDP_BASE}/userinfo`,
        trustEmail: true,
      },
    });
    const user = await createUser(
      ctx.prisma,
      seeded.realm.id,
      `oidc-user-${++userSeq}`,
    );
    const realFetch = global.fetch;
    let sub = 'oidc-first';
    const restoreSafeHttp = routeSafeHttpThroughFetch();
    const spy = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${IDP_BASE}/token`) {
          return new Response(JSON.stringify({ access_token: 'at' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url === `${IDP_BASE}/userinfo`) {
          return new Response(
            JSON.stringify({ sub, email: user.email, email_verified: true }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return realFetch(input, init);
      });
    try {
      const signIn = async () => {
        const browser = new Browser(app);
        const qs = new URLSearchParams({
          client_id: 'test-client',
          redirect_uri: REDIRECT_URI,
          scope: 'openid',
          state: 'xyz',
        });
        const toIdp = await browser.get(
          `/realms/${REALM}/broker/${OIDC}/login?${qs.toString()}`,
        );
        const state = new URL(
          toIdp.headers['location'] as string,
        ).searchParams.get('state') as string;
        return browser.get(
          `/realms/${REALM}/broker/${OIDC}/callback?code=c&state=${encodeURIComponent(state)}`,
        );
      };
      codeFrom((await signIn()).headers['location']);
      sub = 'oidc-second';
      const second = await signIn();
      expect(second.status).toBe(409);
      expect(second.text).toMatch(/already linked to Mock OIDC/);
      const links = await ctx.prisma.federatedIdentity.findMany({
        where: { userId: user.id },
      });
      expect(links.map((l) => l.externalUserId)).toEqual(['oidc-first']);
    } finally {
      spy.mockRestore();
      restoreSafeHttp();
    }
  });

  it('refuses an unsolicited (IdP-initiated) response', async () => {
    const res = await postToAcs(idpResponse('_x', { inResponseTo: null }), '');
    expect(res.status).toBe(400);
    expect(res.text).toMatch(/IdP-initiated/);
  });

  describe('as a social step of a custom flow', () => {
    let restoreEnv: () => void;
    beforeAll(() => {
      restoreEnv = withRuntimeEnv('true');
    });
    afterAll(async () => {
      restoreEnv();
      await bindRealm(ctx.prisma, seeded.realm.id, null, false);
    });

    it('comes back into the login transaction', async () => {
      const steps: Steps = [
        {
          id: 'social',
          type: 'social',
          required: true,
          order: 1,
          config: { providerAlias: ALIAS },
        },
      ];
      const flow = await createFlow(
        ctx.prisma,
        seeded.realm.id,
        'saml-social',
        steps,
      );
      await bindRealm(ctx.prisma, seeded.realm.id, flow.id);

      const browser = new Browser(app);
      const auth = await browser.get(authorizeUrl(REALM));
      expect(auth.headers['location']).toBe(`/realms/${REALM}/login`);
      expect(browser.jar.has(TXN_COOKIE)).toBe(true);
      const page = await browser.get(`/realms/${REALM}/login`);
      expect(page.text).toContain('Okta SAML');

      const { requestId, relayState } = await startAtIdp(
        browser,
        `/realms/${REALM}/broker/${ALIAS}/login`,
      );
      const acs = await postToAcs(
        idpResponse(requestId, {
          nameId: 'okta-flow-1',
          attributes: { email: ['flow.user@example.test'] },
        }),
        relayState,
      );
      expect(acs.status).toBe(303);
      const back = await browser.get(acs.headers['location'] as string);
      codeFrom(back.headers['location']);
      expect(
        await ctx.prisma.federatedIdentity.count({
          where: { externalUserId: 'okta-flow-1' },
        }),
      ).toBe(1);
    });
  });

  describe('encrypted assertions and Single Logout', () => {
    const IDP_SLO = 'https://idp.example.test/saml/slo';
    let encryptionCertificatePem: string;

    beforeAll(async () => {
      const provider = await ctx.prisma.identityProvider.findFirstOrThrow({
        where: { realmId: seeded.realm.id, alias: ALIAS },
      });
      await ctx.prisma.identityProvider.update({
        where: { id: provider.id },
        data: {
          samlConfig: {
            ...(provider.samlConfig as Record<string, unknown>),
            wantAssertionsEncrypted: true,
            sloUrl: IDP_SLO,
            sloBinding: 'redirect',
          },
        },
      });
      const metadata = await request(app.getHttpServer()).get(
        `/realms/${REALM}/broker/${ALIAS}/saml/metadata`,
      );
      expect(metadata.text).toContain(
        `<md:SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${sp().sloUrl}"/>`,
      );
      const body =
        /<md:KeyDescriptor use="encryption">[\s\S]*?<ds:X509Certificate>([^<]+)</.exec(
          metadata.text,
        )![1];
      encryptionCertificatePem = `-----BEGIN CERTIFICATE-----\n${body.trim()}\n-----END CERTIFICATE-----\n`;
    });

    /** An encrypted sign-in; returns the browser, signed in. */
    const signInEncrypted = async (nameId: string) => {
      const browser = new Browser(app);
      const { requestId, relayState } = await toIdp(browser);
      // A plain assertion is refused: this provider requires encryption.
      const plain = await postToAcs(
        idpResponse(requestId, { nameId }),
        relayState,
      );
      expect(plain.status).toBe(401);
      const again = await toIdp(browser);
      const acs = await postToAcs(
        idpResponse(again.requestId, {
          nameId,
          assertionId: `_sess-${nameId}`,
          attributes: { email: [`${nameId}@example.test`] },
          encrypt: { certificatePem: encryptionCertificatePem },
        }),
        again.relayState,
      );
      expect(acs.status).toBe(303);
      codeFrom(
        (await browser.get(acs.headers['location'] as string)).headers[
          'location'
        ],
      );
      expect(browser.jar.has('IDENPLANE_SESSION')).toBe(true);
      return browser;
    };

    it('signs in with an encrypted assertion, then signs out at the IdP too (SP-initiated)', async () => {
      const browser = await signInEncrypted('okta-slo-1');
      const upstream = await ctx.prisma.samlBrokerSession.findFirst({
        where: { nameId: 'okta-slo-1' },
      });
      expect(upstream).toMatchObject({
        sessionIndex: '_sess-okta-slo-1',
        bindingHash: null,
      });
      expect(upstream?.loginSessionId).toBeTruthy();

      const out = await browser.get(`/realms/${REALM}/account/logout`);
      expect(out.status).toBe(302);
      const url = new URL(out.headers['location'] as string);
      expect(`${url.origin}${url.pathname}`).toBe(IDP_SLO);
      expect(url.searchParams.get('Signature')).toBeTruthy();
      const logoutRequest = readLogoutRequest(
        parseStrictXml(
          inflateRawSync(
            Buffer.from(
              url.searchParams.get('SAMLRequest') as string,
              'base64',
            ),
          ).toString('utf-8'),
        ).documentElement,
      );
      expect(logoutRequest).toMatchObject({
        issuer: sp().entityId,
        nameId: 'okta-slo-1',
        sessionIndexes: ['_sess-okta-slo-1'],
      });
      // The Idenplane session has already ended.
      expect(
        await ctx.prisma.loginSession.count({
          where: { id: upstream!.loginSessionId! },
        }),
      ).toBe(0);

      // The IdP answers; the browser lands on the signed-out page.
      const answer = new URL(
        redirectBindingUrl({
          url: sp().sloUrl,
          parameter: 'SAMLResponse',
          xml: buildLogoutResponse({
            id: newId(),
            issueInstant: new Date(),
            issuer: idp.entityId,
            destination: sp().sloUrl,
            inResponseTo: logoutRequest.id,
            statusCode: 'urn:oasis:names:tc:SAML:2.0:status:Success',
          }),
          relayState: url.searchParams.get('RelayState'),
          privateKeyPem: idp.privateKeyPem,
        }),
      );
      const done = await browser.get(`${answer.pathname}${answer.search}`);
      expect(done.status).toBe(303);
      expect(done.headers['location']).toBe(
        `/realms/${REALM}/login?signedOut=1`,
      );
    });

    it('ends the session when the IdP signs the user out (IdP-initiated)', async () => {
      const browser = await signInEncrypted('okta-slo-2');
      const upstream = await ctx.prisma.samlBrokerSession.findFirstOrThrow({
        where: { nameId: 'okta-slo-2' },
      });
      const logoutRequest = (signedBy: string) =>
        new URL(
          redirectBindingUrl({
            url: sp().sloUrl,
            parameter: 'SAMLRequest',
            xml: buildLogoutRequest({
              id: newId(),
              issueInstant: new Date(),
              issuer: idp.entityId,
              destination: sp().sloUrl,
              nameId: 'okta-slo-2',
              nameIdFormat:
                'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
              sessionIndex: '_sess-okta-slo-2',
            }),
            relayState: 'idp-state',
            privateKeyPem: signedBy,
          }),
        );

      // Signed by someone else: refused, the session stays.
      const forged = logoutRequest((await makeFakeIdp()).privateKeyPem);
      const refused = await request(app.getHttpServer()).get(
        `${forged.pathname}${forged.search}`,
      );
      expect(refused.status).toBe(400);
      expect(
        await ctx.prisma.loginSession.count({
          where: { id: upstream.loginSessionId! },
        }),
      ).toBe(1);

      // From the IdP (a cross-site navigation in the same browser).
      const genuine = logoutRequest(idp.privateKeyPem);
      const res = await browser.get(`${genuine.pathname}${genuine.search}`);
      expect(res.status).toBe(302);
      const back = new URL(res.headers['location'] as string);
      expect(`${back.origin}${back.pathname}`).toBe(IDP_SLO);
      expect(back.searchParams.get('RelayState')).toBe('idp-state');
      expect(back.searchParams.get('Signature')).toBeTruthy();
      const xml = inflateRawSync(
        Buffer.from(back.searchParams.get('SAMLResponse') as string, 'base64'),
      ).toString('utf-8');
      expect(xml).toContain('urn:oasis:names:tc:SAML:2.0:status:Success');
      expect(
        await ctx.prisma.loginSession.count({
          where: { id: upstream.loginSessionId! },
        }),
      ).toBe(0);
      expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
    });
  });
});
