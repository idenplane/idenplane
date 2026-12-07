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
 * One pagination convention for the admin API (0.32.0): `first`/`max` on
 * every paged list, validated the same way, with the names each endpoint
 * used before kept as deprecated aliases.
 */
describe('Admin API pagination (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM = 'e2e-pagination';
  const base = `/admin/realms/${REALM}`;

  const get = (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

  /** Asserts a 400 whose message lists `message`. */
  async function expect400(path: string, message: string) {
    const res = await get(path).expect(400);
    expect(res.body.message).toEqual(expect.arrayContaining([message]));
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);

    // Six users in all: the seeded one and five more, created in order.
    for (let i = 1; i <= 5; i++) {
      await request(app.getHttpServer())
        .post(`${base}/users`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send({
          username: `page-user-${i}`,
          email: `page-user-${i}@example.com`,
        })
        .expect(201);
    }

    // Five login events, one second apart.
    const t0 = Date.now() - 60_000;
    for (let i = 0; i < 5; i++) {
      await ctx.prisma.loginEvent.create({
        data: {
          realmId: seeded.realm.id,
          type: 'LOGIN',
          createdAt: new Date(t0 + i * 1000),
        },
      });
    }

    // Four admin events, one second apart (the realm records none itself:
    // admin events are off by default).
    for (let i = 0; i < 4; i++) {
      await ctx.prisma.adminEvent.create({
        data: {
          realmId: seeded.realm.id,
          adminUserId: 'e2e-admin',
          operationType: 'CREATE',
          resourceType: 'USER',
          resourcePath: `users/page-${i}`,
          createdAt: new Date(t0 + i * 1000),
        },
      });
    }
  });

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  // ─── Users (page/limit aliases) ─────────────────────────────

  describe('GET /users', () => {
    let all: string[];

    beforeAll(async () => {
      const res = await get(`${base}/users?max=100`).expect(200);
      all = ids(res.body.users);
      expect(all).toHaveLength(6);
      expect(res.body.total).toBe(6);
    });

    it('defaults to the first 20', async () => {
      const res = await get(`${base}/users`).expect(200);
      expect(ids(res.body.users)).toEqual(all);
    });

    it('pages with first/max and keeps the total', async () => {
      const res = await get(`${base}/users?first=2&max=2`).expect(200);
      expect(ids(res.body.users)).toEqual(all.slice(2, 4));
      expect(res.body.total).toBe(6);
    });

    it('returns nothing past the end', async () => {
      const res = await get(`${base}/users?first=6&max=5`).expect(200);
      expect(res.body.users).toEqual([]);
      expect(res.body.total).toBe(6);
    });

    it('still accepts the deprecated page/limit', async () => {
      const res = await get(`${base}/users?page=2&limit=2`).expect(200);
      expect(ids(res.body.users)).toEqual(all.slice(2, 4));
      const limitOnly = await get(`${base}/users?limit=3`).expect(200);
      expect(ids(limitOnly.body.users)).toEqual(all.slice(0, 3));
    });

    it('lets first/max win over page/limit', async () => {
      const res = await get(
        `${base}/users?first=1&max=1&page=3&limit=3`,
      ).expect(200);
      expect(ids(res.body.users)).toEqual(all.slice(1, 2));
    });

    it('keeps the filters working next to first/max', async () => {
      const res = await get(
        `${base}/users?search=page-user&first=1&max=2`,
      ).expect(200);
      expect(res.body.total).toBe(5);
      expect(res.body.users).toHaveLength(2);
    });

    it('accepts max=1000 and refuses max=1001', async () => {
      await get(`${base}/users?max=1000`).expect(200);
      await expect400(
        `${base}/users?max=1001`,
        'max must not be greater than 1000',
      );
      await expect400(
        `${base}/users?limit=1001`,
        'limit must not be greater than 1000',
      );
    });

    it.each([
      ['first=-1', 'first must be an integer'],
      ['first=abc', 'first must be an integer'],
      ['max=0', 'max must not be less than 1'],
      ['max=2.5', 'max must be an integer'],
      ['page=0', 'page must not be less than 1'],
    ])('refuses %s', async (query, message) => {
      await expect400(`${base}/users?${query}`, message);
    });

    it('still refuses a paging name it never had (skip)', async () => {
      await get(`${base}/users?skip=1`).expect(400);
    });
  });

  // ─── A user's consent history (page/limit aliases) ──────────

  describe('GET /users/:id/consents/history', () => {
    const path = () => `${base}/users/${seeded.user.id}/consents/history`;

    it('pages with first/max and reports the page first falls on', async () => {
      const res = await get(`${path()}?first=20&max=10`).expect(200);
      expect(res.body).toEqual({
        history: [],
        total: 0,
        page: 3,
        pageSize: 10,
      });
    });

    it('still accepts page/limit', async () => {
      const res = await get(`${path()}?page=3&limit=10`).expect(200);
      expect(res.body).toMatchObject({ page: 3, pageSize: 10 });
    });

    it('caps max at 100', async () => {
      await get(`${path()}?max=100`).expect(200);
      await expect400(`${path()}?max=101`, 'max must not be greater than 100');
    });
  });

  // ─── Login and admin events (first/max) ─────────────────────

  describe('GET /events and /admin-events', () => {
    it('pages login events with first/max', async () => {
      const full = await get(`${base}/events`).expect(200);
      expect(full.body).toHaveLength(5);
      const res = await get(`${base}/events?first=1&max=2`).expect(200);
      expect(ids(res.body)).toEqual(ids(full.body).slice(1, 3));
    });

    it('caps max at 1000 and refuses bad values', async () => {
      await get(`${base}/events?first=0&max=1000`).expect(200);
      await expect400(
        `${base}/events?max=1001`,
        'max must not be greater than 1000',
      );
      // These used to reach the database and answer 500.
      await expect400(`${base}/events?first=-1`, 'first must be an integer');
      await expect400(`${base}/events?max=abc`, 'max must be an integer');
    });

    it('pages admin events with first/max', async () => {
      const full = await get(`${base}/admin-events`).expect(200);
      expect(full.body).toHaveLength(4);
      const res = await get(`${base}/admin-events?first=1&max=2`).expect(200);
      expect(ids(res.body)).toEqual(ids(full.body).slice(1, 3));
      await expect400(
        `${base}/admin-events?max=1001`,
        'max must not be greater than 1000',
      );
    });
  });

  // ─── Event exports (offset/limit aliases) ───────────────────

  describe('GET /events/login/export', () => {
    const path = `${base}/events/login/export`;

    it('pages with first/max and the deprecated offset/limit', async () => {
      const full = await get(path).expect(200);
      expect(full.body).toHaveLength(5);
      const canonical = await get(`${path}?first=1&max=2`).expect(200);
      expect(ids(canonical.body)).toEqual(ids(full.body).slice(1, 3));
      const alias = await get(`${path}?offset=1&limit=2`).expect(200);
      expect(ids(alias.body)).toEqual(ids(full.body).slice(1, 3));
      const both = await get(`${path}?first=0&offset=3&max=1`).expect(200);
      expect(ids(both.body)).toEqual(ids(full.body).slice(0, 1));
    });

    it('keeps the 10000 cap', async () => {
      await get(`${path}?max=10000`).expect(200);
      await expect400(
        `${path}?max=10001`,
        'max must not be greater than 10000',
      );
      await expect400(
        `${path}?limit=10001`,
        'limit must not be greater than 10000',
      );
      await expect400(`${path}?offset=-1`, 'offset must be an integer');
    });

    it('applies to the admin events export too', async () => {
      await get(`${base}/events/admin/export?first=0&max=1`).expect(200);
      await expect400(
        `${base}/events/admin/export?limit=0`,
        'limit must not be less than 1',
      );
    });
  });

  // ─── Risk lists: {items, total, first, max} ─────────────────

  describe.each([
    'risk-assessments',
    'continuous-verification/events',
    'continuous-verification/session-profiles',
    'session-risk',
  ])('GET /%s', (list) => {
    it('echoes first/max and caps max at 200', async () => {
      const res = await get(`${base}/${list}?first=5&max=200`).expect(200);
      expect(res.body).toMatchObject({ items: [], first: 5, max: 200 });
      const dflt = await get(`${base}/${list}`).expect(200);
      expect(dflt.body).toMatchObject({ first: 0, max: 50 });
      // Over 200 was clamped while max=201 was echoed back; now it is a 400.
      await expect400(
        `${base}/${list}?max=201`,
        'max must not be greater than 200',
      );
      await expect400(`${base}/${list}?first=-1`, 'first must be an integer');
    });
  });

  // ─── NHI audit logs (first/max) ─────────────────────────────

  describe('GET /nhi/audit-logs', () => {
    it('caps max at 1000', async () => {
      const res = await get(`${base}/nhi/audit-logs?first=0&max=1000`).expect(
        200,
      );
      expect(Array.isArray(res.body)).toBe(true);
      await expect400(
        `${base}/nhi/audit-logs?max=1001`,
        'max must not be greater than 1000',
      );
    });
  });

  // ─── Webhook deliveries (new first/max) ─────────────────────

  describe('GET /webhooks/:id/deliveries', () => {
    let webhookId: string;
    let deliveries: string[];

    beforeAll(async () => {
      const webhook = await ctx.prisma.webhook.create({
        data: {
          realmId: seeded.realm.id,
          url: 'https://hooks.example.com/idenplane',
          secret: 'placeholder',
        },
      });
      webhookId = webhook.id;
      const t0 = Date.now() - 60_000;
      deliveries = [];
      for (let i = 0; i < 3; i++) {
        const d = await ctx.prisma.webhookDelivery.create({
          data: {
            webhookId,
            eventType: 'user.created',
            payload: {},
            createdAt: new Date(t0 + i * 1000),
          },
        });
        deliveries.unshift(d.id); // newest first
      }
    });

    it('returns the newest 100 by default', async () => {
      const res = await get(`${base}/webhooks/${webhookId}/deliveries`).expect(
        200,
      );
      expect(ids(res.body)).toEqual(deliveries);
    });

    it('pages with first/max', async () => {
      const res = await get(
        `${base}/webhooks/${webhookId}/deliveries?first=1&max=1`,
      ).expect(200);
      expect(ids(res.body)).toEqual(deliveries.slice(1, 2));
      await expect400(
        `${base}/webhooks/${webhookId}/deliveries?max=1001`,
        'max must not be greater than 1000',
      );
    });
  });

  // ─── Pending registrations (skip/take aliases) ──────────────

  describe('GET /realms/:realm/registration/pending', () => {
    const path = `/realms/${REALM}/registration/pending`;

    it('accepts first/max and the deprecated skip/take', async () => {
      const res = await get(`${path}?first=0&max=5`).expect(200);
      expect(res.body).toMatchObject({ users: [], total: 0 });
      await get(`${path}?skip=0&take=5`).expect(200);
    });

    it('caps max at 1000 and refuses bad values', async () => {
      await expect400(`${path}?max=1001`, 'max must not be greater than 1000');
      await expect400(
        `${path}?take=1001`,
        'take must not be greater than 1000',
      );
      await expect400(`${path}?skip=-3`, 'skip must be an integer');
    });
  });

  // ─── Upgrade history and audit (limit alias) ────────────────

  describe('GET /admin/upgrade/history and /audit', () => {
    it('accept max and the deprecated limit, up to 100', async () => {
      const history = await get('/admin/upgrade/history?max=100').expect(200);
      expect(Array.isArray(history.body)).toBe(true);
      await get('/admin/upgrade/history?limit=5&first=0').expect(200);
      const audit = await get('/admin/upgrade/audit?limit=100').expect(200);
      expect(audit.body).toHaveProperty('entries');
      expect(audit.body).toHaveProperty('total');
    });

    it('refuse what they used to clamp or ignore', async () => {
      await expect400(
        '/admin/upgrade/history?limit=101',
        'limit must not be greater than 100',
      );
      await expect400(
        '/admin/upgrade/audit?max=500',
        'max must not be greater than 100',
      );
      await expect400(
        '/admin/upgrade/history?limit=abc',
        'limit must be an integer',
      );
    });
  });
});
