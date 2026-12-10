import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
  type JWTPayload,
} from 'jose';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { forgetCachedRealm } from './helpers/realm-cache';

const REALM = 'e2e-signed-requests';
const BASE = process.env['BASE_URL'] ?? 'http://localhost:3000';
const ISSUER = `${BASE}/realms/${REALM}`;
const OIDC = `/realms/${REALM}/protocol/openid-connect`;
const CALLBACK = 'http://localhost:3000/callback';
const DIRECT = 'jar-direct';
const PUSHED = 'jar-pushed';
const LEGACY = 'jar-optional';
const KID = 'client-ps256';

describe('Signed authorization requests (e2e)', () => {
  let ctx: TestContext;
  let app: INestApplication<App>;
  let realmId: string;
  let privateKey: CryptoKey;
  let publicJwk: JWK;

  const http = () => request(app.getHttpServer());
  const admin = (req: request.Test) =>
    req.set('x-admin-api-key', TEST_ADMIN_API_KEY);
  const authorization = (params: Record<string, string>) =>
    `${OIDC}/auth?${new URLSearchParams(params).toString()}`;
  const par = (body: Record<string, string>) =>
    http().post(`${OIDC}/ext/par/request`).type('form').send(body);

  function authorizationParams(clientId: string) {
    const verifier = randomBytes(32).toString('base64url');
    return {
      verifier,
      params: {
        client_id: clientId,
        response_type: 'code',
        redirect_uri: CALLBACK,
        scope: 'openid',
        state: randomUUID(),
        code_challenge: createHash('sha256')
          .update(verifier)
          .digest('base64url'),
        code_challenge_method: 'S256',
      },
    };
  }

  function signedRequest(
    params: Record<string, string>,
    overrides: JWTPayload = {},
  ) {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      ...params,
      iss: params.client_id,
      aud: ISSUER,
      nbf: now,
      exp: now + 120,
      ...overrides,
    })
      .setProtectedHeader({
        alg: 'PS256',
        kid: KID,
        typ: 'oauth-authz-req+jwt',
      })
      .sign(privateKey);
  }

  async function clientAssertion(clientId: string) {
    return {
      client_assertion_type:
        'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await new SignJWT({})
        .setProtectedHeader({ alg: 'PS256', kid: KID })
        .setIssuer(clientId)
        .setSubject(clientId)
        .setAudience(ISSUER)
        .setJti(randomUUID())
        .setIssuedAt()
        .setExpirationTime('90s')
        .sign(privateKey),
    };
  }

  async function loginAt(browser: Browser, location: string) {
    const page = await browser.get(location);
    expect(page.status).toBe(200);
    return browser.post(`/realms/${REALM}/login`, {
      ...Object.fromEntries(new URL(location, BASE).searchParams),
      username: 'testuser',
      password: 'TestPassword123!',
      _csrf: csrfFrom(page.text),
    });
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    realmId = (await ctx.seedTestRealm(REALM)).realm.id;
    const pair = await generateKeyPair('PS256', { extractable: true });
    privateKey = pair.privateKey;
    publicJwk = {
      ...(await exportJWK(pair.publicKey)),
      kid: KID,
      alg: 'PS256',
    };

    for (const clientId of [DIRECT, PUSHED, LEGACY]) {
      const res = await admin(http().post(`/admin/realms/${REALM}/clients`))
        .send({
          clientId,
          clientType: clientId === PUSHED ? 'CONFIDENTIAL' : 'PUBLIC',
          grantTypes: ['authorization_code'],
          redirectUris: [CALLBACK],
          ...(clientId !== LEGACY
            ? { jwks: { keys: [publicJwk] }, requireSignedRequestObject: true }
            : {}),
          ...(clientId === PUSHED
            ? {
                tokenEndpointAuthMethod: 'private_key_jwt',
                requirePushedAuthorizationRequests: true,
              }
            : {}),
        })
        .expect(201);
      expect(res.body.requireSignedRequestObject).toBe(clientId !== LEGACY);
    }
  }, 60_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it.each(['GET', 'POST'])(
    'uses the by-value request object at %s authorization',
    async (method) => {
      const { params, verifier } = authorizationParams(DIRECT);
      const browser = new Browser(app);
      const outside = {
        client_id: DIRECT,
        request: await signedRequest(params),
        state: 'outside',
        redirect_uri: 'https://outside.example/callback',
        prompt: 'none',
      };
      const res =
        method === 'GET'
          ? await browser.get(authorization(outside))
          : await browser.post(`${OIDC}/auth`, outside);
      expect(res.status).toBe(302);
      const location = String(res.headers['location']);
      expect(location).toContain(`/realms/${REALM}/login?`);
      const callback = new URL(
        String((await loginAt(browser, location)).headers['location']),
      );
      expect(callback.origin + callback.pathname).toBe(CALLBACK);
      expect(callback.searchParams.get('state')).toBe(params.state);

      const tokens = await http()
        .post(`${OIDC}/token`)
        .type('form')
        .send({
          client_id: DIRECT,
          grant_type: 'authorization_code',
          redirect_uri: CALLBACK,
          code: callback.searchParams.get('code'),
          code_verifier: verifier,
        })
        .expect(200);
      expect(tokens.body.id_token).toEqual(expect.any(String));
    },
  );

  it('authenticates a PS256 client assertion at PAR and uses only the signed authorization parameters', async () => {
    const { params } = authorizationParams(PUSHED);
    const res = await par({
      client_id: PUSHED,
      request: await signedRequest(params),
      ...(await clientAssertion(PUSHED)),
      redirect_uri: 'https://outside.example/callback',
      state: 'outside',
    }).expect(201);
    expect(res.body.expires_in).toBe(60);

    const browser = new Browser(app);
    const auth = await browser.get(
      authorization({
        client_id: PUSHED,
        request_uri: res.body.request_uri as string,
        state: 'from-browser',
      }),
    );
    expect(auth.status).toBe(302);
    const callback = new URL(
      String(
        (await loginAt(browser, String(auth.headers['location']))).headers[
          'location'
        ],
      ),
    );
    expect(callback.searchParams.get('code')).toBeTruthy();
    expect(callback.searchParams.get('state')).toBe(params.state);
  });

  it('rejects plain authorization and a sign-in without a verified request grant', async () => {
    const { params } = authorizationParams(DIRECT);
    const res = await http().get(authorization(params)).expect(302);
    expect(new URL(res.headers['location']).searchParams.get('error')).toBe(
      'invalid_request',
    );

    const browser = new Browser(app);
    const login = `/realms/${REALM}/login?${new URLSearchParams(params).toString()}`;
    const outcome = await loginAt(browser, login);
    expect(String(outcome.headers['location'] ?? '')).not.toContain('code=');
    expect(
      await ctx.prisma.authorizationCode.count({
        where: { codeChallenge: params.code_challenge },
      }),
    ).toBe(0);
  });

  it('rejects unsigned PAR and a by-value request when the client requires signed PAR', async () => {
    const { params } = authorizationParams(PUSHED);
    const res = await par({
      ...params,
      ...(await clientAssertion(PUSHED)),
    }).expect(400);
    expect(res.body.error).toBe('invalid_request');
    const rejected = await http()
      .get(
        authorization({
          client_id: PUSHED,
          request: await signedRequest(params),
        }),
      )
      .expect(302);
    expect(
      new URL(rejected.headers['location']).searchParams.get('error'),
    ).toBe('invalid_request');
  });

  it('rejects an invalid object and a non-PAR request URI', async () => {
    const { params } = authorizationParams(DIRECT);
    const wrongClient = await signedRequest(params, { client_id: 'other' });
    const rejected = await par({
      client_id: DIRECT,
      request: wrongClient,
    }).expect(400);
    expect(rejected.body.error).toBe('invalid_request_object');
    await http()
      .get(authorization({ client_id: DIRECT, request: wrongClient }))
      .expect(400);
    await http()
      .get(
        authorization({
          client_id: DIRECT,
          request_uri: 'https://app.example/request.jwt',
        }),
      )
      .expect(400);
  });

  it('round-trips the DCR requirement with registered public keys', async () => {
    await ctx.prisma.realm.update({
      where: { id: realmId },
      data: {
        clientRegistrationEnabled: true,
        clientRegistrationOpen: true,
        clientRegistrationRedirectHosts: ['app.example'],
      },
    });
    await forgetCachedRealm({ id: realmId, name: REALM });
    const res = await http()
      .post(`/realms/${REALM}/clients-registrations/openid-connect`)
      .send({
        redirect_uris: ['https://app.example/callback'],
        jwks: { keys: [publicJwk] },
        require_signed_request_object: true,
      })
      .expect(201);
    expect(res.body.require_signed_request_object).toBe(true);
    await admin(
      http().get(`/admin/realms/${REALM}/clients/${res.body.client_id}`),
    )
      .expect(200)
      .expect(({ body }) => expect(body.requireSignedRequestObject).toBe(true));
  });

  it('keeps the PAR default and bounds both admin input and a legacy value', async () => {
    const { params } = authorizationParams(LEGACY);
    expect((await par(params).expect(201)).body.expires_in).toBe(60);
    await admin(http().put(`/admin/realms/${REALM}`))
      .send({ parRequestUriLifespan: 600 })
      .expect(400);
    await admin(http().put(`/admin/realms/${REALM}`))
      .send({ parRequestUriLifespan: 599 })
      .expect(200);
    await forgetCachedRealm({ id: realmId, name: REALM });
    expect((await par(params).expect(201)).body.expires_in).toBe(599);

    await ctx.prisma.realm.update({
      where: { id: realmId },
      data: { parRequestUriLifespan: 600 },
    });
    await forgetCachedRealm({ id: realmId, name: REALM });
    expect((await par(params).expect(201)).body.expires_in).toBe(599);
    const plain = await http().get(authorization(params)).expect(302);
    expect(plain.headers['location']).toContain(`/realms/${REALM}/login?`);
  });
});
