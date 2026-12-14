import request from 'supertest';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';

/**
 * Scoped admin API keys: created through the admin API, enforced by
 * permission and by realm on every admin route, never more powerful than
 * the key that creates them, revocable at once, and audited.
 */
describe('Scoped admin API keys (e2e)', () => {
  let ctx: TestContext;

  const PREFIX = 'sk-e2e-';
  const REALM_A = `${PREFIX}a`;
  const REALM_B = `${PREFIX}b`;

  const http = () => request(ctx.app.getHttpServer());
  const as = (key: string) => ({
    get: (path: string) => http().get(path).set('x-admin-api-key', key),
    post: (path: string, body?: object) =>
      http()
        .post(path)
        .set('x-admin-api-key', key)
        .send(body ?? {}),
    patch: (path: string, body?: object) =>
      http()
        .patch(path)
        .set('x-admin-api-key', key)
        .send(body ?? {}),
    del: (path: string) => http().delete(path).set('x-admin-api-key', key),
  });
  const root = () => as(TEST_ADMIN_API_KEY);

  /** Creates a key with the static key; returns its id and value. */
  const createKey = async (body: object) => {
    const res = await root().post('/admin/api-keys', body).expect(201);
    return { id: res.body.id as string, key: res.body.key as string };
  };

  const cleanup = async () => {
    await ctx.prisma.realm.deleteMany({
      where: { name: { startsWith: PREFIX } },
    });
    await ctx.prisma.adminApiKey.deleteMany({
      where: { name: { startsWith: PREFIX } },
    });
  };

  let readerA: { id: string; key: string };
  let writerA: { id: string; key: string };
  let everywhere: { id: string; key: string };
  let keyMaker: { id: string; key: string };

  it('reports that a realm-scoped writer cannot create realms', async () => {
    const realmWriter = await createKey({
      name: `${PREFIX}realm-writer`, permissions: ['realms:write'], realms: [REALM_A],
    });
    const response = await as(realmWriter.key).get('/admin/auth/permissions').expect(200);
    expect(response.body).toMatchObject({ allRealms: false, realms: [REALM_A] });
    await as(realmWriter.key).post('/admin/realms', { name: `${PREFIX}unavailable` }).expect(403);
  });

  beforeAll(async () => {
    ctx = await createTestApp();
    await cleanup();
    await ctx.seedTestRealm(REALM_A);
    await ctx.seedTestRealm(REALM_B);

    readerA = await createKey({
      name: `${PREFIX}reader-a`,
      permissions: ['users:read'],
      realms: [REALM_A],
    });
    writerA = await createKey({
      name: `${PREFIX}writer-a`,
      permissions: ['users:write', 'groups:read'],
      realms: [REALM_A],
    });
    everywhere = await createKey({
      name: `${PREFIX}everywhere`,
      permissions: ['users:write', 'system:read'],
      allRealms: true,
    });
    keyMaker = await createKey({
      name: `${PREFIX}key-maker`,
      permissions: ['api-keys:write', 'users:write'],
      realms: [REALM_A],
    });
  }, 120_000);

  afterAll(async () => {
    await cleanup();
    await ctx.cleanup();
  });

  describe('creation', () => {
    it('returns the key once and stores only a hash', async () => {
      expect(readerA.key).toMatch(/^iak_[0-9a-f]{12}_[0-9a-f]{64}$/);
      const row = await ctx.prisma.adminApiKey.findUniqueOrThrow({
        where: { id: readerA.id },
      });
      const secret = readerA.key.split('_')[2];
      expect(row.keyHash).not.toContain(secret);
      expect(row.keyHash.startsWith('sha256$')).toBe(true);

      const list = await root().get('/admin/api-keys').expect(200);
      const listed = (list.body as { id: string }[]).find(
        (k) => k.id === readerA.id,
      );
      expect(listed).toMatchObject({
        name: `${PREFIX}reader-a`,
        permissions: ['users:read'],
        realms: [REALM_A],
        status: 'active',
      });
      expect(JSON.stringify(list.body)).not.toContain(secret);
      expect(listed).not.toHaveProperty('key');
      expect(listed).not.toHaveProperty('keyHash');
    });

    it('refuses an unknown permission, no realm and the master realm', async () => {
      await root()
        .post('/admin/api-keys', {
          name: `${PREFIX}bad`,
          permissions: ['users:delete'],
          realms: [REALM_A],
        })
        .expect(400);
      await root()
        .post('/admin/api-keys', {
          name: `${PREFIX}bad`,
          permissions: ['users:read'],
        })
        .expect(400);
      await root()
        .post('/admin/api-keys', {
          name: `${PREFIX}bad`,
          permissions: ['users:read'],
          realms: ['master'],
        })
        .expect(400);
    });

    it('is audited in the master realm, without the key', async () => {
      const master = await ctx.prisma.realm.findUniqueOrThrow({
        where: { name: 'master' },
      });
      const events = await ctx.prisma.adminEvent.findMany({
        where: {
          realmId: master.id,
          resourceType: 'ADMIN_API_KEY',
          resourcePath: `api-keys/${readerA.id}`,
          operationType: 'CREATE',
        },
      });
      expect(events).toHaveLength(1);
      expect(events[0].adminUserId).toBe('api-key:admin');
      expect(JSON.stringify(events[0].representation)).not.toContain(
        readerA.key,
      );
    });
  });

  it('resolves actor names on admin event reads for scoped and server keys', async () => {
    const realm = await ctx.prisma.realm.update({
      where: { name: REALM_A },
      data: { adminEventsEnabled: true },
    });
    try {
      const key = await createKey({
        name: `${PREFIX}event-actor`,
        permissions: ['users:write'],
        realms: [REALM_A],
      });
      const base = `/admin/realms/${REALM_A}`;
      const ids = [`api-key:${key.id}`, 'api-key:admin'];
      const usernames = [`${PREFIX}actor-scoped`, `${PREFIX}actor-root`];
      await as(key.key)
        .post(`${base}/users`, { username: usernames[0] })
        .expect(201);
      await root()
        .post(`${base}/users`, { username: usernames[1] })
        .expect(201);

      const read = async (path: string) => {
        const res = await root().get(path).expect(200);
        return (
          res.body as Array<{ representation?: { username?: string } }>
        ).filter((e) => usernames.includes(e.representation?.username ?? ''));
      };
      const list = `${base}/admin-events?operationType=CREATE&resourceType=USER`;
      const deadline = Date.now() + 3000;
      let events = await read(list);
      while (events.length < 2 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        events = await read(list);
      }
      const expected = [
        expect.objectContaining({
          adminUserId: ids[0],
          actorName: `${PREFIX}event-actor`,
        }),
        expect.objectContaining({
          adminUserId: ids[1],
          actorName: 'ADMIN_API_KEY',
        }),
      ];
      expect(events).toEqual(expect.arrayContaining(expected));
      expect(await read(`${base}/events/admin/export?format=json`)).toEqual(
        expect.arrayContaining(expected),
      );

      await ctx.prisma.adminApiKey.delete({ where: { id: key.id } });
      expect(await read(list)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ adminUserId: ids[0], actorName: null }),
        ]),
      );
    } finally {
      await ctx.prisma.realm.update({
        where: { id: realm.id },
        data: { adminEventsEnabled: false },
      });
    }
  });

  describe('enforcement by permission and realm', () => {
    it('reads its realm with a read permission, nothing else', async () => {
      const k = as(readerA.key);
      await k.get(`/admin/realms/${REALM_A}/users`).expect(200);
      await k.get(`/admin/realms/${REALM_B}/users`).expect(403);
      await k.get('/admin/realms/master/users').expect(403);
      await k.get(`/admin/realms/${REALM_A}/clients`).expect(403);
      await k.get(`/admin/realms/${REALM_A}/groups`).expect(403);
      await k
        .post(`/admin/realms/${REALM_A}/users`, {
          username: `${PREFIX}nope`,
          email: 'nope@example.com',
        })
        .expect(403);
      // Server-wide routes need a key for all realms.
      await k.get('/admin/system/version').expect(403);
      await k.get('/admin/admin-accounts').expect(403);
      // Admin user only: console MFA.
      await k.get('/admin/auth/mfa').expect(403);
    });

    it('lists only the realms of the key', async () => {
      const res = await as(readerA.key).get('/admin/realms').expect(200);
      const names = (res.body as { name: string }[]).map((r) => r.name);
      expect(names).toEqual([REALM_A]);
    });

    it('tells the key its own permissions (who am I)', async () => {
      const res = await as(writerA.key)
        .get('/admin/auth/permissions')
        .expect(200);
      expect(res.body).toMatchObject({
        kind: 'api-key',
        scoped: true,
        apiKey: { id: writerA.id, name: `${PREFIX}writer-a` },
        permissions: ['users:read', 'users:write', 'groups:read'],
        allRealms: false,
        realms: [REALM_A],
      });
      const full = await root().get('/admin/auth/permissions').expect(200);
      expect(full.body).toMatchObject({ scoped: false, allRealms: true });
      expect(full.body.permissions).toContain('api-keys:write');
    });

    it('changes its realm with a write permission, which includes the read', async () => {
      const k = as(writerA.key);
      const created = await k
        .post(`/admin/realms/${REALM_A}/users`, {
          username: `${PREFIX}made-by-key`,
          email: 'made-by-key@example.com',
        })
        .expect(201);
      await k
        .get(`/admin/realms/${REALM_A}/users/${created.body.id}`)
        .expect(200);
      await k.get(`/admin/realms/${REALM_A}/groups`).expect(200);
      await k
        .post(`/admin/realms/${REALM_A}/groups`, { name: 'x' })
        .expect(403);
      await k
        .post(`/admin/realms/${REALM_B}/users`, {
          username: `${PREFIX}other`,
          email: 'other@example.com',
        })
        .expect(403);
      await k
        .del(`/admin/realms/${REALM_A}/users/${created.body.id}`)
        .expect((res) => expect([200, 204]).toContain(res.status));
    });

    it('a key for all realms reaches every realm, but changes master only with admin-accounts:write', async () => {
      const k = as(everywhere.key);
      await k.get(`/admin/realms/${REALM_A}/users`).expect(200);
      await k.get(`/admin/realms/${REALM_B}/users`).expect(200);
      await k.get('/admin/realms/master/users').expect(200);
      await k.get('/admin/system/version').expect(200);
      await k.post('/admin/realms', { name: `${PREFIX}new` }).expect(403);
      await k
        .post(`/admin/realms/${REALM_B}/users`, {
          username: `${PREFIX}in-b`,
          email: 'in-b@example.com',
        })
        .expect(201);
      await k
        .post('/admin/realms/master/users', {
          username: `${PREFIX}sneaky-admin`,
          email: 'sneaky@example.com',
        })
        .expect(403);
    });

    it('records refused uses as audit events', async () => {
      const master = await ctx.prisma.realm.findUniqueOrThrow({
        where: { name: 'master' },
      });
      const denied = await ctx.prisma.adminEvent.findMany({
        where: {
          realmId: master.id,
          resourceType: 'ADMIN_API_KEY',
          resourcePath: `api-keys/${readerA.id}`,
          operationType: 'UPDATE',
        },
      });
      expect(denied.length).toBeGreaterThan(0);
      expect(denied[0].adminUserId).toBe(`api-key:${readerA.id}`);
      expect(denied.map((e) => e.representation)).toContainEqual(
        expect.objectContaining({
          action: 'use-denied',
          reason: 'requires users:write',
          permission: 'users:write',
        }),
      );
    });
  });

  describe('routes of the other 0.24.0 features', () => {
    it('reaches the secrets encryption keys only for all realms with admin-accounts', async () => {
      const adminsRead = await createKey({
        name: `${PREFIX}secrets-read`,
        permissions: ['admin-accounts:read'],
        allRealms: true,
      });
      const adminsWrite = await createKey({
        name: `${PREFIX}secrets-write`,
        permissions: ['admin-accounts:write'],
        allRealms: true,
      });
      // A key limited to realms, or without admin-accounts, never.
      const limited = await as(readerA.key).get('/admin/secrets/keys');
      expect([limited.status, limited.body.code]).toEqual([
        403,
        'admin_api_key_scope',
      ]);
      const other = await as(everywhere.key).get('/admin/secrets/keys');
      expect([other.status, other.body.message]).toEqual([
        403,
        'This API key does not allow this action: requires admin-accounts:read',
      ]);
      await as(everywhere.key)
        .post('/admin/secrets/reencrypt', { dryRun: true })
        .expect(403);

      const listed = await as(adminsRead.key)
        .get('/admin/secrets/keys')
        .expect(200);
      expect(listed.body.activeKeyId).toEqual(expect.any(String));
      await as(adminsRead.key).get('/admin/secrets/reencrypt').expect(200);
      const readOnly = await as(adminsRead.key).post(
        '/admin/secrets/reencrypt',
        { dryRun: true },
      );
      expect([readOnly.status, readOnly.body.message]).toEqual([
        403,
        'This API key does not allow this action: requires admin-accounts:write',
      ]);
      // Past authorization, the job refuses a batch size out of bounds: no
      // job starts here.
      await as(adminsWrite.key)
        .post('/admin/secrets/reencrypt', { dryRun: true, batchSize: 1 })
        .expect(400);
    });

    it('manages initial access tokens for dynamic client registration with clients:write', async () => {
      const reader = await createKey({
        name: `${PREFIX}iat-read`,
        permissions: ['clients:read'],
        realms: [REALM_A],
      });
      const writer = await createKey({
        name: `${PREFIX}iat-write`,
        permissions: ['clients:write'],
        realms: [REALM_A],
      });
      const path = `/admin/realms/${REALM_A}/clients-initial-access`;
      await as(reader.key).get(path).expect(200);
      const refused = await as(reader.key).post(path, { count: 1 });
      expect([refused.status, refused.body.message]).toEqual([
        403,
        'This API key does not allow this action: requires clients:write',
      ]);
      const created = await as(writer.key).post(path, { count: 1 }).expect(201);
      expect(created.body.token).toEqual(expect.any(String));
      // Another realm stays out of reach.
      await as(writer.key)
        .post(`/admin/realms/${REALM_B}/clients-initial-access`, { count: 1 })
        .expect(403);
      await as(reader.key).del(`${path}/${created.body.id}`).expect(403);
      await as(writer.key).del(`${path}/${created.body.id}`).expect(204);
    });
  });

  describe('keys made by a key', () => {
    it('creates a key with less power, never more', async () => {
      const k = as(keyMaker.key);
      const child = await k
        .post('/admin/api-keys', {
          name: `${PREFIX}child`,
          permissions: ['users:read'],
          realms: [REALM_A],
        })
        .expect(201);
      await as(child.body.key as string)
        .get(`/admin/realms/${REALM_A}/users`)
        .expect(200);

      await k
        .post('/admin/api-keys', {
          name: `${PREFIX}greedy`,
          permissions: ['clients:read'],
          realms: [REALM_A],
        })
        .expect(403);
      await k
        .post('/admin/api-keys', {
          name: `${PREFIX}greedy`,
          permissions: ['users:read'],
          realms: [REALM_B],
        })
        .expect(403);
      await k
        .post('/admin/api-keys', {
          name: `${PREFIX}greedy`,
          permissions: ['users:read'],
          allRealms: true,
        })
        .expect(403);
    });

    it('sees and revokes only keys within its power', async () => {
      const k = as(keyMaker.key);
      const list = await k.get('/admin/api-keys').expect(200);
      const ids = (list.body as { id: string }[]).map((key) => key.id);
      expect(ids).toContain(readerA.id);
      expect(ids).not.toContain(everywhere.id);
      await k.post(`/admin/api-keys/${everywhere.id}/revoke`).expect(404);
    });

    it('cannot manage keys without the api-keys permission', async () => {
      await as(writerA.key).get('/admin/api-keys').expect(403);
      await as(writerA.key)
        .post('/admin/api-keys', {
          name: `${PREFIX}nope`,
          permissions: ['users:read'],
          realms: [REALM_A],
        })
        .expect(403);
    });
  });

  describe('edit and rotation', () => {
    it('edits the name, description, addresses and an earlier expiry, never more', async () => {
      const k = await createKey({
        name: `${PREFIX}editable`,
        permissions: ['users:read'],
        realms: [REALM_A],
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      });
      const sooner = new Date(Date.now() + 86_400_000).toISOString();
      const edited = await root()
        .patch(`/admin/api-keys/${k.id}`, {
          name: `${PREFIX}edited`,
          description: 'For the e2e suite',
          allowedIps: ['127.0.0.1', '::1'],
          expiresAt: sooner,
        })
        .expect(200);
      expect(edited.body).toMatchObject({
        name: `${PREFIX}edited`,
        description: 'For the e2e suite',
        allowedIps: ['127.0.0.1', '::1'],
        expiresAt: sooner,
        permissions: ['users:read'],
        realms: [REALM_A],
      });
      await as(k.key).get(`/admin/realms/${REALM_A}/users`).expect(200);

      // Later expiry: refused. Permissions: not editable.
      await root()
        .patch(`/admin/api-keys/${k.id}`, {
          expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        })
        .expect(403);
      await root()
        .patch(`/admin/api-keys/${k.id}`, { permissions: ['users:write'] })
        .expect(400);

      // A key limited to other addresses stops working.
      await root()
        .patch(`/admin/api-keys/${k.id}`, { allowedIps: ['203.0.113.0/24'] })
        .expect(200);
      await as(k.key).get(`/admin/realms/${REALM_A}/users`).expect(401);

      const events = await ctx.prisma.adminEvent.findMany({
        where: { resourcePath: `api-keys/${k.id}` },
      });
      expect(
        events.map((e) => (e.representation as { action?: string }).action),
      ).toEqual(expect.arrayContaining(['update']));
    });

    it('rotates the secret, the old one working only for the grace period', async () => {
      const k = await createKey({
        name: `${PREFIX}rotating`,
        permissions: ['users:read'],
        realms: [REALM_A],
      });
      const rotated = await root()
        .post(`/admin/api-keys/${k.id}/rotate`, { gracePeriodSeconds: 600 })
        .expect(200);
      const next = rotated.body.key as string;
      expect(next).not.toBe(k.key);
      expect(next.split('_')[1]).toBe(k.key.split('_')[1]);
      expect(rotated.body.previousKeyValidUntil).toBeTruthy();
      await as(next).get(`/admin/realms/${REALM_A}/users`).expect(200);
      await as(k.key).get(`/admin/realms/${REALM_A}/users`).expect(200);

      // The grace period ends.
      await ctx.prisma.adminApiKey.update({
        where: { id: k.id },
        data: { previousKeyExpiresAt: new Date(Date.now() - 1000) },
      });
      await as(k.key).get(`/admin/realms/${REALM_A}/users`).expect(401);
      await as(next).get(`/admin/realms/${REALM_A}/users`).expect(200);

      // Without a grace period, the old secret stops at once.
      const again = await root()
        .post(`/admin/api-keys/${k.id}/rotate`)
        .expect(200);
      await as(next).get(`/admin/realms/${REALM_A}/users`).expect(401);
      await as(again.body.key as string)
        .get(`/admin/realms/${REALM_A}/users`)
        .expect(200);
      await root()
        .post(`/admin/api-keys/${k.id}/rotate`, { gracePeriodSeconds: 90_000 })
        .expect(400);
    });

    it('lets a key edit and rotate only keys within its power', async () => {
      const k = as(keyMaker.key);
      await k
        .patch(`/admin/api-keys/${everywhere.id}`, { name: `${PREFIX}x` })
        .expect(404);
      await k.post(`/admin/api-keys/${everywhere.id}/rotate`).expect(404);
      const child = await k
        .post('/admin/api-keys', {
          name: `${PREFIX}child`,
          permissions: ['users:read'],
          realms: [REALM_A],
        })
        .expect(201);
      await k
        .patch(`/admin/api-keys/${child.body.id}`, {
          description: 'made by a key',
        })
        .expect(200);
      await k.post(`/admin/api-keys/${child.body.id}/rotate`).expect(200);
    });
  });

  describe('state of the key', () => {
    it('stops working at once when revoked, and the revocation is audited', async () => {
      const victim = await createKey({
        name: `${PREFIX}victim`,
        permissions: ['users:read'],
        realms: [REALM_A],
      });
      await as(victim.key).get(`/admin/realms/${REALM_A}/users`).expect(200);
      const revoked = await root()
        .post(`/admin/api-keys/${victim.id}/revoke`)
        .expect(200);
      expect(revoked.body.status).toBe('revoked');
      await as(victim.key).get(`/admin/realms/${REALM_A}/users`).expect(401);
      const events = await ctx.prisma.adminEvent.findMany({
        where: {
          resourceType: 'ADMIN_API_KEY',
          resourcePath: `api-keys/${victim.id}`,
        },
      });
      const actions = events.map(
        (e) => (e.representation as { action?: string }).action,
      );
      expect(actions).toEqual(
        expect.arrayContaining(['create', 'revoke', 'use-denied']),
      );
    });

    it('refuses an expired key', async () => {
      const k = await createKey({
        name: `${PREFIX}short-lived`,
        permissions: ['users:read'],
        realms: [REALM_A],
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      await as(k.key).get(`/admin/realms/${REALM_A}/users`).expect(200);
      await ctx.prisma.adminApiKey.update({
        where: { id: k.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await as(k.key).get(`/admin/realms/${REALM_A}/users`).expect(401);
    });

    it('is only usable from its allowed addresses', async () => {
      const elsewhere = await createKey({
        name: `${PREFIX}elsewhere`,
        permissions: ['users:read'],
        realms: [REALM_A],
        allowedIps: ['203.0.113.0/24'],
      });
      await as(elsewhere.key).get(`/admin/realms/${REALM_A}/users`).expect(401);
      const local = await createKey({
        name: `${PREFIX}local`,
        permissions: ['users:read'],
        realms: [REALM_A],
        allowedIps: ['127.0.0.1', '::1'],
      });
      await as(local.key).get(`/admin/realms/${REALM_A}/users`).expect(200);
    });

    it('records when it was last used', async () => {
      const row = await ctx.prisma.adminApiKey.findUniqueOrThrow({
        where: { id: readerA.id },
      });
      expect(row.lastUsedAt).toBeInstanceOf(Date);
    });

    it('refuses an unknown key of the right shape', async () => {
      const forged = `iak_${'0'.repeat(12)}_${'0'.repeat(64)}`;
      await as(forged).get(`/admin/realms/${REALM_A}/users`).expect(401);
    });
  });

  it('leaves the static ADMIN_API_KEY its full access', async () => {
    await root().get(`/admin/realms/${REALM_B}/users`).expect(200);
    await root().get('/admin/admin-accounts').expect(200);
    await root().get('/admin/api-keys').expect(200);
  });
});
