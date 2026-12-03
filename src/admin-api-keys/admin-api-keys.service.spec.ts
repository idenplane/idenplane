import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  AdminApiKeysService,
  SCOPED_KEY_PREFIX,
  parseScopedKey,
  withinPower,
} from './admin-api-keys.service.js';
import type { ApiKeyScope } from '../admin-rbac/admin-permissions.js';

const REALMS = [
  { id: 'id-a', name: 'realm-a' },
  { id: 'id-b', name: 'realm-b' },
  { id: 'id-master', name: 'master' },
];

/** A fake key of the right shape, built at run time. */
function fakeKey(prefixChar = 'a', secretChar = 'b') {
  return `${SCOPED_KEY_PREFIX}${prefixChar.repeat(12)}_${secretChar.repeat(64)}`;
}

const sha = (s: string) =>
  `sha256$${createHash('sha256').update(s).digest('hex')}`;

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'key-1',
    name: 'sample',
    keyPrefix: 'a'.repeat(12),
    keyHash: sha('b'.repeat(64)),
    permissions: ['users:read'],
    allRealms: false,
    realmIds: ['id-a'],
    allowedIps: [] as string[],
    expiresAt: null as Date | null,
    lastUsedAt: null as Date | null,
    createdBy: 'admin-1',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    revokedAt: null as Date | null,
    revokedBy: null,
    ...overrides,
  };
}

function scope(overrides: Partial<ApiKeyScope> = {}): ApiKeyScope {
  return {
    id: 'parent',
    name: 'parent',
    permissions: new Set(['users:write', 'api-keys:write']),
    allRealms: false,
    realmIds: new Set(['id-a']),
    allowedIps: [],
    expiresAt: null,
    ...overrides,
  };
}

describe('AdminApiKeysService', () => {
  let prisma: {
    adminApiKey: {
      findUnique: jest.Mock;
      findMany: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
    realm: { findMany: jest.Mock; findUnique: jest.Mock };
  };
  let crypto: { verifySecret: jest.Mock; hashSecret: jest.Mock };
  let events: { recordAdminEvent: jest.Mock };
  let service: AdminApiKeysService;

  beforeEach(() => {
    prisma = {
      adminApiKey: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn((args: { data: Record<string, unknown> }) =>
          Promise.resolve(row({ ...args.data, id: 'new-key' })),
        ),
        update: jest.fn((args: { data: Record<string, unknown> }) =>
          Promise.resolve(row(args.data)),
        ),
      },
      realm: {
        findMany: jest.fn(
          (args: {
            where: { name?: { in: string[] }; id?: { in: string[] } };
          }) =>
            Promise.resolve(
              REALMS.filter(
                (r) =>
                  args.where.name?.in.includes(r.name) ||
                  args.where.id?.in.includes(r.id),
              ),
            ),
        ),
        findUnique: jest.fn().mockResolvedValue({ id: 'id-master' }),
      },
    };
    crypto = {
      verifySecret: jest.fn((stored: string, presented: string) =>
        Promise.resolve({ valid: stored === sha(presented) }),
      ),
      hashSecret: jest.fn((s: string) => Promise.resolve(sha(s))),
    };
    events = { recordAdminEvent: jest.fn().mockResolvedValue(undefined) };
    service = new AdminApiKeysService(
      prisma as never,
      crypto as never,
      events as never,
    );
  });

  describe('parseScopedKey', () => {
    it('reads a well-formed key', () => {
      expect(parseScopedKey(fakeKey())).toEqual({
        prefix: 'a'.repeat(12),
        secret: 'b'.repeat(64),
      });
    });

    it.each([
      ['the static key', 'not-a-scoped-key'],
      [
        'a short secret',
        `${SCOPED_KEY_PREFIX}${'a'.repeat(12)}_${'b'.repeat(10)}`,
      ],
      ['upper case', fakeKey('A')],
      ['no separator', `${SCOPED_KEY_PREFIX}${'a'.repeat(77)}`],
    ])('refuses %s', (_label, value) => {
      expect(parseScopedKey(value)).toBeNull();
    });
  });

  describe('authenticate', () => {
    it('accepts a live key and records its last use', async () => {
      prisma.adminApiKey.findUnique.mockResolvedValue(row());
      const result = await service.authenticate(fakeKey(), '203.0.113.5');
      expect(result.ok).toBe(true);
      expect(result.ok && [...result.scope.permissions]).toEqual([
        'users:read',
      ]);
      expect(prisma.adminApiKey.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'key-1' } }),
      );
    });

    it('does not write the last use again within a minute', async () => {
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ lastUsedAt: new Date(Date.now() - 5_000) }),
      );
      await service.authenticate(fakeKey(), undefined);
      expect(prisma.adminApiKey.update).not.toHaveBeenCalled();
    });

    it('refuses an unknown key and a wrong secret, without a scope', async () => {
      prisma.adminApiKey.findUnique.mockResolvedValue(null);
      expect(await service.authenticate(fakeKey(), undefined)).toEqual({
        ok: false,
        reason: 'invalid',
      });
      prisma.adminApiKey.findUnique.mockResolvedValue(row());
      expect(await service.authenticate(fakeKey('a', 'c'), undefined)).toEqual({
        ok: false,
        reason: 'invalid',
      });
      expect(await service.authenticate('garbage', undefined)).toEqual({
        ok: false,
        reason: 'invalid',
      });
    });

    it('refuses a revoked, an expired, and an out-of-range use', async () => {
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ revokedAt: new Date() }),
      );
      expect(await service.authenticate(fakeKey(), undefined)).toMatchObject({
        ok: false,
        reason: 'revoked',
      });
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ expiresAt: new Date(Date.now() - 1000) }),
      );
      expect(await service.authenticate(fakeKey(), undefined)).toMatchObject({
        ok: false,
        reason: 'expired',
      });
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ allowedIps: ['203.0.113.0/24'] }),
      );
      expect(
        await service.authenticate(fakeKey(), '198.51.100.9'),
      ).toMatchObject({ ok: false, reason: 'ip_not_allowed' });
      expect((await service.authenticate(fakeKey(), '203.0.113.9')).ok).toBe(
        true,
      );
    });
  });

  describe('create', () => {
    const admin = { userId: 'admin-1', ipAddress: '203.0.113.1' };

    it('returns the key once, stores only its hash, and audits', async () => {
      const created = await service.create(
        { name: ' mcp ', permissions: ['users:read'], realms: ['realm-a'] },
        admin,
      );
      expect(created.key).toMatch(/^iak_[0-9a-f]{12}_[0-9a-f]{64}$/);
      const data = prisma.adminApiKey.create.mock.calls[0][0].data;
      expect(data.name).toBe('mcp');
      expect(data.realmIds).toEqual(['id-a']);
      expect(data.keyHash).toBe(sha(parseScopedKey(created.key)!.secret));
      expect(JSON.stringify(data)).not.toContain(
        parseScopedKey(created.key)!.secret,
      );
      expect(created.realms).toEqual(['realm-a']);
      expect(created.status).toBe('active');
      const event = events.recordAdminEvent.mock.calls[0][0];
      expect(event).toMatchObject({
        realmId: 'id-master',
        adminUserId: 'admin-1',
        operationType: 'CREATE',
        resourceType: 'ADMIN_API_KEY',
        always: true,
      });
      expect(JSON.stringify(event)).not.toContain(created.key);
    });

    it.each([
      [
        'an unknown permission',
        { permissions: ['users:delete'], realms: ['realm-a'] },
      ],
      ['no permission', { permissions: [], realms: ['realm-a'] }],
      ['no realm', { permissions: ['users:read'] }],
      [
        'both all realms and a list',
        { permissions: ['users:read'], allRealms: true, realms: ['realm-a'] },
      ],
      ['the master realm', { permissions: ['users:read'], realms: ['master'] }],
      ['an unknown realm', { permissions: ['users:read'], realms: ['nope'] }],
      [
        'a past expiry',
        {
          permissions: ['users:read'],
          realms: ['realm-a'],
          expiresAt: '2001-01-01T00:00:00Z',
        },
      ],
      [
        'a bad address',
        {
          permissions: ['users:read'],
          realms: ['realm-a'],
          allowedIps: ['office'],
        },
      ],
    ])('refuses %s', async (_label, input) => {
      await expect(
        service.create({ name: 'k', ...input }, admin),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.adminApiKey.create).not.toHaveBeenCalled();
    });

    describe('by a scoped key', () => {
      it('creates a key with less power', async () => {
        const created = await service.create(
          { name: 'child', permissions: ['users:read'], realms: ['realm-a'] },
          { userId: 'api-key:parent', apiKey: scope() },
        );
        expect(created.permissions).toEqual(['users:read']);
      });

      it.each([
        [
          'a permission it lacks',
          { permissions: ['clients:read'], realms: ['realm-a'] },
        ],
        [
          'a realm it lacks',
          { permissions: ['users:read'], realms: ['realm-b'] },
        ],
        ['all realms', { permissions: ['users:read'], allRealms: true }],
      ])('refuses %s', async (_label, input) => {
        await expect(
          service.create(
            { name: 'child', ...input },
            { userId: 'api-key:parent', apiKey: scope() },
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.adminApiKey.create).not.toHaveBeenCalled();
      });

      it('never outlives it, and inherits its expiry by default', async () => {
        const expiresAt = new Date(Date.now() + 3_600_000);
        const parent = scope({ expiresAt });
        await expect(
          service.create(
            {
              name: 'child',
              permissions: ['users:read'],
              realms: ['realm-a'],
              expiresAt: new Date(Date.now() + 7_200_000).toISOString(),
            },
            { userId: 'api-key:parent', apiKey: parent },
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        await service.create(
          { name: 'child', permissions: ['users:read'], realms: ['realm-a'] },
          { userId: 'api-key:parent', apiKey: parent },
        );
        expect(
          prisma.adminApiKey.create.mock.calls[0][0].data.expiresAt,
        ).toEqual(expiresAt);
      });

      it('stays within its addresses, and inherits them by default', async () => {
        const parent = scope({ allowedIps: ['203.0.113.0/24'] });
        await expect(
          service.create(
            {
              name: 'child',
              permissions: ['users:read'],
              realms: ['realm-a'],
              allowedIps: ['198.51.100.0/24'],
            },
            { userId: 'api-key:parent', apiKey: parent },
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        await service.create(
          { name: 'child', permissions: ['users:read'], realms: ['realm-a'] },
          { userId: 'api-key:parent', apiKey: parent },
        );
        expect(
          prisma.adminApiKey.create.mock.calls[0][0].data.allowedIps,
        ).toEqual(['203.0.113.0/24']);
      });
    });
  });

  describe('update', () => {
    it('changes the name, description, addresses and an earlier expiry, and audits', async () => {
      const expiry = new Date(Date.now() + 30 * 86_400_000);
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ expiresAt: expiry }),
      );
      const sooner = new Date(Date.now() + 86_400_000).toISOString();
      await service.update(
        'key-1',
        {
          name: ' renamed ',
          description: 'For the support assistant',
          allowedIps: ['203.0.113.0/24'],
          expiresAt: sooner,
        },
        { userId: 'admin-1' },
      );
      const data = prisma.adminApiKey.update.mock.calls[0][0].data;
      expect(data).toMatchObject({
        name: 'renamed',
        description: 'For the support assistant',
        allowedIps: ['203.0.113.0/24'],
        expiresAt: new Date(sooner),
      });
      expect(data.updatedAt).toBeInstanceOf(Date);
      // Never the permissions or realms.
      expect(data).not.toHaveProperty('permissions');
      expect(data).not.toHaveProperty('realmIds');
      expect(events.recordAdminEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          operationType: 'UPDATE',
          representation: expect.objectContaining({
            action: 'update',
            changes: expect.objectContaining({ name: 'renamed' }),
          }),
        }),
      );
    });

    it('never moves an expiry later, removes it, or sets one in the past', async () => {
      const expiry = new Date(Date.now() + 86_400_000);
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ expiresAt: expiry }),
      );
      await expect(
        service.update(
          'key-1',
          { expiresAt: new Date(expiry.getTime() + 1000).toISOString() },
          { userId: 'admin-1' },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.update(
          'key-1',
          { expiresAt: new Date(Date.now() - 1000).toISOString() },
          { userId: 'admin-1' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.adminApiKey.update).not.toHaveBeenCalled();
    });

    it('gives a key without expiry a first one', async () => {
      prisma.adminApiKey.findUnique.mockResolvedValue(row());
      const at = new Date(Date.now() + 86_400_000).toISOString();
      await service.update('key-1', { expiresAt: at }, { userId: 'admin-1' });
      expect(prisma.adminApiKey.update.mock.calls[0][0].data.expiresAt).toEqual(
        new Date(at),
      );
    });

    it('lets a scoped key set only addresses it is limited to', async () => {
      prisma.adminApiKey.findUnique.mockResolvedValue(row());
      const parent = scope({ allowedIps: ['203.0.113.0/24'] });
      const actor = { userId: 'api-key:parent', apiKey: parent };
      await expect(
        service.update('key-1', { allowedIps: ['198.51.100.0/24'] }, actor),
      ).rejects.toBeInstanceOf(ForbiddenException);
      // Empty means anywhere: more than the editor has.
      await expect(
        service.update('key-1', { allowedIps: [] }, actor),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await service.update('key-1', { allowedIps: ['203.0.113.0/24'] }, actor);
      expect(prisma.adminApiKey.update).toHaveBeenCalledTimes(1);
    });

    it('is not found beyond a scoped key, and refused on a revoked key', async () => {
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ permissions: ['clients:write'] }),
      );
      await expect(
        service.update(
          'key-1',
          { name: 'x' },
          { userId: 'api-key:parent', apiKey: scope() },
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ revokedAt: new Date() }),
      );
      await expect(
        service.update('key-1', { name: 'x' }, { userId: 'admin-1' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('writes nothing when nothing changes', async () => {
      prisma.adminApiKey.findUnique.mockResolvedValue(row());
      const view = await service.update(
        'key-1',
        { name: 'sample', allowedIps: [] },
        { userId: 'admin-1' },
      );
      expect(view.name).toBe('sample');
      expect(prisma.adminApiKey.update).not.toHaveBeenCalled();
      expect(events.recordAdminEvent).not.toHaveBeenCalled();
    });
  });

  describe('rotate', () => {
    it('returns a new secret once, keeps the prefix, and drops the old one at once by default', async () => {
      const old = row();
      prisma.adminApiKey.findUnique.mockResolvedValue(old);
      const rotated = await service.rotate('key-1', {}, { userId: 'admin-1' });
      const parts = parseScopedKey(rotated.key)!;
      expect(parts.prefix).toBe(old.keyPrefix);
      expect(parts.secret).not.toBe('b'.repeat(64));
      const data = prisma.adminApiKey.update.mock.calls[0][0].data;
      expect(data).toMatchObject({
        keyHash: sha(parts.secret),
        previousKeyHash: null,
        previousKeyExpiresAt: null,
      });
      expect(data.rotatedAt).toBeInstanceOf(Date);
      expect(JSON.stringify(events.recordAdminEvent.mock.calls)).not.toContain(
        parts.secret,
      );
      expect(events.recordAdminEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          representation: expect.objectContaining({
            action: 'rotate',
            gracePeriodSeconds: 0,
          }),
        }),
      );
    });

    it('keeps the old secret working for the grace period, and no longer', async () => {
      const old = row();
      prisma.adminApiKey.findUnique.mockResolvedValue(old);
      const rotated = await service.rotate(
        'key-1',
        { gracePeriodSeconds: 600 },
        { userId: 'admin-1' },
      );
      const data = prisma.adminApiKey.update.mock.calls[0][0].data;
      expect(data.previousKeyHash).toBe(old.keyHash);
      const until = (data.previousKeyExpiresAt as Date).getTime();
      expect(until - Date.now()).toBeGreaterThan(590_000);
      expect(rotated.previousKeyValidUntil).not.toBeNull();

      const after = row({
        keyHash: data.keyHash,
        previousKeyHash: data.previousKeyHash,
        previousKeyExpiresAt: data.previousKeyExpiresAt,
      });
      prisma.adminApiKey.findUnique.mockResolvedValue(after);
      expect((await service.authenticate(rotated.key, undefined)).ok).toBe(
        true,
      );
      expect((await service.authenticate(fakeKey(), undefined)).ok).toBe(true);

      prisma.adminApiKey.findUnique.mockResolvedValue({
        ...after,
        previousKeyExpiresAt: new Date(Date.now() - 1),
      });
      expect(await service.authenticate(fakeKey(), undefined)).toEqual({
        ok: false,
        reason: 'invalid',
      });
      expect((await service.authenticate(rotated.key, undefined)).ok).toBe(
        true,
      );
    });

    it('refuses a grace period over a day, and a revoked or expired key', async () => {
      prisma.adminApiKey.findUnique.mockResolvedValue(row());
      await expect(
        service.rotate(
          'key-1',
          { gracePeriodSeconds: 86_401 },
          { userId: 'admin-1' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ revokedAt: new Date() }),
      );
      await expect(
        service.rotate('key-1', {}, { userId: 'admin-1' }),
      ).rejects.toBeInstanceOf(ConflictException);
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ expiresAt: new Date(Date.now() - 1000) }),
      );
      await expect(
        service.rotate('key-1', {}, { userId: 'admin-1' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.adminApiKey.update).not.toHaveBeenCalled();
    });

    it('is not found for a scoped key with less power than the target', async () => {
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ allRealms: true, realmIds: [] }),
      );
      await expect(
        service.rotate(
          'key-1',
          {},
          { userId: 'api-key:parent', apiKey: scope() },
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('revoke', () => {
    it('revokes once and audits', async () => {
      prisma.adminApiKey.findUnique.mockResolvedValue(row());
      const view = await service.revoke('key-1', { userId: 'admin-1' });
      expect(view.status).toBe('revoked');
      expect(prisma.adminApiKey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ revokedBy: 'admin-1' }),
        }),
      );
      expect(events.recordAdminEvent).toHaveBeenCalledWith(
        expect.objectContaining({ operationType: 'DELETE' }),
      );

      prisma.adminApiKey.update.mockClear();
      events.recordAdminEvent.mockClear();
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ revokedAt: new Date() }),
      );
      await service.revoke('key-1', { userId: 'admin-1' });
      expect(prisma.adminApiKey.update).not.toHaveBeenCalled();
      expect(events.recordAdminEvent).not.toHaveBeenCalled();
    });

    it('is not found for a scoped key with less power than the target', async () => {
      prisma.adminApiKey.findUnique.mockResolvedValue(
        row({ permissions: ['clients:write'] }),
      );
      await expect(
        service.revoke('key-1', { userId: 'api-key:parent', apiKey: scope() }),
      ).rejects.toBeInstanceOf(NotFoundException);
      prisma.adminApiKey.findUnique.mockResolvedValue(null);
      await expect(
        service.revoke('nope', { userId: 'admin-1' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('lists only the keys within the power of a scoped caller', async () => {
    prisma.adminApiKey.findMany.mockResolvedValue([
      row({ id: 'mine', permissions: ['users:read'] }),
      row({ id: 'theirs', permissions: ['clients:read'] }),
      row({ id: 'everywhere', allRealms: true, realmIds: [] }),
    ]);
    const all = await service.list({ userId: 'admin-1' });
    expect(all.map((k) => k.id)).toEqual(['mine', 'theirs', 'everywhere']);
    expect(all[0]).not.toHaveProperty('keyHash');
    expect(all[0].keyPrefix).toBe(`iak_${'a'.repeat(12)}_`);
    const visible = await service.list({
      userId: 'api-key:parent',
      apiKey: scope(),
    });
    expect(visible.map((k) => k.id)).toEqual(['mine']);
  });

  it('records a refused use once a minute per key and reason', async () => {
    const k = scope();
    await service.recordDenied(k, {
      reason: 'requires users:write',
      method: 'POST',
      path: '/admin/x',
    });
    await service.recordDenied(k, {
      reason: 'requires users:write',
      method: 'POST',
      path: '/admin/x',
    });
    await service.recordDenied(k, { reason: 'expired' });
    expect(events.recordAdminEvent).toHaveBeenCalledTimes(2);
    expect(events.recordAdminEvent.mock.calls[0][0]).toMatchObject({
      adminUserId: 'api-key:parent',
      representation: expect.objectContaining({ action: 'use-denied' }),
    });
  });

  it('withinPower compares permissions (write covers read) and realms', () => {
    const parent = scope();
    expect(
      withinPower(parent, {
        permissions: ['users:read'],
        allRealms: false,
        realmIds: ['id-a'],
      }),
    ).toBe(true);
    expect(
      withinPower(parent, {
        permissions: ['bogus'],
        allRealms: false,
        realmIds: [],
      }),
    ).toBe(false);
    expect(
      withinPower(scope({ allRealms: true }), {
        permissions: ['users:read'],
        allRealms: true,
        realmIds: [],
      }),
    ).toBe(true);
  });
});
