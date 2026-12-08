import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';

/**
 * The versioned admin API: every `/admin/...` route also answers at
 * `/api/v1/admin/...`, with the same status, body, authentication, body
 * limits and audit trail; nothing else is served under `/api/v1`.
 */
describe('Admin API under /api/v1 (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  const REALM = 'e2e-api-v1';
  const IMPORTED = ['e2e-api-v1-import-a', 'e2e-api-v1-import-b'];
  const MIGRATED = 'e2e-api-v1-migrated';
  const BASES = ['/admin', '/api/v1/admin'] as const;

  const http = () => request(app.getHttpServer());
  const admin = (r: request.Test) =>
    r.set('x-admin-api-key', TEST_ADMIN_API_KEY);
  /** An error body without its timestamp, the one part that always differs. */
  const comparable = (body: unknown) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
    const { timestamp: _timestamp, ...rest } = body as Record<string, unknown>;
    return rest;
  };
  /** The same GET at both paths: same status, same body. */
  const getBoth = async (path: string) => {
    const [plain, versioned] = await Promise.all(
      BASES.map((base) => admin(http().get(`${base}${path}`))),
    );
    expect(versioned.status).toBe(plain.status);
    expect(comparable(versioned.body)).toEqual(comparable(plain.body));
    return plain;
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    seeded = await ctx.seedTestRealm(REALM);
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { adminEventsEnabled: true },
    });
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm
      .deleteMany({ where: { name: { in: [REALM, MIGRATED, ...IMPORTED] } } })
      .catch(() => undefined);
    await ctx.cleanup();
  });

  describe('authentication', () => {
    it.each(BASES)('%s/realms needs admin credentials', async (base) => {
      const none = await http().get(`${base}/realms`);
      const wrong = await http()
        .get(`${base}/realms`)
        .set('x-admin-api-key', 'wrong-key');
      const bearer = await http()
        .get(`${base}/realms`)
        .set('Authorization', 'Bearer eyJ.not.a-token');
      expect([none.status, wrong.status, bearer.status]).toEqual([
        401, 401, 401,
      ]);
    });

    it('refuses the same way at both paths', async () => {
      const [plain, versioned] = await Promise.all(
        BASES.map((base) => http().get(`${base}/realms/${REALM}/users`)),
      );
      expect(versioned.status).toBe(401);
      expect(comparable(versioned.body)).toEqual(comparable(plain.body));
    });
  });

  describe('reads', () => {
    it('lists realms', async () => {
      const res = await getBoth('/realms');
      expect(res.status).toBe(200);
      expect(
        (res.body as Array<{ name: string }>).some((r) => r.name === REALM),
      ).toBe(true);
    });

    it('gets a realm', async () => {
      const res = await getBoth(`/realms/${REALM}`);
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('name', REALM);
    });

    it('lists users with first/max', async () => {
      const res = await getBoth(`/realms/${REALM}/users?first=0&max=10`);
      expect(res.status).toBe(200);
      expect(res.body.users.map((u: { id: string }) => u.id)).toContain(
        seeded.user.id,
      );
    });

    it('gets a client', async () => {
      const res = await getBoth(
        `/realms/${REALM}/clients/${seeded.client.clientId}`,
      );
      expect(res.status).toBe(200);
    });

    it('answers an unknown realm with the same 404', async () => {
      const res = await getBoth('/realms/e2e-api-v1-missing');
      expect(res.status).toBe(404);
    });

    it('answers an invalid query with the same 400', async () => {
      const res = await getBoth(`/realms/${REALM}/users?max=0`);
      expect(res.status).toBe(400);
    });
  });

  describe('writes', () => {
    let userId: string;

    it('creates a user at /api/v1 that /admin then reads', async () => {
      const res = await admin(
        http().post(`/api/v1/admin/realms/${REALM}/users`).send({
          username: 'v1-user',
          email: 'v1-user@example.com',
          firstName: 'Versioned',
        }),
      ).expect(201);
      userId = res.body.id;
      const read = await getBoth(`/realms/${REALM}/users/${userId}`);
      expect(read.status).toBe(200);
      expect(read.body).toMatchObject({ id: userId, username: 'v1-user' });
    });

    it('updates it at either path', async () => {
      for (const [base, firstName] of [
        ['/api/v1/admin', 'Updated-v1'],
        ['/admin', 'Updated-plain'],
      ]) {
        const res = await admin(
          http()
            .put(`${base}/realms/${REALM}/users/${userId}`)
            .send({ firstName }),
        );
        expect(res.status).toBe(200);
        const read = await getBoth(`/realms/${REALM}/users/${userId}`);
        expect(read.body.firstName).toBe(firstName);
      }
    });

    it('validates a body the same way', async () => {
      const [plain, versioned] = await Promise.all(
        BASES.map((base) =>
          admin(
            http()
              .post(`${base}/realms/${REALM}/users`)
              .send({ username: 'v1-bad', notAField: true }),
          ),
        ),
      );
      expect(plain.status).toBe(400);
      expect(versioned.status).toBe(400);
      expect(comparable(versioned.body)).toEqual(comparable(plain.body));
    });

    it('records a versioned write in the admin event trail at its /admin path', async () => {
      let events: Array<{ resourcePath: string; operationType: string }> = [];
      for (let i = 0; i < 50 && events.length === 0; i++) {
        events = await ctx.prisma.adminEvent.findMany({
          where: {
            realmId: seeded.realm.id,
            resourcePath: { contains: '/users' },
            operationType: 'CREATE',
          },
        });
        if (events.length === 0) await new Promise((r) => setTimeout(r, 100));
      }
      expect(events).toHaveLength(1);
      expect(events[0].resourcePath).toMatch(/^\/admin\/realms\/e2e-api-v1\//);
    });

    it('deletes it at /api/v1, and both paths then answer 404', async () => {
      await admin(
        http().delete(`/api/v1/admin/realms/${REALM}/users/${userId}`),
      ).expect(204);
      const read = await getBoth(`/realms/${REALM}/users/${userId}`);
      expect(read.status).toBe(404);
    });
  });

  describe('imports and body limits', () => {
    it('imports a realm at both paths', async () => {
      const results = [];
      for (const [i, base] of BASES.entries()) {
        const res = await admin(
          http()
            .post(`${base}/realms/import`)
            .send({
              version: '1.0',
              realm: {
                name: IMPORTED[i],
                displayName: 'Imported',
                enabled: true,
              },
            }),
        );
        expect(res.status).toBe(201);
        expect(res.body).toHaveProperty('realmName', IMPORTED[i]);
        results.push(Object.keys(res.body as object).sort());
      }
      expect(results[1]).toEqual(results[0]);
    });

    it('gives a versioned import the 10 MB limit', async () => {
      const users = Array.from({ length: 150 }, (_, i) => ({
        username: `bulk-${i}`,
        email: `bulk-${i}@example.com`,
        enabled: true,
        attributes: { note: ['x'.repeat(1000)] },
      }));
      const body = {
        targetRealm: MIGRATED,
        data: { realm: MIGRATED, enabled: true, users },
      };
      expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(150_000);
      const res = await admin(
        http().post('/api/v1/admin/migration/keycloak').send(body),
      );
      expect(res.status).toBe(200);
      expect(res.body.summary.users.created).toBe(150);
    }, 60_000);

    it.each(BASES)(
      'refuses a body over 100 KB at %s/realms with 413',
      async (base) => {
        const res = await admin(
          http()
            .post(`${base}/realms`)
            .send({ name: 'e2e-api-v1-big', displayName: 'x'.repeat(150_000) }),
        );
        expect(res.status).toBe(413);
      },
    );
  });

  describe('what is not under /api/v1', () => {
    it.each([
      ['GET', '/api/v1/realms/e2e-api-v1/.well-known/openid-configuration'],
      ['GET', '/api/v1/realms/e2e-api-v1/protocol/openid-connect/certs'],
      ['POST', '/api/v1/realms/e2e-api-v1/protocol/openid-connect/token'],
      ['GET', '/api/v1/health'],
      ['GET', '/api/v1/scim/v2/e2e-api-v1/ServiceProviderConfig'],
      ['GET', '/api/v2/admin/realms'],
    ])('%s %s is 404', async (method, url) => {
      const res = await admin(
        method === 'GET' ? http().get(url) : http().post(url).type('form'),
      );
      expect(res.status).toBe(404);
    });

    it('the protocol endpoints still answer at their own paths', async () => {
      await http()
        .get(`/realms/${REALM}/.well-known/openid-configuration`)
        .expect(200);
      await http()
        .get(`/realms/${REALM}/protocol/openid-connect/certs`)
        .expect(200);
    });
  });
});
