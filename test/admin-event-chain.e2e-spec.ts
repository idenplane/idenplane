import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { EventsService } from '../src/events/events.service';
import { AdminEventChainService } from '../src/events/admin-event-chain.service';
import {
  AdminEventChainStore,
  GENESIS_HASH,
} from '../src/events/admin-event-chain';
import { AdminEventPurgeService } from '../src/secrets-at-rest/admin-event-purge.service';
import { OperationType, ResourceType } from '../src/events/event-types';

/**
 * The tamper-evident admin event trail against a real database: every admin
 * event is chained to the one before it, GET .../admin-events/verify finds a
 * changed, deleted or truncated row, the backfill chains rows written before
 * the chain existed (in the positions the migration reserved), and retention
 * leaves a chain that still verifies.
 */
describe('Admin event hash chain (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let events: EventsService;
  const REALM = 'e2e-admin-event-chain';
  const LEGACY_REALM = 'e2e-admin-event-chain-legacy';
  const http = () => request(app.getHttpServer());
  const admin = (r: request.Test) =>
    r.set('x-admin-api-key', TEST_ADMIN_API_KEY);
  const verify = async (realm = REALM) =>
    (
      await admin(
        http().get(`/admin/realms/${realm}/admin-events/verify`),
      ).expect(200)
    ).body;
  const record = (realmId: string, n: number) =>
    events.recordAdminEvent({
      realmId,
      adminUserId: 'admin-e2e',
      operationType: OperationType.UPDATE,
      resourceType: ResourceType.USER,
      resourcePath: `/admin/realms/x/users/u${n}`,
      representation: { n, nested: { b: [1, 2], a: 'é' } },
      ipAddress: '203.0.113.9',
    });
  const rows = (realmId: string) =>
    ctx.prisma.adminEvent.findMany({
      where: { realmId },
      orderBy: { seq: 'asc' },
    });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    seeded = await ctx.seedTestRealm(REALM);
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { adminEventsEnabled: true },
    });
    events = app.get(EventsService);
  }, 30_000);

  afterAll(async () => {
    for (const name of [REALM, LEGACY_REALM]) {
      await ctx.prisma.realm.delete({ where: { name } }).catch(() => undefined);
    }
    await ctx.cleanup();
  });

  it('chains admin API changes and recorded events, and an intact chain verifies', async () => {
    await admin(
      http()
        .put(`/admin/realms/${REALM}`)
        .send({ displayName: 'Chained realm' }),
    ).expect(200);
    for (let n = 1; n <= 4; n++) await record(seeded.realm.id, n);

    const all = await rows(seeded.realm.id);
    expect(all.length).toBeGreaterThanOrEqual(5);
    expect(all.map((r) => Number(r.seq))).toEqual(all.map((_, i) => i + 1));
    expect(all[0]!.prevHash).toBe(GENESIS_HASH);
    for (let i = 1; i < all.length; i++) {
      expect(all[i]!.prevHash).toBe(all[i - 1]!.hash);
    }

    const v = await verify();
    expect(v).toMatchObject({
      ok: true,
      checked: all.length,
      pending: 0,
      firstBreak: null,
      head: { seq: all.length, hash: all[all.length - 1]!.hash },
    });

    // The list API carries the position as a number.
    const listed = await admin(
      http().get(`/admin/realms/${REALM}/admin-events`),
    ).expect(200);
    expect(typeof listed.body[0].seq).toBe('number');
  });

  it('reports a changed row, at that row', async () => {
    const target = (await rows(seeded.realm.id))[2]!;
    await ctx.prisma
      .$executeRaw`UPDATE "admin_events" SET "resource_path" = '/tampered' WHERE "id" = ${target.id}`;
    const v = await verify();
    expect(v.ok).toBe(false);
    expect(v.firstBreak).toMatchObject({
      seq: 3,
      id: target.id,
      reason: 'modified',
    });
    expect(v.checked).toBe(2);
    await ctx.prisma
      .$executeRaw`UPDATE "admin_events" SET "resource_path" = ${target.resourcePath} WHERE "id" = ${target.id}`;
    expect((await verify()).ok).toBe(true);
  });

  it('reports a changed representation', async () => {
    const target = (await rows(seeded.realm.id))[1]!;
    await ctx.prisma
      .$executeRaw`UPDATE "admin_events" SET "representation" = '{"n": 999}'::jsonb WHERE "id" = ${target.id}`;
    expect((await verify()).firstBreak).toMatchObject({
      seq: 2,
      reason: 'modified',
    });
    await ctx.prisma.adminEvent.update({
      where: { id: target.id },
      data: { representation: target.representation as object },
    });
    expect((await verify()).ok).toBe(true);
  });

  it('reports a deleted row at the row after it, and rows deleted at the end', async () => {
    const all = await rows(seeded.realm.id);
    const middle = all[1]!;
    await ctx.prisma.adminEvent.delete({ where: { id: middle.id } });
    expect((await verify()).firstBreak).toMatchObject({
      seq: 3,
      reason: 'linkage',
    });
    const { id: _id, ...restore } = middle;
    await ctx.prisma.adminEvent.create({
      data: {
        id: middle.id,
        ...restore,
        representation: middle.representation as object,
      },
    });
    expect((await verify()).ok).toBe(true);

    const last = all[all.length - 1]!;
    await ctx.prisma.adminEvent.delete({ where: { id: last.id } });
    expect((await verify()).firstBreak).toMatchObject({
      seq: null,
      reason: 'truncated',
    });
    await ctx.prisma.adminEvent.create({
      data: { ...last, representation: last.representation as object },
    });
    expect((await verify()).ok).toBe(true);
  });

  it('retention deletes a prefix and anchors the rest, which still verifies', async () => {
    const all = await rows(seeded.realm.id);
    // The first two events are old.
    const old = new Date(Date.now() - 400 * 86_400_000);
    const cut = all.slice(0, 2);
    for (const r of cut) {
      // Moving the timestamp changes the row: re-hashing is the backfill's
      // job, so this simulates rows that were recorded long ago instead.
      await ctx.prisma
        .$executeRaw`UPDATE "admin_events" SET "created_at" = ${old} WHERE "id" = ${r.id}`;
    }
    const store = new AdminEventChainStore(ctx.prisma);
    const deleted = await store.purgeBefore(
      seeded.realm.id,
      new Date(Date.now() - 90 * 86_400_000),
    );
    expect(deleted).toBe(2);
    const v = await verify();
    // The rows that were changed are gone; what remains verifies from the anchor.
    expect(v).toMatchObject({
      ok: true,
      checked: all.length - 2,
      anchor: { seq: 2, hash: cut[1]!.hash },
    });
    // New events keep chaining after the head.
    await record(seeded.realm.id, 99);
    expect((await verify()).ok).toBe(true);
  });

  it('chains rows written before the chain existed, in their order and reserved positions', async () => {
    const legacy = await ctx.seedTestRealm(LEGACY_REALM);
    const realmId = legacy.realm.id;
    await ctx.prisma.realm.update({
      where: { id: realmId },
      data: { adminEventsEnabled: true },
    });
    // As an older version wrote them: no position, no hash.
    const t = Date.now() - 3600_000;
    for (let n = 3; n >= 1; n--) {
      await ctx.prisma.adminEvent.create({
        data: {
          realmId,
          adminUserId: 'old-admin',
          operationType: 'CREATE',
          resourceType: 'CLIENT',
          resourcePath: `/admin/realms/legacy/clients/c${n}`,
          representation: { n },
          createdAt: new Date(t + n * 1000),
        },
      });
    }
    // What the migration does for a realm with events.
    await ctx.prisma.adminEventChain.create({
      data: { realmId, lastSeq: 3n, legacyEnd: 3n },
    });

    // A new event while the backfill has not run: numbered after the
    // reserved positions, not hashed yet.
    await record(realmId, 4);
    const before = await verify(LEGACY_REALM);
    expect(before).toMatchObject({ ok: true, checked: 0, pending: 4 });

    // The backfill waits for the start-up purge of older secrets.
    await new AdminEventPurgeService(ctx.prisma).run();
    expect(await app.get(AdminEventChainService).backfill()).toBe(true);

    const all = await rows(realmId);
    expect(all.map((r) => [Number(r.seq), r.resourcePath])).toEqual([
      [1, '/admin/realms/legacy/clients/c1'],
      [2, '/admin/realms/legacy/clients/c2'],
      [3, '/admin/realms/legacy/clients/c3'],
      [4, '/admin/realms/x/users/u4'],
    ]);
    expect(await verify(LEGACY_REALM)).toMatchObject({
      ok: true,
      checked: 4,
      pending: 0,
    });
    // Caught up: the next event is hashed as it is recorded.
    await record(realmId, 5);
    const last = (await rows(realmId)).at(-1)!;
    expect(last.hash).not.toBeNull();
    expect(await verify(LEGACY_REALM)).toMatchObject({ ok: true, checked: 5 });
  });

  it('clearing the events moves the anchor to the head; the chain goes on', async () => {
    await admin(
      http().get(`/admin/realms/${REALM}/admin-events/verify`),
    ).expect(200);
    await events.clearAdminEvents(seeded.realm.id);
    const cleared = await verify();
    expect(cleared).toMatchObject({ ok: true, checked: 0 });
    expect(cleared.anchor.hash).toBe(cleared.head.hash);
    await record(seeded.realm.id, 100);
    expect(await verify()).toMatchObject({ ok: true, checked: 1 });
  });

  it('needs an admin', async () => {
    const res = await http().get(`/admin/realms/${REALM}/admin-events/verify`);
    expect([401, 403]).toContain(res.status);
  });
});
