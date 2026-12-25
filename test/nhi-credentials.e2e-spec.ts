import { generateKeyPairSync } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  jwtVerify,
  SignJWT,
  type JSONWebKeySet,
} from 'jose';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';
import { TokensService } from '../src/tokens/tokens.service';

/**
 * An NHI identity gets an access token with each of its API_KEY, JWT and
 * OAUTH credentials at the realm's token endpoint, with the credential's
 * status, its allowedIpRanges, the realm's credential policy and the
 * identity's permissionScopes enforced, and each decision audited.
 */
describe('NHI credentials at the token endpoint (e2e)', () => {
  let ctx: TestContext;
  const REALM = 'e2e-nhi-credentials';
  const POLICY_REALM = 'e2e-nhi-credentials-policy';
  const OTHER_REALM = 'e2e-nhi-credentials-other';
  const API_KEY_GRANT = 'urn:idenplane:params:oauth:grant-type:api-key';
  const JWT_GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
  const API = 'https://orders.e2e-nhi.example.com';
  const secrets: Record<string, string> = {};

  const http = () => request(ctx.app.getHttpServer() as App);
  const admin = (realm = REALM) => ({
    post: (path: string) =>
      http()
        .post(`/admin/realms/${realm}/nhi${path}`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY),
    get: (path: string) =>
      http()
        .get(`/admin/realms/${realm}/nhi${path}`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY),
    delete: (path: string) =>
      http()
        .delete(`/admin/realms/${realm}/nhi${path}`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY),
  });
  const token = (fields: Record<string, string>, realm = REALM) =>
    http()
      .post(`/realms/${realm}/protocol/openid-connect/token`)
      .type('form')
      .send(fields);

  const createClient = async (
    clientId: string,
    resourceIdentifier?: string,
  ) => {
    const res = await http()
      .post(`/admin/realms/${REALM}/clients`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({
        clientType: 'CONFIDENTIAL',
        clientId,
        grantTypes: ['client_credentials'],
        resourceIdentifier,
      })
      .expect(201);
    secrets[clientId] = (res.body as { clientSecret: string }).clientSecret;
  };

  /** The payload of a JWT, unverified. */
  const claims = (jwt: string) =>
    JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));

  const introspect = async (accessToken: string, realm = REALM) => {
    const row = await ctx.prisma.realm.findUniqueOrThrow({
      where: { name: realm },
    });
    return ctx.app.get(TokensService).introspect(row, accessToken);
  };

  let counter = 0;
  async function createIdentity(realm = REALM, extra = {}) {
    const res = await admin(realm)
      .post('')
      .send({
        name: `bot-${++counter}`,
        identityType: 'SERVICE',
        lifecycleStatus: 'ACTIVE',
        permissionScopes: ['orders:read', 'orders:write'],
        ...extra,
      });
    expect(res.status).toBe(201);
    return (res.body as { id: string }).id;
  }

  async function createCredential(
    identityId: string,
    body: Record<string, unknown>,
    realm = REALM,
  ) {
    const res = await admin(realm)
      .post(`/${identityId}/credentials`)
      .send({ name: `cred-${++counter}`, ...body });
    expect(res.status).toBe(201);
    return res.body as { id: string; plainKey?: string; status: string };
  }

  async function auditActions(identityId: string, want: string) {
    let actions: { action: string; errorCode: string | null }[] = [];
    for (let i = 0; i < 50; i++) {
      const res = await admin().get(`/audit-logs?nhiIdentityId=${identityId}`);
      actions = res.body;
      if (actions.some((a) => a.action === want)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return actions;
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    await ctx.seedTestRealm(REALM);
    await ctx.seedTestRealm(POLICY_REALM);
    await ctx.seedTestRealm(OTHER_REALM);
    await createClient('nhi-orders-api', API);
    await createClient('nhi-third-party');
  }, 30_000);

  afterAll(async () => {
    await ctx?.prisma.realm.deleteMany({
      where: { name: { in: [REALM, POLICY_REALM, OTHER_REALM] } },
    });
    await ctx?.cleanup();
  });

  it('advertises the JWT bearer grant in discovery', async () => {
    const res = await http()
      .get(`/realms/${REALM}/.well-known/openid-configuration`)
      .expect(200);
    expect(res.body.grant_types_supported).toEqual(
      expect.arrayContaining([API_KEY_GRANT, JWT_GRANT]),
    );
  });

  describe('API_KEY', () => {
    it('exchanges the key for a token the realm JWKS verifies', async () => {
      const identityId = await createIdentity();
      const key = await createCredential(identityId, {
        credentialType: 'API_KEY',
      });
      expect(key.plainKey).toMatch(/^[0-9a-f]{64}$/);
      expect(key.status).toBe('active');

      const res = await token({
        grant_type: API_KEY_GRANT,
        api_key: key.plainKey!,
      }).expect(200);
      expect(res.body).toEqual({
        access_token: expect.any(String),
        token_type: 'Bearer',
        expires_in: expect.any(Number),
        scope: 'orders:read orders:write',
      });

      const jwks = (
        await http()
          .get(`/realms/${REALM}/protocol/openid-connect/certs`)
          .expect(200)
      ).body as JSONWebKeySet;
      const { payload } = await jwtVerify(
        res.body.access_token as string,
        createLocalJWKSet(jwks),
      );
      expect(payload).toMatchObject({
        sub: `nhi:${identityId}`,
        client_id: `nhi:${identityId}`,
        scope: 'orders:read orders:write',
        nhi_cid: key.id,
      });
      await expect(introspect(res.body.access_token)).resolves.toMatchObject({
        active: true,
        sub: `nhi:${identityId}`,
      });

      // The use and the audit entry are written without blocking.
      const actions = await auditActions(identityId, 'ACCESS_GRANTED');
      expect(actions.map((a) => a.action)).toContain('ACCESS_GRANTED');
      const row = await ctx.prisma.nhiCredential.findUniqueOrThrow({
        where: { id: key.id },
      });
      expect(row.keyHash).toMatch(/^sha256\$/);

      // Revoking the credential refuses the key and ends its tokens.
      await admin()
        .post(`/${identityId}/credentials/${key.id}/revoke`)
        .expect(200);
      const refused = await token({
        grant_type: API_KEY_GRANT,
        api_key: key.plainKey!,
      }).expect(400);
      expect(refused.body).toEqual({
        error: 'invalid_grant',
        error_description: 'Invalid or expired API key',
      });
      await expect(introspect(res.body.access_token)).resolves.toEqual({
        active: false,
      });
      const denied = await auditActions(identityId, 'ACCESS_DENIED');
      expect(denied).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: 'ACCESS_DENIED',
            errorCode: 'credential_revoked',
          }),
        ]),
      );
    });

    it('narrows the scope on request and refuses to widen it', async () => {
      const identityId = await createIdentity();
      const key = await createCredential(identityId, {
        credentialType: 'API_KEY',
      });
      const narrowed = await token({
        grant_type: API_KEY_GRANT,
        api_key: key.plainKey!,
        scope: 'orders:read',
      }).expect(200);
      expect(narrowed.body.scope).toBe('orders:read');
      const widened = await token({
        grant_type: API_KEY_GRANT,
        api_key: key.plainKey!,
        scope: 'orders:read admin',
      }).expect(400);
      expect(widened.body.error).toBe('invalid_scope');
    });

    it('refuses an expired key, a disabled one, and a suspended identity', async () => {
      const identityId = await createIdentity();
      const expired = await createCredential(identityId, {
        credentialType: 'API_KEY',
      });
      await ctx.prisma.nhiCredential.update({
        where: { id: expired.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await token({
        grant_type: API_KEY_GRANT,
        api_key: expired.plainKey!,
      }).expect(400);

      const disabled = await createCredential(identityId, {
        credentialType: 'API_KEY',
        enabled: false,
      });
      await token({
        grant_type: API_KEY_GRANT,
        api_key: disabled.plainKey!,
      }).expect(400);

      const live = await createCredential(identityId, {
        credentialType: 'API_KEY',
      });
      await admin().post(`/${identityId}/suspend`).expect(200);
      await token({
        grant_type: API_KEY_GRANT,
        api_key: live.plainKey!,
      }).expect(400);
      await admin().post(`/${identityId}/reactivate`).expect(200);
      await token({
        grant_type: API_KEY_GRANT,
        api_key: live.plainKey!,
      }).expect(200);
    });

    it("refuses a key at another realm's token endpoint", async () => {
      const identityId = await createIdentity();
      const key = await createCredential(identityId, {
        credentialType: 'API_KEY',
      });
      const res = await token(
        { grant_type: API_KEY_GRANT, api_key: key.plainKey! },
        OTHER_REALM,
      ).expect(400);
      expect(res.body.error).toBe('invalid_grant');
    });

    it("enforces the credential's allowedIpRanges", async () => {
      const identityId = await createIdentity();
      const elsewhere = await createCredential(identityId, {
        credentialType: 'API_KEY',
        allowedIpRanges: ['203.0.113.0/24'],
      });
      const res = await token({
        grant_type: API_KEY_GRANT,
        api_key: elsewhere.plainKey!,
      }).expect(400);
      expect(res.body.error_description).toMatch(/IP address is not allowed/);

      const local = await createCredential(identityId, {
        credentialType: 'API_KEY',
        allowedIpRanges: ['127.0.0.1', '::1'],
      });
      await token({
        grant_type: API_KEY_GRANT,
        api_key: local.plainKey!,
      }).expect(200);

      await admin()
        .post(`/${identityId}/credentials`)
        .send({
          name: 'bad-range',
          credentialType: 'API_KEY',
          allowedIpRanges: ['office'],
        })
        .expect(400);
    });
  });

  describe('the credential policy', () => {
    const createPolicy = async (body: Record<string, unknown>) =>
      (
        await admin(POLICY_REALM)
          .post('/credential-policies')
          .send({ name: `policy-${++counter}`, ...body })
          .expect(201)
      ).body as { id: string };

    it('rate-limits per identity, with 429 and Retry-After', async () => {
      const policy = await createPolicy({
        credentialType: 'API_KEY',
        rateLimitPerMinute: 2,
      });
      try {
        const identityId = await createIdentity(POLICY_REALM);
        const key = await createCredential(
          identityId,
          { credentialType: 'API_KEY' },
          POLICY_REALM,
        );
        const send = () =>
          token(
            { grant_type: API_KEY_GRANT, api_key: key.plainKey! },
            POLICY_REALM,
          );
        await send().expect(200);
        await send().expect(200);
        const limited = await send().expect(429);
        expect(limited.body.error).toBe('invalid_grant');
        expect(limited.headers['retry-after']).toBeDefined();
        expect(limited.headers['x-ratelimit-limit']).toBe('2');
      } finally {
        await admin(POLICY_REALM)
          .delete(`/credential-policies/${policy.id}`)
          .expect(204);
      }
    });

    it('requireCertificate refuses the non-certificate credentials of its type', async () => {
      const policy = await createPolicy({
        credentialType: 'API_KEY',
        requireCertificate: true,
      });
      try {
        const identityId = await createIdentity(POLICY_REALM);
        const key = await createCredential(
          identityId,
          { credentialType: 'API_KEY' },
          POLICY_REALM,
        );
        const res = await token(
          { grant_type: API_KEY_GRANT, api_key: key.plainKey! },
          POLICY_REALM,
        ).expect(400);
        expect(res.body.error_description).toMatch(/certificate/);
      } finally {
        await admin(POLICY_REALM)
          .delete(`/credential-policies/${policy.id}`)
          .expect(204);
      }
    });

    it('requireIpRestriction refuses a credential without allowed ranges', async () => {
      const policy = await createPolicy({
        credentialType: 'API_KEY',
        requireIpRestriction: true,
      });
      try {
        const identityId = await createIdentity(POLICY_REALM);
        const open = await createCredential(
          identityId,
          { credentialType: 'API_KEY' },
          POLICY_REALM,
        );
        await token(
          { grant_type: API_KEY_GRANT, api_key: open.plainKey! },
          POLICY_REALM,
        ).expect(400);
        const restricted = await createCredential(
          identityId,
          { credentialType: 'API_KEY', allowedIpRanges: ['127.0.0.1', '::1'] },
          POLICY_REALM,
        );
        await token(
          { grant_type: API_KEY_GRANT, api_key: restricted.plainKey! },
          POLICY_REALM,
        ).expect(200);
      } finally {
        await admin(POLICY_REALM)
          .delete(`/credential-policies/${policy.id}`)
          .expect(204);
      }
    });
  });

  describe('JWT (RFC 7523 jwt-bearer)', () => {
    const issuer = () =>
      `${process.env['BASE_URL'] ?? 'http://localhost:3000'}/realms/${REALM}`;
    let jti = 0;
    const assertion = (
      key: CryptoKey,
      sub: string,
      extra: Record<string, unknown> = {},
    ) =>
      new SignJWT({
        iss: sub,
        sub,
        aud: `${issuer()}/protocol/openid-connect/token`,
        jti: `e2e-${Date.now()}-${++jti}`,
        ...extra,
      })
        .setProtectedHeader({ alg: 'ES256' })
        .setIssuedAt()
        .setExpirationTime('2m')
        .sign(key);

    it('exchanges a JWT signed with the key of a publicKeyPem credential, once', async () => {
      const identityId = await createIdentity();
      const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const credential = await createCredential(identityId, {
        credentialType: 'JWT',
        publicKeyPem: pair.publicKey
          .export({ type: 'spki', format: 'pem' })
          .toString(),
      });
      expect(credential.plainKey).toBeUndefined();
      const signer = pair.privateKey as unknown as CryptoKey;

      const jwt = await assertion(signer, identityId);
      const res = await token({ grant_type: JWT_GRANT, assertion: jwt }).expect(
        200,
      );
      expect(claims(res.body.access_token)).toMatchObject({
        sub: `nhi:${identityId}`,
        nhi_cid: credential.id,
        scope: 'orders:read orders:write',
      });

      // The same assertion again: its jti was used.
      const replayed = await token({
        grant_type: JWT_GRANT,
        assertion: jwt,
      }).expect(400);
      expect(replayed.body.error).toBe('invalid_grant');
      const denied = await auditActions(identityId, 'ACCESS_DENIED');
      expect(denied.map((a) => a.errorCode)).toContain('assertion_replayed');

      // Revoked: refused, and the token it issued is no longer active.
      await admin()
        .post(`/${identityId}/credentials/${credential.id}/revoke`)
        .expect(200);
      await token({
        grant_type: JWT_GRANT,
        assertion: await assertion(signer, identityId),
      }).expect(400);
      await expect(introspect(res.body.access_token)).resolves.toEqual({
        active: false,
      });
    });

    it('refuses a resource without permissions before spending the assertion', async () => {
      const identityId = await createIdentity(REALM, { permissionScopes: [] });
      const { privateKey, publicKey } = await generateKeyPair('ES256');
      await createCredential(identityId, {
        credentialType: 'JWT',
        jwks: { keys: [{ ...(await exportJWK(publicKey)), kid: 'w1' }] },
      });
      const fields = {
        grant_type: JWT_GRANT,
        assertion: await assertion(privateKey, identityId),
      };
      const denied = await token({ ...fields, resource: API }).expect(400);
      expect(denied.body.error).toBe('invalid_scope');
      const issued = await token(fields).expect(200);
      expect(issued.body).not.toHaveProperty('scope');
      expect(claims(issued.body.access_token)).not.toHaveProperty('scope');
    });

    it('checks the narrowed NHI permissions for JWT, API key and client credentials', async () => {
      const resource = 'https://read.e2e-nhi.example.com';
      const post = (path: string) =>
        http()
          .post(`/admin/realms/${REALM}/${path}`)
          .set('x-admin-api-key', TEST_ADMIN_API_KEY);
      await post('client-scopes').send({ name: 'orders:read' }).expect(201);
      await post('clients')
        .send({
          clientId: 'read-api',
          resourceIdentifier: resource,
          apiScopes: ['orders:read'],
          requireApiScope: true,
        })
        .expect(201);

      const identity = await createIdentity();
      const { privateKey, publicKey } = await generateKeyPair('ES256');
      await createCredential(identity, {
        credentialType: 'JWT',
        jwks: { keys: [await exportJWK(publicKey)] },
      });
      const jwt = await assertion(privateKey, identity);
      const key = await createCredential(identity, {
        credentialType: 'API_KEY',
      });
      const secret = await createCredential(identity, {
        credentialType: 'OAUTH',
      });
      const client = await admin()
        .post(`/${identity}/oauth-client`)
        .send({})
        .expect(201);
      const basic = Buffer.from(
        `${client.body.clientId}:${secret.plainKey}`,
      ).toString('base64');
      for (const grant of [
        (scope: string) =>
          token({ grant_type: JWT_GRANT, assertion: jwt, resource, scope }),
        (scope: string) =>
          token({
            grant_type: API_KEY_GRANT,
            api_key: key.plainKey!,
            resource,
            scope,
          }),
        (scope: string) =>
          http()
            .post(`/realms/${REALM}/protocol/openid-connect/token`)
            .set('Authorization', `Basic ${basic}`)
            .type('form')
            .send({ grant_type: 'client_credentials', resource, scope }),
      ]) {
        const denied = await grant('orders:write').expect(400);
        expect(denied.body.error).toBe('invalid_scope');
        expect(denied.body).not.toHaveProperty('access_token');
        const allowed = await grant('orders:read').expect(200);
        expect(claims(allowed.body.access_token)).toMatchObject({
          aud: resource,
          scope: 'orders:read',
        });
      }
    });

    it("checks the credential's issuer and audience, and an inline JWK Set", async () => {
      const identityId = await createIdentity();
      const { privateKey, publicKey } = await generateKeyPair('ES256');
      await createCredential(identityId, {
        credentialType: 'JWT',
        jwtIssuer: 'https://workload.example.com',
        jwtAudience: 'idenplane-e2e',
        jwtSigningAlgorithm: 'ES256',
        jwks: { keys: [{ ...(await exportJWK(publicKey)), kid: 'w1' }] },
      });

      await token({
        grant_type: JWT_GRANT,
        assertion: await assertion(privateKey, identityId, {
          iss: 'https://workload.example.com',
          aud: 'idenplane-e2e',
        }),
      }).expect(200);

      for (const extra of [
        { aud: 'idenplane-e2e' },
        { iss: 'https://workload.example.com' },
      ]) {
        await token({
          grant_type: JWT_GRANT,
          assertion: await assertion(privateKey, identityId, extra),
        }).expect(400);
      }
    });

    it('refuses a JWT signed with another key, and an unknown subject', async () => {
      const identityId = await createIdentity();
      const { publicKey } = await generateKeyPair('ES256');
      const { privateKey: stranger } = await generateKeyPair('ES256');
      await createCredential(identityId, {
        credentialType: 'JWT',
        jwks: { keys: [await exportJWK(publicKey)] },
      });
      const wrongKey = await token({
        grant_type: JWT_GRANT,
        assertion: await assertion(stranger, identityId),
      }).expect(400);
      expect(wrongKey.body).toEqual({
        error: 'invalid_grant',
        error_description: 'The assertion was rejected',
      });
      await token({
        grant_type: JWT_GRANT,
        assertion: await assertion(stranger, 'no-such-identity'),
      }).expect(400);
      const missing = await token({ grant_type: JWT_GRANT }).expect(400);
      expect(missing.body.error).toBe('invalid_request');
    });

    it('refuses a JWT credential without keys', async () => {
      const identityId = await createIdentity();
      await admin()
        .post(`/${identityId}/credentials`)
        .send({ name: 'no-keys', credentialType: 'JWT' })
        .expect(400);
    });
  });

  describe('OAUTH (client_credentials with the client secret)', () => {
    it("authenticates the identity's OAuth client with the credential's secret", async () => {
      const identityId = await createIdentity(REALM, {
        permissionScopes: ['openid', 'orders:read', 'orders:write'],
      });
      const secret = await createCredential(identityId, {
        credentialType: 'OAUTH',
      });
      expect(secret.plainKey).toMatch(/^[0-9a-f]{64}$/);

      const created = await admin()
        .post(`/${identityId}/oauth-client`)
        .send({})
        .expect(201);
      const clientId = created.body.clientId as string;
      expect(created.body).toMatchObject({
        tokenEndpointAuthMethod: 'client_secret_basic',
        tlsClientCertificateBoundAccessTokens: false,
      });

      const basic = (s: string) =>
        'Basic ' + Buffer.from(`${clientId}:${s}`).toString('base64');
      const denied = await http()
        .post(`/realms/${REALM}/protocol/openid-connect/token`)
        .set('Authorization', basic(secret.plainKey!))
        .type('form')
        .send({
          grant_type: 'client_credentials',
          resource: API,
          scope: 'openid',
        })
        .expect(400);
      expect(denied.body.error).toBe('invalid_scope');
      const res = await http()
        .post(`/realms/${REALM}/protocol/openid-connect/token`)
        .set('Authorization', basic(secret.plainKey!))
        .type('form')
        .send({ grant_type: 'client_credentials', scope: 'openid orders:read' })
        .expect(200);
      expect(res.body.scope).toBe('orders:read');
      expect(claims(res.body.access_token)).toMatchObject({
        sub: `nhi:${identityId}`,
        azp: clientId,
        client_id: clientId,
        scope: 'orders:read',
        nhi_cid: secret.id,
      });
      await expect(introspect(res.body.access_token)).resolves.toMatchObject({
        active: true,
        client_id: clientId,
      });

      const wrong = await http()
        .post(`/realms/${REALM}/protocol/openid-connect/token`)
        .set('Authorization', basic('0'.repeat(64)))
        .type('form')
        .send({ grant_type: 'client_credentials' })
        .expect(401);
      expect(wrong.body.error).toBe('invalid_client');

      // The method is the client's: client_secret_post is refused.
      await token({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: secret.plainKey!,
      }).expect(401);

      // A rotation: the new secret works, the old one stops at once.
      const rotated = await admin()
        .post(`/${identityId}/credentials/${secret.id}/rotate`)
        .send({})
        .expect(200);
      const newSecret = rotated.body.newCredential.plainKey as string;
      await http()
        .post(`/realms/${REALM}/protocol/openid-connect/token`)
        .set('Authorization', basic(newSecret))
        .type('form')
        .send({ grant_type: 'client_credentials' })
        .expect(200);
      await http()
        .post(`/realms/${REALM}/protocol/openid-connect/token`)
        .set('Authorization', basic(secret.plainKey!))
        .type('form')
        .send({ grant_type: 'client_credentials' })
        .expect(401);
      await expect(introspect(res.body.access_token)).resolves.toEqual({
        active: false,
      });
    });

    it('keeps ordinary clients on the regular client_credentials path', async () => {
      const res = await token({
        grant_type: 'client_credentials',
        client_id: 'test-client',
        client_secret: 'test-client-secret',
      }).expect(200);
      expect(claims(res.body.access_token).sub).not.toMatch(/^nhi:/);
    });
  });
  describe('introspection by a resource server (RFC 8707 resource)', () => {
    const introspectAs = async (clientId: string, accessToken: string) =>
      (
        await http()
          .post(`/realms/${REALM}/protocol/openid-connect/token/introspect`)
          .type('form')
          .send({
            token: accessToken,
            client_id: clientId,
            client_secret: secrets[clientId],
          })
          .expect(200)
      ).body as Record<string, unknown>;

    it('refuses a resource for a key without permission scopes', async () => {
      const identityId = await createIdentity(REALM, { permissionScopes: [] });
      const key = await createCredential(identityId, {
        credentialType: 'API_KEY',
      });
      const denied = await token({
        grant_type: API_KEY_GRANT,
        api_key: key.plainKey!,
        resource: API,
      }).expect(400);
      expect(denied.body.error).toBe('invalid_scope');
      expect(denied.body).not.toHaveProperty('access_token');
    });

    it('checks the identity audience even when the key omits resource', async () => {
      const identityId = await createIdentity(REALM, { permissionScopes: [] });
      const key = await createCredential(identityId, {
        credentialType: 'API_KEY',
      });
      const fields = { grant_type: API_KEY_GRANT, api_key: key.plainKey! };
      const issued = await token(fields).expect(200);
      const audience = `nhi:${identityId}`;
      expect(claims(issued.body.access_token).aud).toBe(audience);

      await createClient('nhi-subject-api', audience);
      const denied = await token(fields).expect(400);
      expect(denied.body.error).toBe('invalid_scope');
      expect(denied.body).not.toHaveProperty('access_token');
    });

    it('lets the API an NHI token names in aud introspect it, and no one else', async () => {
      const identityId = await createIdentity();
      const key = await createCredential(identityId, {
        credentialType: 'API_KEY',
      });
      const res = await token({
        grant_type: API_KEY_GRANT,
        api_key: key.plainKey!,
        resource: API,
      }).expect(200);
      expect(claims(res.body.access_token)).toMatchObject({
        aud: API,
        azp: `nhi:${identityId}`,
      });

      await expect(
        introspectAs('nhi-orders-api', res.body.access_token),
      ).resolves.toMatchObject({
        active: true,
        sub: `nhi:${identityId}`,
        aud: API,
        scope: 'orders:read orders:write',
      });
      await expect(
        introspectAs('nhi-third-party', res.body.access_token),
      ).resolves.toEqual({ active: false });

      // Revoked: inactive for the API too.
      await admin()
        .post(`/${identityId}/credentials/${key.id}/revoke`)
        .expect(200);
      await expect(
        introspectAs('nhi-orders-api', res.body.access_token),
      ).resolves.toEqual({ active: false });
    });

    it('a token without a resource can be introspected by no client', async () => {
      const identityId = await createIdentity();
      const key = await createCredential(identityId, {
        credentialType: 'API_KEY',
      });
      const res = await token({
        grant_type: API_KEY_GRANT,
        api_key: key.plainKey!,
      }).expect(200);
      for (const client of ['nhi-orders-api', 'nhi-third-party']) {
        await expect(
          introspectAs(client, res.body.access_token),
        ).resolves.toEqual({ active: false });
      }
    });

    it('refuses a resource that is no resource server of the realm', async () => {
      const identityId = await createIdentity();
      const key = await createCredential(identityId, {
        credentialType: 'API_KEY',
      });
      const res = await token({
        grant_type: API_KEY_GRANT,
        api_key: key.plainKey!,
        resource: 'https://unknown.example.com',
      }).expect(400);
      expect(res.body.error).toBe('invalid_target');
    });
  });

  describe('JWT credentials for workload tokens issued elsewhere (Kubernetes)', () => {
    const K8S_ISSUER = 'https://oidc.k8s.e2e.example.com';
    const realmIssuer = () =>
      `${process.env['BASE_URL'] ?? 'http://localhost:3000'}/realms/${REALM}`;
    let n = 0;
    const k8sToken = (
      key: CryptoKey,
      sub: string,
      lifetimeSeconds: number,
      jti: string | undefined = `k8s-${Date.now()}-${++n}`,
    ) => {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({
        iss: K8S_ISSUER,
        sub,
        aud: realmIssuer(),
        iat: now,
        nbf: now,
        exp: now + lifetimeSeconds,
        ...(jti ? { jti } : {}),
        kubernetes: { namespace: 'payments', serviceaccount: { name: 'x' } },
      })
        .setProtectedHeader({ alg: 'ES256', kid: 'k8s-1' })
        .sign(key);
    };

    it('exchanges an hour-long service account token once, for the identity that expects its issuer and subject', async () => {
      const identityId = await createIdentity();
      const { privateKey, publicKey } = await generateKeyPair('ES256');
      const sub = `system:serviceaccount:payments:billing-${++counter}`;
      const credential = await createCredential(identityId, {
        credentialType: 'JWT',
        jwtIssuer: K8S_ISSUER,
        jwtSubject: sub,
        jwtMaxAssertionLifetime: 3600,
        jwks: { keys: [{ ...(await exportJWK(publicKey)), kid: 'k8s-1' }] },
      });
      expect(credential).toMatchObject({
        jwtSubject: sub,
        jwtMaxAssertionLifetime: 3600,
      });

      const jwt = await k8sToken(privateKey, sub, 3600);
      const res = await token({ grant_type: JWT_GRANT, assertion: jwt }).expect(
        200,
      );
      expect(claims(res.body.access_token)).toMatchObject({
        sub: `nhi:${identityId}`,
        nhi_cid: credential.id,
      });
      // Used once, however long it lives.
      await token({ grant_type: JWT_GRANT, assertion: jwt }).expect(400);
      // Not longer than the credential allows, and never without a jti.
      await token({
        grant_type: JWT_GRANT,
        assertion: await k8sToken(privateKey, sub, 7200),
      }).expect(400);
      await token({
        grant_type: JWT_GRANT,
        assertion: await k8sToken(privateKey, sub, 600, ''),
      }).expect(400);
      const denied = await auditActions(identityId, 'ACCESS_DENIED');
      expect(denied.map((a) => a.errorCode)).toEqual(
        expect.arrayContaining([
          'assertion_replayed',
          'assertion_exp_too_far',
          'assertion_missing_jti',
        ]),
      );
    });

    it('keeps the five-minute limit for a credential without jwtMaxAssertionLifetime', async () => {
      const identityId = await createIdentity();
      const { privateKey, publicKey } = await generateKeyPair('ES256');
      const sub = `system:serviceaccount:payments:short-${++counter}`;
      await createCredential(identityId, {
        credentialType: 'JWT',
        jwtIssuer: K8S_ISSUER,
        jwtSubject: sub,
        jwks: { keys: [{ ...(await exportJWK(publicKey)), kid: 'k8s-1' }] },
      });
      await token({
        grant_type: JWT_GRANT,
        assertion: await k8sToken(privateKey, sub, 3600),
      }).expect(400);
      await token({
        grant_type: JWT_GRANT,
        assertion: await k8sToken(privateKey, sub, 240),
      }).expect(200);
    });

    it('validates the new fields', async () => {
      const identityId = await createIdentity();
      const { publicKey } = await generateKeyPair('ES256');
      const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid: 'k' }] };
      const create = (body: Record<string, unknown>) =>
        admin()
          .post(`/${identityId}/credentials`)
          .send({
            name: `v-${++counter}`,
            credentialType: 'JWT',
            jwks,
            ...body,
          });

      await create({ jwtMaxAssertionLifetime: 86_401 }).expect(400);
      await create({ jwtMaxAssertionLifetime: 30 }).expect(400);
      await create({ jwtSubject: 'system:serviceaccount:a:b' }).expect(400);
      await create({
        jwks: undefined,
        jwksFromIssuer: true,
        jwtIssuer: 'http://oidc.example.com',
      }).expect(400);

      // One workload, one identity.
      const sub = `system:serviceaccount:shared:app-${++counter}`;
      await create({ jwtIssuer: K8S_ISSUER, jwtSubject: sub }).expect(201);
      await create({ jwtIssuer: K8S_ISSUER, jwtSubject: sub }).expect(201);
      const other = await createIdentity();
      await admin()
        .post(`/${other}/credentials`)
        .send({
          name: `v-${++counter}`,
          credentialType: 'JWT',
          jwks,
          jwtIssuer: K8S_ISSUER,
          jwtSubject: sub,
        })
        .expect(409);
    });
  });
});
