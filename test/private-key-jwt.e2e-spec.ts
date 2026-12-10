import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { ClientJwksService } from '../src/client-auth/client-jwks.service.js';

const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const REDIRECT_URI = 'http://localhost:3000/callback';
const PASSWORD = 'TestPassword123!';

/**
 * private_key_jwt (RFC 7523 §2.2) end to end, with real key pairs: one
 * client registers an inline JWK Set, another a jwks_uri served by a local
 * HTTP server. Both get tokens with client_credentials and
 * authorization_code, use introspection and revocation, and a replayed
 * assertion is refused.
 */
describe('private_key_jwt client authentication (e2e)', () => {
  let ctx: TestContext;
  let app: INestApplication<App>;
  let seeded: SeededRealm;
  let base: string;
  let tokenAudience: string;
  let issuer: string;
  let inlineKey: CryptoKey;
  let inlineJwk: JWK;
  let remoteKey: CryptoKey;
  let remoteJwks: { keys: JWK[] };
  let jwksServer: Server;
  let jwksUri: string;
  let jwksFetches = 0;

  const REALM = 'e2e-private-key-jwt';
  const http = () => request(app.getHttpServer());
  const admin = (method: 'post' | 'put' | 'get', path: string) =>
    http()
      [method](`/admin/realms/${REALM}${path}`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY);

  interface AssertionOptions {
    clientId: string;
    key: CryptoKey;
    alg: 'ES256' | 'RS256' | 'PS256';
    kid: string;
    aud?: string;
    claims?: Record<string, unknown>;
  }

  const assertion = ({
    clientId,
    key,
    alg,
    kid,
    aud,
    claims = {},
  }: AssertionOptions) => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      iss: clientId,
      sub: clientId,
      aud: aud ?? tokenAudience,
      jti: randomUUID(),
      iat: now,
      exp: now + 60,
      ...claims,
    })
      .setProtectedHeader({ alg, kid })
      .sign(key);
  };

  const inline = (patch: Partial<AssertionOptions> = {}) =>
    assertion({
      clientId: 'pk-inline',
      key: inlineKey,
      alg: 'ES256',
      kid: 'inline-1',
      ...patch,
    });
  const remote = (patch: Partial<AssertionOptions> = {}) =>
    assertion({
      clientId: 'pk-remote',
      key: remoteKey,
      alg: 'PS256',
      kid: 'remote-1',
      ...patch,
    });

  const token = (form: Record<string, string>) =>
    http().post(`${base}/token`).type('form').send(form);

  const clientCredentials = async (
    clientAssertion: string,
    clientId?: string,
  ) =>
    token({
      grant_type: 'client_credentials',
      ...(clientId ? { client_id: clientId } : {}),
      client_assertion_type: ASSERTION_TYPE,
      client_assertion: clientAssertion,
    });

  /** Signs testuser in through the hosted login; returns the code. */
  const signIn = async (clientId: string): Promise<string> => {
    const browser = new Browser(app);
    const query = {
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: 'openid',
      state: 'xyz',
    };
    const page = await browser.get(
      `/realms/${REALM}/login?${new URLSearchParams(query).toString()}`,
    );
    expect(page.status).toBe(200);
    const res = await browser.post(`/realms/${REALM}/login`, {
      ...query,
      username: 'testuser',
      password: PASSWORD,
      _csrf: csrfFrom(page.text),
    });
    expect(res.status).toBe(302);
    const code = new URL(res.headers['location'] as string).searchParams.get(
      'code',
    );
    expect(code).toBeTruthy();
    return code!;
  };

  beforeAll(async () => {
    const ec = await generateKeyPair('ES256', { extractable: true });
    inlineKey = ec.privateKey;
    inlineJwk = { ...(await exportJWK(ec.publicKey)), kid: 'inline-1' };
    const rsa = await generateKeyPair('PS256', { extractable: true });
    remoteKey = rsa.privateKey;
    remoteJwks = {
      keys: [
        { ...(await exportJWK(rsa.publicKey)), kid: 'remote-1', use: 'sig' },
      ],
    };

    jwksServer = createServer((_req, res) => {
      jwksFetches++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(remoteJwks));
    });
    await new Promise<void>((resolve) =>
      jwksServer.listen(0, '127.0.0.1', resolve),
    );
    jwksUri = `http://127.0.0.1:${(jwksServer.address() as AddressInfo).port}/jwks.json`;

    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    useThemeViews(app);
    seeded = await ctx.seedTestRealm(REALM);
    base = `/realms/${REALM}/protocol/openid-connect`;
    issuer = `${process.env['BASE_URL'] ?? 'http://localhost:3000'}/realms/${REALM}`;
    tokenAudience = `${issuer}/protocol/openid-connect/token`;

    const grants = [
      'client_credentials',
      'authorization_code',
      'refresh_token',
    ];
    const inlineClient = await admin('post', '/clients').send({
      clientId: 'pk-inline',
      redirectUris: [REDIRECT_URI],
      grantTypes: grants,
      tokenEndpointAuthMethod: 'private_key_jwt',
      jwks: { keys: [inlineJwk] },
    });
    expect(inlineClient.status).toBe(201);
    // A key-authenticated client is given no secret.
    expect(inlineClient.body.clientSecret).toBeUndefined();
    expect(inlineClient.body.jwks).toEqual({ keys: [inlineJwk] });

    const remoteClient = await admin('post', '/clients').send({
      clientId: 'pk-remote',
      redirectUris: [REDIRECT_URI],
      grantTypes: grants,
      tokenEndpointAuthMethod: 'private_key_jwt',
      jwksUri,
    });
    expect(remoteClient.status).toBe(201);
    expect(remoteClient.body.jwksUri).toBe(jwksUri);
  });

  afterAll(async () => {
    await ctx.prisma.realm.deleteMany({ where: { name: seeded.realm.name } });
    await ctx.cleanup();
    await new Promise((resolve) => jwksServer.close(resolve));
  });

  describe('client registration', () => {
    it('refuses private_key_jwt without keys, and a private key', async () => {
      const none = await admin('post', '/clients').send({
        clientId: 'pk-nokeys',
        tokenEndpointAuthMethod: 'private_key_jwt',
      });
      expect(none.status).toBe(400);
      expect(JSON.stringify(none.body)).toMatch(/jwks/);

      const privateJwk = await exportJWK(
        (await generateKeyPair('ES256', { extractable: true })).privateKey,
      );
      const leaked = await admin('post', '/clients').send({
        clientId: 'pk-private',
        tokenEndpointAuthMethod: 'private_key_jwt',
        jwks: { keys: [privateJwk] },
      });
      expect(leaked.status).toBe(400);
    });
  });

  describe('client_credentials', () => {
    it('issues a token for an inline JWK Set', async () => {
      const res = await clientCredentials(await inline(), 'pk-inline');
      expect(res.status).toBe(200);
      expect(res.body.access_token).toEqual(expect.any(String));
    });

    it('issues a token for a jwks_uri, fetching the key set once', async () => {
      const before = jwksFetches;
      const first = await clientCredentials(await remote(), 'pk-remote');
      expect(first.status).toBe(200);
      const second = await clientCredentials(await remote());
      expect(second.status).toBe(200);
      expect(jwksFetches - before).toBeLessThanOrEqual(1);
    });

    it('finds the client from the assertion without client_id, and accepts the issuer as aud', async () => {
      const res = await clientCredentials(await inline({ aud: issuer }));
      expect(res.status).toBe(200);
    });

    it('refuses a replayed assertion', async () => {
      const once = await inline();
      expect((await clientCredentials(once, 'pk-inline')).status).toBe(200);
      const replay = await clientCredentials(once, 'pk-inline');
      expect(replay.status).toBe(401);
      expect(replay.body).toEqual({
        error: 'invalid_client',
        error_description: 'Invalid client assertion',
      });
    });

    it.each<[string, () => Promise<string>]>([
      [
        'a foreign key',
        async () => remote({ clientId: 'pk-inline', kid: 'inline-1' }),
      ],
      [
        'another audience',
        async () => inline({ aud: 'https://elsewhere.example/token' }),
      ],
      [
        'an expired assertion',
        async () =>
          inline({ claims: { exp: Math.floor(Date.now() / 1000) - 300 } }),
      ],
      [
        'an exp too far ahead',
        async () =>
          inline({ claims: { exp: Math.floor(Date.now() / 1000) + 3600 } }),
      ],
      ['no jti', async () => inline({ claims: { jti: undefined } })],
    ])('refuses %s with the same generic error', async (_label, make) => {
      const res = await clientCredentials(await make(), 'pk-inline');
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('invalid_client');
      expect(res.body.error_description).toBe('Invalid client assertion');
      expect(res.headers['www-authenticate']).toBeDefined();
    });

    it('refuses an HS256 assertion', async () => {
      const now = Math.floor(Date.now() / 1000);
      const hs = await new SignJWT({
        iss: 'pk-inline',
        sub: 'pk-inline',
        aud: tokenAudience,
        jti: randomUUID(),
        exp: now + 60,
      })
        .setProtectedHeader({ alg: 'HS256' })
        .sign(new TextEncoder().encode('0123456789abcdef0123456789abcdef'));
      const res = await clientCredentials(hs, 'pk-inline');
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('invalid_client');
    });

    it('refuses a secret, or no credential, for a private_key_jwt client', async () => {
      const secret = await token({
        grant_type: 'client_credentials',
        client_id: 'pk-inline',
        client_secret: 'anything',
      });
      expect(secret.status).toBe(401);
      expect(secret.body.error).toBe('invalid_client');
      const nothing = await token({
        grant_type: 'client_credentials',
        client_id: 'pk-inline',
      });
      expect(nothing.status).toBe(401);
    });

    it('refuses an assertion together with a secret', async () => {
      const res = await token({
        grant_type: 'client_credentials',
        client_assertion_type: ASSERTION_TYPE,
        client_assertion: await inline(),
        client_secret: 'anything',
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_request');
    });

    it('refuses an assertion for a secret client', async () => {
      const res = await clientCredentials(
        await assertion({
          clientId: seeded.client.clientId,
          key: inlineKey,
          alg: 'ES256',
          kid: 'inline-1',
        }),
      );
      expect(res.status).toBe(401);
    });
  });

  describe('authorization_code', () => {
    it.each([
      ['inline JWK Set', 'pk-inline', () => inline()],
      ['jwks_uri', 'pk-remote', () => remote()],
    ])(
      'redeems a code with an assertion (%s)',
      async (_label, clientId, make) => {
        const code = await signIn(clientId);
        const res = await token({
          grant_type: 'authorization_code',
          code,
          redirect_uri: REDIRECT_URI,
          client_id: clientId,
          client_assertion_type: ASSERTION_TYPE,
          client_assertion: await make(),
        });
        expect(res.status).toBe(200);
        expect(res.body.id_token).toEqual(expect.any(String));
        expect(res.body.refresh_token).toEqual(expect.any(String));

        const refreshed = await token({
          grant_type: 'refresh_token',
          refresh_token: res.body.refresh_token as string,
          client_assertion_type: ASSERTION_TYPE,
          client_assertion: await make(),
        });
        expect(refreshed.status).toBe(200);
      },
    );

    it('refuses to redeem a code with a replayed assertion', async () => {
      const used = await inline();
      expect((await clientCredentials(used, 'pk-inline')).status).toBe(200);
      const code = await signIn('pk-inline');
      const res = await token({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: 'pk-inline',
        client_assertion_type: ASSERTION_TYPE,
        client_assertion: used,
      });
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('invalid_client');
    });
  });

  describe('introspection and revocation', () => {
    it('authenticate the client with an assertion', async () => {
      const issued = await clientCredentials(await remote(), 'pk-remote');
      const accessToken = issued.body.access_token as string;

      const introspected = await http()
        .post(`${base}/token/introspect`)
        .type('form')
        .send({
          token: accessToken,
          client_assertion_type: ASSERTION_TYPE,
          client_assertion: await remote(),
        });
      expect(introspected.status).toBe(200);
      expect(introspected.body.active).toBe(true);

      const badIntrospection = await http()
        .post(`${base}/token/introspect`)
        .type('form')
        .send({
          token: accessToken,
          client_assertion_type: ASSERTION_TYPE,
          client_assertion: await remote({ aud: 'https://elsewhere.example' }),
        });
      expect(badIntrospection.status).toBe(401);

      const revoked = await http()
        .post(`${base}/revoke`)
        .type('form')
        .send({
          token: accessToken,
          client_assertion_type: ASSERTION_TYPE,
          client_assertion: await remote(),
        });
      expect(revoked.status).toBe(200);
    });
  });

  describe('key rotation at the jwks_uri', () => {
    it('fetches the key set again for an unknown kid', async () => {
      // Past the 30-second floor between two fetches of one key set.
      const jwks = app.get(ClientJwksService);
      jwks.clock = () => Date.now() + 31_000;
      const before = jwksFetches;
      const next = await generateKeyPair('RS256', { extractable: true });
      remoteJwks = {
        keys: [
          ...remoteJwks.keys,
          { ...(await exportJWK(next.publicKey)), kid: 'remote-2' },
        ],
      };
      const res = await clientCredentials(
        await remote({ key: next.privateKey, alg: 'RS256', kid: 'remote-2' }),
        'pk-remote',
      );
      jwks.clock = Date.now;
      expect(res.status).toBe(200);
      expect(jwksFetches).toBe(before + 1);
    });
  });

  describe('discovery', () => {
    it('advertises private_key_jwt and its algorithms', async () => {
      const res = await http().get(
        `/realms/${REALM}/.well-known/openid-configuration`,
      );
      expect(res.body.token_endpoint_auth_methods_supported).toContain(
        'private_key_jwt',
      );
      expect(res.body.introspection_endpoint_auth_methods_supported).toContain(
        'private_key_jwt',
      );
      expect(res.body.revocation_endpoint_auth_methods_supported).toContain(
        'private_key_jwt',
      );
      expect(res.body.token_endpoint_auth_signing_alg_values_supported).toEqual(
        ['RS256', 'PS256', 'ES256', 'PS384', 'PS512'],
      );
    });
  });
});
