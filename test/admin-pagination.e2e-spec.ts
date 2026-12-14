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
 * every paged list, validated the same way. The names some endpoints used
 * before (page/limit, offset/limit, skip/take, limit) were deprecated
 * aliases until 1.0 and are refused now, on every paged list.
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

  /** Asserts that `name` (a paging name removed in 1.0) is refused. */
  const expectRemoved = (path: string, name: string) =>
    expect400(path, `${name} is not supported: use first and max`);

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

  describe('lists with opt-in pagination', () => {
    let groupId: string;
    const orgSlug = 'pagination-org';

    beforeAll(async () => {
      const { id: realmId } = seeded.realm;
      const group = await ctx.prisma.group.create({
        data: { realmId, name: 'page-group-000' },
      });
      groupId = group.id;
      await ctx.prisma.group.createMany({
        data: Array.from({ length: 101 }, (_, index) => ({
          realmId,
          name: `page-group-${String(index + 1).padStart(3, '0')}`,
        })),
      });
      const users = await ctx.prisma.user.findMany({ where: { realmId } });
      await ctx.prisma.userGroup.createMany({
        data: users.map(({ id: userId }) => ({ groupId, userId })),
      });

      const t0 = Date.now();
      await ctx.prisma.client.createMany({
        data: [1, 2].map((i) => ({
          realmId,
          clientId: `page-client-${i}`,
          redirectUris: [],
          webOrigins: [],
          createdAt: new Date(t0 + i * 1000),
        })),
      });
      await ctx.prisma.role.createMany({
        data: [null, seeded.client.id].flatMap((clientId) =>
          [1, 2, 3].map((i) => ({ realmId, clientId, name: `page-role-${i}` })),
        ),
      });
      const org = await ctx.prisma.organization.create({
        data: { realmId, slug: orgSlug, name: 'Pagination Organization' },
      });
      await ctx.prisma.organizationMember.createMany({
        data: users.map(({ id: userId }, i) => ({
          organizationId: org.id,
          userId,
          joinedAt: new Date(t0 + i * 1000),
        })),
      });

      const expiresAt = new Date(t0 + 60 * 60 * 1000);
      const session = { userId: seeded.user.id, realmId, expiresAt };
      await ctx.prisma.session.createMany({
        data: [2, 0].map((i) => ({
          ...session,
          createdAt: new Date(t0 - i * 1000),
        })),
      });
      await ctx.prisma.loginSession.create({
        data: {
          ...session,
          tokenHash: `${REALM}-session`,
          createdAt: new Date(t0 - 1000),
        },
      });
    });

    it('keeps the full group list and supports either paging parameter alone', async () => {
      const path = `${base}/groups`;
      const full = await get(path).expect(200);
      expect(full.body).toHaveLength(102);
      const offset = await get(`${path}?first=1`).expect(200);
      expect(offset.body).toEqual(full.body.slice(1, 101));
      const max = await get(`${path}?max=1`).expect(200);
      expect(max.body).toEqual(full.body.slice(0, 1));
      const legacy = await get(`${path}?limit=1`).expect(200);
      expect(legacy.body).toEqual(full.body);
      const empty = await get(`${path}?first=102&max=1`).expect(200);
      expect(empty.body).toEqual([]);
    });

    it.each<[string, () => string, number]>([
      ['clients', () => 'clients', 3],
      ['realm roles', () => 'roles', 3],
      ['client roles', () => `clients/${seeded.client.id}/roles`, 3],
      ['group members', () => `groups/${groupId}/members`, 6],
      ['organization members', () => `organizations/${orgSlug}/members`, 6],
      ['realm sessions', () => 'sessions', 3],
      ['user sessions', () => `users/${seeded.user.id}/sessions`, 3],
    ])('pages %s on both admin paths', async (_name, resource, total) => {
      const path = `${base}/${resource()}`;
      const full = await get(path).expect(200);
      expect(full.body).toHaveLength(total);
      const page = `${path}?first=1&max=1`;
      const legacy = await get(page).expect(200);
      const versioned = await get(`/api/v1${page}`).expect(200);
      expect(legacy.body).toEqual(full.body.slice(1, 2));
      expect(versioned.body).toEqual(legacy.body);
    });

    it('validates pagination for database and merged lists', async () => {
      await expect400(`${base}/groups?max=0`, 'max must not be less than 1');
      await expect400(
        `/api/v1${base}/sessions?first=1&first=2`,
        'first must be an integer',
      );
      await expect400(
        `${base}/sessions?max=1001`,
        'max must not be greater than 1000',
      );
    });
  });

  // ─── Users ──────────────────────────────────────────────────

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

    it.each(['page', 'limit', 'offset', 'skip', 'take'])(
      'refuses the removed %s, even next to first/max',
      async (name) => {
        await expectRemoved(`${base}/users?${name}=2`, name);
        await expectRemoved(`${base}/users?first=0&max=2&${name}=2`, name);
      },
    );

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
    });

    it.each([
      ['first=-1', 'first must be an integer'],
      ['first=abc', 'first must be an integer'],
      ['max=0', 'max must not be less than 1'],
      ['max=2.5', 'max must be an integer'],
    ])('refuses %s', async (query, message) => {
      await expect400(`${base}/users?${query}`, message);
    });
  });

  // ─── A user's consent history ───────────────────────────────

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

    it('refuses the removed page/limit instead of ignoring them', async () => {
      await expectRemoved(`${path()}?page=3&limit=10`, 'page');
      await expectRemoved(`${path()}?page=3&limit=10`, 'limit');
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

    it('refuses the paging names it never had instead of ignoring them', async () => {
      await expectRemoved(`${base}/events?limit=2`, 'limit');
      await expectRemoved(`${base}/admin-events?offset=2`, 'offset');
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

  it('pages login and admin events using the console lookahead', async () => {
    const realmId = seeded.realm.id;
    const loginData = Array.from({ length: 101 }, () => ({
      realmId,
      type: 'LOGIN_ERROR',
    }));
    const adminData = Array.from({ length: 101 }, (_, i) => ({
      realmId,
      adminUserId: 'console-pager',
      operationType: 'UPDATE',
      resourceType: 'USER',
      resourcePath: `users/console-pager-${i}`,
    }));
    try {
      await ctx.prisma.loginEvent.createMany({ data: loginData });
      await ctx.prisma.adminEvent.createMany({ data: adminData });
      for (const path of ['events?type=LOGIN_ERROR', 'admin-events?operationType=UPDATE&resourceType=USER']) {
        const first = (await get(`${base}/${path}&first=0&max=101`).expect(200)).body;
        const next = (await get(`${base}/${path}&first=100&max=101`).expect(200)).body;
        expect(first).toHaveLength(101);
        expect(next).toEqual(first.slice(100));
      }
    } finally {
      await ctx.prisma.loginEvent.deleteMany({ where: { realmId, type: 'LOGIN_ERROR' } });
      await ctx.prisma.adminEvent.deleteMany({ where: { realmId, adminUserId: 'console-pager' } });
    }
  });

  // ─── Event exports ──────────────────────────────────────────

  describe('GET /events/login/export', () => {
    const path = `${base}/events/login/export`;

    it('pages with first/max and refuses the removed offset/limit', async () => {
      const full = await get(path).expect(200);
      expect(full.body).toHaveLength(5);
      const canonical = await get(`${path}?first=1&max=2`).expect(200);
      expect(ids(canonical.body)).toEqual(ids(full.body).slice(1, 3));
      await expectRemoved(`${path}?offset=1&limit=2`, 'offset');
      await expectRemoved(`${path}?first=0&offset=3&max=1`, 'offset');
      await expectRemoved(`${path}?limit=2`, 'limit');
    });

    it('keeps the 10000 cap', async () => {
      await get(`${path}?max=10000`).expect(200);
      await expect400(
        `${path}?max=10001`,
        'max must not be greater than 10000',
      );
      await expect400(`${path}?first=-1`, 'first must be an integer');
    });

    it('applies to the admin events export too', async () => {
      await get(`${base}/events/admin/export?first=0&max=1`).expect(200);
      await expect400(
        `${base}/events/admin/export?max=0`,
        'max must not be less than 1',
      );
      await expectRemoved(`${base}/events/admin/export?limit=1`, 'limit');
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
      await expectRemoved(`${base}/${list}?page=2`, 'page');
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
      await expectRemoved(`${base}/nhi/audit-logs?limit=5`, 'limit');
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
      await expectRemoved(
        `${base}/webhooks/${webhookId}/deliveries?skip=1`,
        'skip',
      );
    });
  });

  // ─── Pending registrations ──────────────────────────────────

  describe('GET /realms/:realm/registration/pending', () => {
    const path = `/realms/${REALM}/registration/pending`;

    it('accepts first/max and refuses the removed skip/take', async () => {
      const res = await get(`${path}?first=0&max=5`).expect(200);
      expect(res.body).toMatchObject({ users: [], total: 0 });
      await expectRemoved(`${path}?skip=0&take=5`, 'skip');
      await expectRemoved(`${path}?skip=0&take=5`, 'take');
    });

    it('caps max at 1000 and refuses bad values', async () => {
      await expect400(`${path}?max=1001`, 'max must not be greater than 1000');
      await expect400(`${path}?first=-3`, 'first must be an integer');
    });
  });

  // ─── Upgrade history and audit ──────────────────────────────

  describe('GET /admin/upgrade/history and /audit', () => {
    it('returns the full audit count for partial and empty pages', async () => {
      const entries = await ctx.prisma.upgradeAuditLog.createManyAndReturn({
        data: [1, 2, 3].map((i) => ({
          fromVersion: '1.0.0',
          toVersion: '1.0.1',
          status: 'COMPLETED',
          initiatedBy: REALM,
          startedAt: new Date(Date.now() - i * 1000),
        })),
        select: { id: true },
      });
      try {
        const total = await ctx.prisma.upgradeAuditLog.count();
        const page = await get('/admin/upgrade/audit?first=1&max=1').expect(
          200,
        );
        expect(page.body.entries).toHaveLength(1);
        expect(page.body.total).toBe(total);

        const empty = await get(
          `/api/v1/admin/upgrade/audit?first=${total}&max=1`,
        ).expect(200);
        expect(empty.body).toEqual({ entries: [], total });
      } finally {
        await ctx.prisma.upgradeAuditLog.deleteMany({
          where: { id: { in: ids(entries) } },
        });
      }
    });

    it('accept max up to 100 and refuse the removed limit', async () => {
      const history = await get('/admin/upgrade/history?max=100').expect(200);
      expect(Array.isArray(history.body)).toBe(true);
      const audit = await get('/admin/upgrade/audit?max=100').expect(200);
      expect(audit.body).toHaveProperty('entries');
      expect(audit.body).toHaveProperty('total');
      await expectRemoved('/admin/upgrade/history?limit=5&first=0', 'limit');
      await expectRemoved('/admin/upgrade/audit?limit=100', 'limit');
    });

    it('refuse what they used to clamp or ignore', async () => {
      await expect400(
        '/admin/upgrade/history?max=101',
        'max must not be greater than 100',
      );
      await expect400(
        '/admin/upgrade/audit?max=500',
        'max must not be greater than 100',
      );
      await expect400(
        '/admin/upgrade/history?max=abc',
        'max must be an integer',
      );
    });
  });
});
