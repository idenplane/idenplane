import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { generateKeyPair, exportJWK } from 'jose';
import * as safeHttp from '../src/common/security/safe-http-client';
import { ScopeSeedService } from '../src/scopes/scope-seed.service';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';

/**
 * Dynamic client registration (RFC 7591) and the client configuration
 * endpoint (RFC 7592): an application registers itself with an initial
 * access token (or, when the realm allows it, without one), within the
 * realm's policy, and then manages its registration with the registration
 * access token it got back.
 */
describe('Dynamic client registration (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;

  const REALM = 'e2e-dcr';
  const BASE = `/realms/${REALM}/clients-registrations/openid-connect`;
  const IAT = `/admin/realms/${REALM}/clients-initial-access`;
  const http = () => request(app.getHttpServer());

  const setRealm = (body: Record<string, unknown>) =>
    http()
      .put(`/admin/realms/${REALM}`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send(body)
      .expect(200);

  const createIat = async (body: Record<string, unknown> = {}) =>
    (
      await http()
        .post(IAT)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send(body)
        .expect(201)
    ).body as { id: string; token: string; remainingCount: number };

  const register = (body: Record<string, unknown>, token?: string) => {
    const req = http().post(BASE);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  };

  const app1 = {
    client_name: 'Partner app',
    redirect_uris: ['https://app.example.com/callback'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'client_secret_basic',
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    const seeded = await ctx.seedTestRealm(REALM);
    await app.get(ScopeSeedService).seedDefaultScopes(seeded.realm.id);
  }, 30_000);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  describe('while the realm has it off (the default)', () => {
    it('leaves registration_endpoint out of discovery', async () => {
      const res = await http()
        .get(`/realms/${REALM}/.well-known/openid-configuration`)
        .expect(200);
      expect(res.body).not.toHaveProperty('registration_endpoint');
    });

    it('refuses registration even with an initial access token', async () => {
      const iat = await createIat();
      const res = await register(app1, iat.token).expect(403);
      expect(res.body.error).toBe('access_denied');
    });
  });

  describe('with registration on', () => {
    beforeAll(async () => {
      await setRealm({
        clientRegistrationEnabled: true,
        clientRegistrationRedirectHosts: ['app.example.com', '*.example.org'],
      });
    });

    it('publishes registration_endpoint in discovery', async () => {
      const res = await http()
        .get(`/realms/${REALM}/.well-known/openid-configuration`)
        .expect(200);
      expect(res.body.registration_endpoint).toMatch(
        new RegExp(`/realms/${REALM}/clients-registrations/openid-connect$`),
      );
    });

    it('needs an initial access token', async () => {
      const res = await register(app1).expect(401);
      expect(res.body.error).toBe('invalid_token');
      expect(res.headers['www-authenticate']).toMatch(/^Bearer error=/);

      await register(app1, 'not-a-token').expect(401);
    });

    it('assigns groups only when allowed by policy and requested at registration', async () => {
      const withGroups = { ...app1, scope: 'openid groups' };
      const iat = await createIat();
      await register(withGroups, iat.token).expect(400);
      const assigned = (clientId: string) =>
        ctx.prisma.clientOptionalScope.count({
          where: {
            client: { clientId, realm: { name: REALM } },
            clientScope: { name: 'groups' },
          },
        });
      const plain = await register(app1, iat.token).expect(201);
      expect(await assigned(plain.body.client_id)).toBe(0);
      await setRealm({ clientRegistrationScopes: ['groups'] });
      try {
        const created = await register(
          withGroups,
          (await createIat()).token,
        ).expect(201);
        expect(await assigned(created.body.client_id)).toBe(1);
      } finally {
        await setRealm({ clientRegistrationScopes: [] });
      }
    });

    it('registers, reads, updates and deletes a client', async () => {
      const iat = await createIat();
      expect(iat.token).toEqual(expect.any(String));

      // Register (RFC 7591).
      const created = await register(app1, iat.token).expect(201);
      expect(created.headers['cache-control']).toBe('no-store');
      const info = created.body as Record<string, unknown>;
      expect(info).toMatchObject({
        client_id: expect.any(String),
        client_secret: expect.any(String),
        client_secret_expires_at: 0,
        client_id_issued_at: expect.any(Number),
        registration_access_token: expect.any(String),
        client_name: 'Partner app',
        redirect_uris: ['https://app.example.com/callback'],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_basic',
      });
      const clientId = info['client_id'] as string;
      expect(info['registration_client_uri']).toMatch(
        new RegExp(`${BASE}/${clientId}$`),
      );

      // Stored as a dynamically registered client, needing consent, with
      // no roles, and only a hash of the registration access token.
      const stored = await ctx.prisma.client.findFirstOrThrow({
        where: { clientId, realm: { name: REALM } },
      });
      expect(stored.dynamicallyRegistered).toBe(true);
      expect(stored.requireConsent).toBe(true);
      expect(stored.serviceAccountUserId).toBeNull();
      expect(stored.registrationAccessTokenHash).toEqual(expect.any(String));
      expect(stored.registrationAccessTokenHash).not.toBe(
        info['registration_access_token'],
      );
      expect(
        await ctx.prisma.role.count({ where: { clientId: stored.id } }),
      ).toBe(0);

      // Read (RFC 7592 §2.1).
      const rat1 = info['registration_access_token'] as string;
      const read = await http()
        .get(`${BASE}/${clientId}`)
        .set('Authorization', `Bearer ${rat1}`)
        .expect(200);
      expect(read.body).toMatchObject({
        client_id: clientId,
        client_name: 'Partner app',
      });
      expect(read.body).not.toHaveProperty('client_secret');

      // Update (RFC 7592 §2.2): a new registration access token, the old
      // one stops working.
      const updated = await http()
        .put(`${BASE}/${clientId}`)
        .set('Authorization', `Bearer ${rat1}`)
        .send({
          ...app1,
          client_id: clientId,
          client_name: 'Partner app v2',
          redirect_uris: ['https://eu.example.org/callback'],
        })
        .expect(200);
      expect(updated.body).toMatchObject({
        client_id: clientId,
        client_name: 'Partner app v2',
        redirect_uris: ['https://eu.example.org/callback'],
      });
      const rat2 = updated.body.registration_access_token as string;
      expect(rat2).toEqual(expect.any(String));
      expect(rat2).not.toBe(rat1);
      await http()
        .get(`${BASE}/${clientId}`)
        .set('Authorization', `Bearer ${rat1}`)
        .expect(401);
      await http()
        .get(`${BASE}/${clientId}`)
        .set('Authorization', `Bearer ${rat2}`)
        .expect(200);

      // A token for one client does not open another.
      const other = await register(app1, (await createIat()).token).expect(201);
      await http()
        .get(`${BASE}/${other.body.client_id as string}`)
        .set('Authorization', `Bearer ${rat2}`)
        .expect(401);

      // Delete (RFC 7592 §2.3).
      await http()
        .delete(`${BASE}/${clientId}`)
        .set('Authorization', `Bearer ${rat2}`)
        .expect(204);
      expect(
        await ctx.prisma.client.count({
          where: { clientId, realm: { name: REALM } },
        }),
      ).toBe(0);
      await http()
        .get(`${BASE}/${clientId}`)
        .set('Authorization', `Bearer ${rat2}`)
        .expect(401);
    });

    it('issues a client secret that works at the token endpoint', async () => {
      await setRealm({
        clientRegistrationGrantTypes: [
          'authorization_code',
          'refresh_token',
          'client_credentials',
        ],
      });
      try {
        const created = await register(
          { ...app1, grant_types: ['client_credentials'], response_types: [] },
          (await createIat()).token,
        ).expect(201);
        const { client_id, client_secret } = created.body as {
          client_id: string;
          client_secret: string;
        };
        const token = await http()
          .post(`/realms/${REALM}/protocol/openid-connect/token`)
          .auth(client_id, client_secret)
          .type('form')
          .send({ grant_type: 'client_credentials' })
          .expect(200);
        expect(token.body.access_token).toEqual(expect.any(String));

        // Its service account has no roles at all, let alone admin ones.
        const stored = await ctx.prisma.client.findFirstOrThrow({
          where: { clientId: client_id, realm: { name: REALM } },
        });
        expect(stored.serviceAccountUserId).toEqual(expect.any(String));
        expect(
          await ctx.prisma.userRole.count({
            where: { userId: stored.serviceAccountUserId! },
          }),
        ).toBe(0);
      } finally {
        await setRealm({
          clientRegistrationGrantTypes: ['authorization_code', 'refresh_token'],
        });
      }
    });

    it('enforces the realm policy', async () => {
      const iat = await createIat({ count: 10 });
      const refused = async (
        body: Record<string, unknown>,
        error: string,
      ): Promise<void> => {
        const res = await register({ ...app1, ...body }, iat.token).expect(400);
        expect(res.body.error).toBe(error);
      };

      // A host the policy does not list, and plain http off loopback.
      await refused(
        { redirect_uris: ['https://evil.example.net/cb'] },
        'invalid_redirect_uri',
      );
      await refused(
        { redirect_uris: ['http://app.example.com/cb'] },
        'invalid_redirect_uri',
      );
      // `*.example.org` covers subdomains only.
      await refused(
        { redirect_uris: ['https://example.org/cb'] },
        'invalid_redirect_uri',
      );
      // A grant type the policy does not allow, or never offered.
      await refused(
        { grant_types: ['client_credentials'] },
        'invalid_client_metadata',
      );
      await refused({ grant_types: ['password'] }, 'invalid_client_metadata');
      // An auth method the policy does not allow.
      await refused(
        { token_endpoint_auth_method: 'client_secret_post' },
        'invalid_client_metadata',
      );
      // jwks and jwks_uri together.
      await refused(
        {
          token_endpoint_auth_method: 'private_key_jwt',
          jwks: { keys: [] },
          jwks_uri: 'https://app.example.com/jwks.json',
        },
        'invalid_client_metadata',
      );
      // A scope the policy does not allow.
      await refused({ scope: 'openid admin' }, 'invalid_client_metadata');

      // None of the refused requests used the token up.
      const list = (
        await http()
          .get(IAT)
          .set('x-admin-api-key', TEST_ADMIN_API_KEY)
          .expect(200)
      ).body as Array<{ id: string; remainingCount: number }>;
      expect(list.find((t) => t.id === iat.id)?.remainingCount).toBe(10);
    });

    it('checks a jwks_uri by fetching it', async () => {
      const { publicKey } = await generateKeyPair('RS256');
      const jwk = { ...(await exportJWK(publicKey)), use: 'sig', alg: 'RS256' };
      const fetched = jest
        .spyOn(safeHttp, 'safeGet')
        .mockResolvedValueOnce({
          statusCode: 200,
          body: JSON.stringify({ keys: [jwk] }),
        } as Awaited<ReturnType<typeof safeHttp.safeGet>>)
        .mockResolvedValueOnce({
          statusCode: 404,
          body: 'not found',
        } as Awaited<ReturnType<typeof safeHttp.safeGet>>);
      const iat = await createIat({ count: 2 });
      const body = {
        ...app1,
        token_endpoint_auth_method: 'private_key_jwt',
        jwks_uri: 'https://app.example.com/jwks.json',
      };

      const ok = await register(body, iat.token).expect(201);
      expect(ok.body.jwks_uri).toBe('https://app.example.com/jwks.json');
      expect(ok.body).not.toHaveProperty('client_secret');

      const bad = await register(body, iat.token).expect(400);
      expect(bad.body.error).toBe('invalid_client_metadata');
      expect(bad.body.error_description).toMatch(/jwks_uri/);
      expect(fetched).toHaveBeenCalledTimes(2);
    });

    it('limits an initial access token by count and time', async () => {
      const once = await createIat({ count: 1 });
      await register(app1, once.token).expect(201);
      await register(app1, once.token).expect(401);

      const expiring = await createIat({ count: 5 });
      await ctx.prisma.clientInitialAccessToken.update({
        where: { id: expiring.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await register(app1, expiring.token).expect(401);

      // Stored hashed, listed without the token, and revocable.
      const row = await ctx.prisma.clientInitialAccessToken.findUniqueOrThrow({
        where: { id: expiring.id },
      });
      expect(row.tokenHash).not.toBe(expiring.token);
      const list = await http()
        .get(IAT)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .expect(200);
      expect(JSON.stringify(list.body)).not.toContain(expiring.token);
      const revoked = await createIat();
      await http()
        .delete(`${IAT}/${revoked.id}`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .expect(204);
      await register(app1, revoked.token).expect(401);
    });

    it('allows registration without a token only when the realm is open', async () => {
      await setRealm({ clientRegistrationOpen: true });
      try {
        const res = await register(app1).expect(201);
        expect(res.body.client_id).toEqual(expect.any(String));
      } finally {
        await setRealm({ clientRegistrationOpen: false });
      }
      await register(app1).expect(401);
    });

    it('records audit events', async () => {
      await setRealm({ eventsEnabled: true, adminEventsEnabled: true });
      try {
        const created = await register(app1, (await createIat()).token).expect(
          201,
        );
        const clientId = created.body.client_id as string;
        await http()
          .delete(`${BASE}/${clientId}`)
          .set(
            'Authorization',
            `Bearer ${created.body.registration_access_token as string}`,
          )
          .expect(204);
        await register(
          { ...app1, redirect_uris: ['https://evil.example.net/cb'] },
          (await createIat()).token,
        ).expect(400);

        const realm = await ctx.prisma.realm.findUniqueOrThrow({
          where: { name: REALM },
        });
        // Login and admin events are both written in the background, so
        // wait for every expected row of each before asserting.
        const types = async () =>
          (
            await ctx.prisma.loginEvent.findMany({
              where: { realmId: realm.id },
              select: { type: true, clientId: true },
            })
          ).map((e) => e.type);
        const findAdminEvents = () =>
          ctx.prisma.adminEvent.findMany({
            where: { realmId: realm.id, resourcePath: { contains: clientId } },
          });
        for (let i = 0; i < 50; i++) {
          const seen = await types();
          const ops = (await findAdminEvents()).map((e) => e.operationType);
          if (
            seen.includes('CLIENT_REGISTER') &&
            seen.includes('CLIENT_DELETE') &&
            seen.includes('CLIENT_REGISTER_ERROR') &&
            ops.includes('CREATE') &&
            ops.includes('DELETE')
          ) {
            break;
          }
          await new Promise((r) => setTimeout(r, 100));
        }
        expect(await types()).toEqual(
          expect.arrayContaining([
            'CLIENT_REGISTER',
            'CLIENT_DELETE',
            'CLIENT_REGISTER_ERROR',
          ]),
        );
        const adminEvents = await findAdminEvents();
        expect(adminEvents.map((e) => e.operationType)).toEqual(
          expect.arrayContaining(['CREATE', 'DELETE']),
        );
        expect(adminEvents[0].adminUserId).toBe('client-registration');
      } finally {
        await setRealm({ eventsEnabled: false, adminEventsEnabled: false });
      }
    });

    it('rate-limits the endpoint per address', async () => {
      const saved = process.env['CLIENT_REGISTRATION_RATE_LIMIT'];
      process.env['CLIENT_REGISTRATION_RATE_LIMIT'] = '2';
      try {
        const statuses: number[] = [];
        for (let i = 0; i < 4; i++) {
          statuses.push((await register(app1, 'not-a-token')).status);
        }
        expect(statuses).toContain(429);
      } finally {
        process.env['CLIENT_REGISTRATION_RATE_LIMIT'] = saved;
      }
    });
  });
});
