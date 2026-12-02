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
 * The event type list, wildcard validation, and admin changes reaching the
 * webhook queue through the real admin API (interceptor → admin event →
 * webhook event).
 */
describe('Webhook event types and admin events (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM_NAME = 'e2e-webhook-events-realm';
  const BASE = `/admin/realms/${REALM_NAME}`;
  const WEBHOOK_URL = 'https://example.com/hook';
  const SECRET = 'e2e-wh-secret';

  const http = () => request(app.getHttpServer());
  const admin = (req: request.Test) =>
    req.set('x-admin-api-key', TEST_ADMIN_API_KEY);

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    seeded = await ctx.seedTestRealm(REALM_NAME);
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { adminEventsEnabled: true },
    });
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm
      .delete({ where: { name: REALM_NAME } })
      .catch(() => {});
    await ctx.cleanup();
  });

  /** Waits for a queued webhook event of this type created since `since`. */
  async function queued(eventType: string, since: Date) {
    for (let i = 0; i < 30; i++) {
      const row = await ctx.prisma.webhookEvent.findFirst({
        where: {
          realmId: seeded.realm.id,
          eventType,
          createdAt: { gte: since },
        },
      });
      if (row) return row;
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  }

  describe('GET .../webhooks/event-types', () => {
    it('lists every event type with its category, admin events included', async () => {
      const res = await admin(
        http().get(`${BASE}/webhooks/event-types`),
      ).expect(200);
      const byType = new Map(
        (res.body as Array<{ type: string; category: string }>).map((e) => [
          e.type,
          e.category,
        ]),
      );
      expect(byType.get('user.login')).toBe('login');
      expect(byType.get('user.registered')).toBe('registration');
      expect(byType.get('user.created')).toBe('admin');
      expect(byType.get('role.assigned')).toBe('admin');
      expect(byType.get('nhi.credential.rotation_due')).toBe('nhi');
    });

    it('needs admin credentials', async () => {
      await http().get(`${BASE}/webhooks/event-types`).expect(401);
    });
  });

  describe('wildcards', () => {
    it('accepts * and prefix wildcards', async () => {
      const res = await admin(http().post(`${BASE}/webhooks`))
        .send({ url: WEBHOOK_URL, secret: SECRET, eventTypes: ['user.*', '*'] })
        .expect(201);
      expect(res.body.eventTypes).toEqual(['user.*', '*']);
      await ctx.prisma.webhook.delete({ where: { id: res.body.id } });
    });

    it('refuses a malformed wildcard and one that matches nothing', async () => {
      for (const eventTypes of [['user.*.login'], ['us*'], ['usr.*']]) {
        const res = await admin(http().post(`${BASE}/webhooks`)).send({
          url: WEBHOOK_URL,
          secret: SECRET,
          eventTypes,
        });
        expect(res.status).toBe(400);
      }
    });
  });

  describe('admin changes', () => {
    it('queues user.created with the new user id, and role.assigned', async () => {
      const since = new Date();
      const created = await admin(http().post(`${BASE}/users`))
        .send({
          username: 'webhook-events-user',
          email: 'wh@example.com',
          password: 'SecurePass123!',
        })
        .expect(201);
      const userId = created.body.id as string;

      const userCreated = await queued('user.created', since);
      expect(userCreated).not.toBeNull();
      expect(userCreated!.payload).toMatchObject({
        eventType: 'user.created',
        realmId: seeded.realm.id,
        userId,
        operationType: 'CREATE',
        resourceType: 'USER',
      });

      await admin(http().post(`${BASE}/roles`))
        .send({ name: 'webhook-events-role' })
        .expect(201);
      await admin(http().post(`${BASE}/users/${userId}/role-mappings/realm`))
        .send({ roleNames: ['webhook-events-role'] })
        .expect(200);

      const roleAssigned = await queued('role.assigned', since);
      expect(roleAssigned).not.toBeNull();
      expect(roleAssigned!.payload).toMatchObject({ userId });
    });

    it('queues realm.updated for a realm settings change', async () => {
      const since = new Date();
      await admin(http().patch(BASE))
        .send({ displayName: 'Webhook events realm' })
        .expect(200);
      expect(await queued('realm.updated', since)).not.toBeNull();
    });
  });
});
