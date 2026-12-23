import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';

/**
 * The API key grant: a service account exchanges its API key for a
 * short-lived access token at the token endpoint, and a resource server
 * verifies that token with the realm's JWKS like any other.
 */
describe('API key grant (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;

  const REALM = 'e2e-api-key-grant';
  const OTHER_REALM = 'e2e-api-key-grant-other';
  const GRANT = 'urn:idenplane:params:oauth:grant-type:api-key';
  const OIDC = `/realms/${REALM}/protocol/openid-connect`;
  const ADMIN = `/admin/realms/${REALM}/service-accounts`;
  let serviceAccountId: string;

  const http = () => request(app.getHttpServer());

  const createKey = async (body: Record<string, unknown> = {}) =>
    (
      await http()
        .post(`${ADMIN}/${serviceAccountId}/api-keys`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send({ scopes: ['orders:read', 'orders:write'], ...body })
        .expect(201)
    ).body as { id: string; plainKey: string };

  const exchange = (fields: Record<string, string>, realm = REALM) =>
    http()
      .post(`/realms/${realm}/protocol/openid-connect/token`)
      .type('form')
      .send({ grant_type: GRANT, ...fields });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    await ctx.seedTestRealm(REALM);
    await ctx.seedTestRealm(OTHER_REALM);
    const res = await http()
      .post(ADMIN)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ name: 'billing-sync' })
      .expect(201);
    serviceAccountId = (res.body as { id: string }).id;
  }, 30_000);

  afterAll(async () => {
    for (const name of [REALM, OTHER_REALM]) {
      await ctx.prisma.realm.delete({ where: { name } }).catch(() => {});
    }
    await ctx.cleanup();
  });

  it('advertises the grant in discovery', async () => {
    const res = await http()
      .get(`/realms/${REALM}/.well-known/openid-configuration`)
      .expect(200);
    expect(res.body.grant_types_supported).toContain(GRANT);
  });

  it('exchanges a key for an access token the realm JWKS verifies', async () => {
    const key = await createKey();

    const res = await exchange({ api_key: key.plainKey }).expect(200);

    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      access_token: expect.any(String),
      token_type: 'Bearer',
      expires_in: expect.any(Number),
      scope: 'orders:read orders:write',
    });
    expect(res.body).not.toHaveProperty('refresh_token');
    expect(res.body).not.toHaveProperty('id_token');

    // What a resource server does: verify against the published keys.
    const jwks = (await http().get(`${OIDC}/certs`).expect(200))
      .body as JSONWebKeySet;
    const { payload } = await jwtVerify(
      res.body.access_token as string,
      createLocalJWKSet(jwks),
    );
    expect(payload).toMatchObject({
      sub: `service-account:${serviceAccountId}`,
      client_id: `service-account:${serviceAccountId}`,
      typ: 'Bearer',
      scope: 'orders:read orders:write',
      api_key_id: key.id,
    });
    expect(payload.iss).toMatch(new RegExp(`/realms/${REALM}$`));
    const realm = await ctx.prisma.realm.findUniqueOrThrow({
      where: { name: REALM },
    });
    expect(payload.exp! - payload.iat!).toBe(realm.accessTokenLifespan);
    expect(res.body.expires_in).toBe(realm.accessTokenLifespan);
  });

  it('narrows the scope on request and refuses to widen it', async () => {
    const key = await createKey();

    const narrowed = await exchange({
      api_key: key.plainKey,
      scope: 'orders:read',
    }).expect(200);
    expect(narrowed.body.scope).toBe('orders:read');

    const widened = await exchange({
      api_key: key.plainKey,
      scope: 'orders:read admin',
    }).expect(400);
    expect(widened.body.error).toBe('invalid_scope');
  });

  it('records the use on the key', async () => {
    const key = await createKey();

    await exchange({ api_key: key.plainKey }).expect(200);

    // The write is fire-and-forget; give it a moment.
    const deadline = Date.now() + 3000;
    let row = await ctx.prisma.apiKey.findUniqueOrThrow({
      where: { id: key.id },
    });
    while (row.requestCount === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      row = await ctx.prisma.apiKey.findUniqueOrThrow({
        where: { id: key.id },
      });
    }
    expect(row.requestCount).toBe(1);
    expect(row.lastUsedAt).toBeInstanceOf(Date);
  });

  it('refuses an unknown key, a revoked key and an expired key', async () => {
    const unknown = await exchange({ api_key: 'f'.repeat(64) }).expect(400);
    expect(unknown.body).toEqual({
      error: 'invalid_grant',
      error_description: 'Invalid or expired API key',
    });

    const revoked = await createKey();
    await http()
      .post(`${ADMIN}/${serviceAccountId}/api-keys/${revoked.id}/revoke`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .expect(200);
    expect(
      (await exchange({ api_key: revoked.plainKey }).expect(400)).body.error,
    ).toBe('invalid_grant');

    const expired = await createKey();
    await ctx.prisma.apiKey.update({
      where: { id: expired.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(
      (await exchange({ api_key: expired.plainKey }).expect(400)).body.error,
    ).toBe('invalid_grant');
  });

  it('refuses a key of a disabled service account', async () => {
    const key = await createKey();
    await ctx.prisma.serviceAccount.update({
      where: { id: serviceAccountId },
      data: { enabled: false },
    });
    try {
      expect(
        (await exchange({ api_key: key.plainKey }).expect(400)).body.error,
      ).toBe('invalid_grant');
    } finally {
      await ctx.prisma.serviceAccount.update({
        where: { id: serviceAccountId },
        data: { enabled: true },
      });
    }
  });

  it("refuses a key at another realm's token endpoint", async () => {
    const key = await createKey();

    const res = await exchange({ api_key: key.plainKey }, OTHER_REALM).expect(
      400,
    );
    expect(res.body.error).toBe('invalid_grant');
  });

  it('enforces the IP restriction', async () => {
    const elsewhere = await createKey({
      requireIpRestriction: true,
      allowedIpRanges: ['203.0.113.0/24'],
    });
    expect(
      (await exchange({ api_key: elsewhere.plainKey }).expect(400)).body.error,
    ).toBe('invalid_grant');

    // supertest connects from the loopback address.
    const local = await createKey({
      requireIpRestriction: true,
      allowedIpRanges: ['127.0.0.0/8', '::1'],
    });
    await exchange({ api_key: local.plainKey }).expect(200);
  });

  it('refuses an invalid IP range with 400 instead of storing it', async () => {
    const res = await http()
      .post(`${ADMIN}/${serviceAccountId}/api-keys`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ requireIpRestriction: true, allowedIpRanges: ['10.0.0.0/33'] })
      .expect(400);
    expect(JSON.stringify(res.body.message)).toContain('allowedIpRanges[0]');
    expect(JSON.stringify(res.body)).not.toContain('10.0.0.0');
  });

  it("changes a key's IP ranges and limits, and the exchange follows", async () => {
    const key = await createKey({
      requireIpRestriction: true,
      allowedIpRanges: ['203.0.113.0/24'],
    });
    await exchange({ api_key: key.plainKey }).expect(400);

    const updated = await http()
      .put(`${ADMIN}/${serviceAccountId}/api-keys/${key.id}`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ allowedIpRanges: ['127.0.0.0/8', '::1'], rateLimitPerMinute: 50 })
      .expect(200);
    expect(updated.body).toMatchObject({
      requireIpRestriction: true,
      allowedIpRanges: ['127.0.0.0/8', '::1'],
      rateLimitPerMinute: 50,
      scopes: ['orders:read', 'orders:write'],
    });
    expect(updated.body).not.toHaveProperty('keyHash');

    // The list shows what was saved.
    const list = await http()
      .get(`${ADMIN}/${serviceAccountId}/api-keys`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .expect(200);
    expect(
      (list.body as { id: string }[]).find((k) => k.id === key.id),
    ).toMatchObject({ allowedIpRanges: ['127.0.0.0/8', '::1'] });

    await exchange({ api_key: key.plainKey }).expect(200);

    await http()
      .put(`${ADMIN}/${serviceAccountId}/api-keys/${key.id}`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ allowedIpRanges: ['office'] })
      .expect(400);
  });

  it('refuses allowedIps on a service account: ranges belong to keys', async () => {
    await http()
      .put(`${ADMIN}/${serviceAccountId}`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ name: 'billing-sync', allowedIps: ['10.0.0.0/8'] })
      .expect(400);
  });

  it('requires api_key', async () => {
    const res = await exchange({}).expect(400);
    expect(res.body.error).toBe('invalid_request');
  });
  describe('introspection by a resource server (RFC 8707 resource)', () => {
    const API = 'https://orders.e2e-api-key.example.com';
    const secrets: Record<string, string> = {};
    const createClient = async (body: Record<string, unknown>) => {
      const res = await http()
        .post(`/admin/realms/${REALM}/clients`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send({ clientType: 'CONFIDENTIAL', ...body })
        .expect(201);
      secrets[body['clientId'] as string] = (
        res.body as { clientSecret: string }
      ).clientSecret;
    };
    const introspectAs = async (clientId: string, token: string) =>
      (
        await http()
          .post(`${OIDC}/token/introspect`)
          .type('form')
          .send({
            token,
            client_id: clientId,
            client_secret: secrets[clientId],
          })
          .expect(200)
      ).body as Record<string, unknown>;

    beforeAll(async () => {
      await createClient({
        clientId: 'sa-orders-api',
        grantTypes: ['client_credentials'],
        resourceIdentifier: API,
      });
      await createClient({
        clientId: 'sa-third-party',
        grantTypes: ['client_credentials'],
      });
    });

    it('requires a granted scope when the key requests a resource', async () => {
      const key = await createKey({ scopes: [] });
      const denied = await exchange({
        api_key: key.plainKey,
        resource: API,
      }).expect(400);
      expect(denied.body.error).toBe('invalid_scope');
      expect(denied.body).not.toHaveProperty('access_token');
      const issued = await exchange({ api_key: key.plainKey }).expect(200);
      expect(issued.body).not.toHaveProperty('scope');
    });

    it('the API the token names in aud can introspect it while the key works; no one else can', async () => {
      const key = await createKey();
      const res = await exchange({
        api_key: key.plainKey,
        resource: API,
      }).expect(200);
      const token = res.body.access_token as string;

      await expect(introspectAs('sa-orders-api', token)).resolves.toMatchObject(
        {
          active: true,
          sub: `service-account:${serviceAccountId}`,
          client_id: `service-account:${serviceAccountId}`,
          aud: API,
          scope: 'orders:read orders:write',
        },
      );
      await expect(introspectAs('sa-third-party', token)).resolves.toEqual({
        active: false,
      });

      await http()
        .post(`${ADMIN}/${serviceAccountId}/api-keys/${key.id}/revoke`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .expect(200);
      await expect(introspectAs('sa-orders-api', token)).resolves.toEqual({
        active: false,
      });
    });

    it('a token without a resource can be introspected by no client', async () => {
      const key = await createKey();
      const res = await exchange({ api_key: key.plainKey }).expect(200);
      for (const client of ['sa-orders-api', 'sa-third-party']) {
        await expect(
          introspectAs(client, res.body.access_token as string),
        ).resolves.toEqual({ active: false });
      }
    });

    it('refuses a resource that is no resource server of the realm', async () => {
      const key = await createKey();
      const res = await exchange({
        api_key: key.plainKey,
        resource: 'https://unknown.example.com',
      }).expect(400);
      expect(res.body.error).toBe('invalid_target');
    });
  });
});
