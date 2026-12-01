import { ConflictException, NotFoundException } from '@nestjs/common';
import { ServiceAccountsService } from './service-accounts.service.js';
import { ApiKeyRejectedError } from './api-key-access.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';

/** A fallback counter's key: `apikey:<counter>:<key id>:<period>`. */
const counterKey = (...parts: string[]): string =>
  ['apikey', ...parts].join(':');

describe('ServiceAccountsService', () => {
  let service: ServiceAccountsService;
  let prisma: MockPrismaService;
  let cryptoService: {
    generateSecret: jest.Mock;
    hashSecret: jest.Mock;
    verifySecret: jest.Mock;
    sha256: jest.Mock;
  };
  let redis: {
    isAvailable: jest.Mock;
    incr: jest.Mock;
  };

  const mockRealm: Realm = {
    id: 'realm-1',
    name: 'test-realm',
    displayName: 'Test Realm',
    enabled: true,
    accessTokenLifespan: 300,
    refreshTokenLifespan: 1800,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as Realm;

  const mockServiceAccount = {
    id: 'sa-uuid-1',
    realmId: 'realm-1',
    name: 'my-service',
    description: 'Test service account',
    enabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockApiKey = {
    id: 'key-uuid-1',
    serviceAccountId: 'sa-uuid-1',
    keyPrefix: 'abcd1234',
    keyHash: '$argon2id$hash',
    name: 'test-key',
    scopes: ['read:users'],
    expiresAt: null,
    lastUsedAt: null,
    requestCount: 0,
    revoked: false,
    revokedAt: null,
    createdAt: new Date(),
    serviceAccount: { ...mockServiceAccount },
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    cryptoService = {
      generateSecret: jest.fn(),
      hashSecret: jest.fn(),
      verifySecret: jest.fn(),
      sha256: jest.fn(),
    };
    redis = {
      isAvailable: jest.fn().mockReturnValue(false),
      incr: jest.fn(),
    };
    service = new ServiceAccountsService(
      prisma as any,
      cryptoService as any,
      redis as any,
    );
  });

  // ── Service Account CRUD ─────────────────────────────────────────────────

  describe('create', () => {
    it('should create a service account', async () => {
      prisma.serviceAccount.findUnique.mockResolvedValue(null);
      prisma.serviceAccount.create.mockResolvedValue(mockServiceAccount);

      const result = await service.create(mockRealm, {
        name: 'my-service',
        description: 'Test service account',
      });

      expect(result).toEqual(mockServiceAccount);
      expect(prisma.serviceAccount.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            realmId: 'realm-1',
            name: 'my-service',
            description: 'Test service account',
            enabled: true,
          }),
        }),
      );
    });

    it('should default enabled to true when not specified', async () => {
      prisma.serviceAccount.findUnique.mockResolvedValue(null);
      prisma.serviceAccount.create.mockResolvedValue(mockServiceAccount);

      await service.create(mockRealm, { name: 'my-service' });

      expect(prisma.serviceAccount.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ enabled: true }),
        }),
      );
    });

    it('should throw ConflictException when name already exists in realm', async () => {
      prisma.serviceAccount.findUnique.mockResolvedValue(mockServiceAccount);

      await expect(
        service.create(mockRealm, { name: 'my-service' }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('findAll', () => {
    it('should return all service accounts for a realm', async () => {
      prisma.serviceAccount.findMany.mockResolvedValue([mockServiceAccount]);

      const result = await service.findAll(mockRealm);

      expect(result).toEqual([mockServiceAccount]);
      expect(prisma.serviceAccount.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { realmId: 'realm-1' } }),
      );
    });
  });

  describe('findById', () => {
    it('should return service account when found', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);

      const result = await service.findById(mockRealm, 'sa-uuid-1');

      expect(result).toEqual(mockServiceAccount);
    });

    it('should throw NotFoundException when not found', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(null);

      await expect(service.findById(mockRealm, 'nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('should update a service account', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      prisma.serviceAccount.findUnique.mockResolvedValue(null);
      const updated = { ...mockServiceAccount, description: 'Updated' };
      prisma.serviceAccount.update.mockResolvedValue(updated);

      const result = await service.update(mockRealm, 'sa-uuid-1', {
        description: 'Updated',
      });

      expect(result).toEqual(updated);
    });

    it('should throw ConflictException when new name is already taken by another account', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      // Another account with the same name
      prisma.serviceAccount.findUnique.mockResolvedValue({
        ...mockServiceAccount,
        id: 'sa-uuid-other',
      });

      await expect(
        service.update(mockRealm, 'sa-uuid-1', { name: 'taken-name' }),
      ).rejects.toThrow(ConflictException);
    });

    it('should throw NotFoundException when service account does not exist', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(null);

      await expect(
        service.update(mockRealm, 'nonexistent', { name: 'x' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('remove', () => {
    it('should delete a service account', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      prisma.serviceAccount.delete.mockResolvedValue(mockServiceAccount);

      await service.remove(mockRealm, 'sa-uuid-1');

      expect(prisma.serviceAccount.delete).toHaveBeenCalledWith({
        where: { id: 'sa-uuid-1' },
      });
    });

    it('should throw NotFoundException when service account does not exist', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(null);

      await expect(service.remove(mockRealm, 'nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ── API Key management ───────────────────────────────────────────────────

  describe('createApiKey', () => {
    it('should generate a key, store only its hash, and return the plain key once', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      cryptoService.generateSecret.mockReturnValue(
        'abcd1234ef567890abcd1234ef567890abcd1234ef567890abcd1234ef567890',
      );
      cryptoService.hashSecret.mockResolvedValue('$argon2id$v=19$...');
      prisma.apiKey.create.mockResolvedValue({
        ...mockApiKey,
        keyPrefix: 'abcd1234',
      });

      const result = await service.createApiKey(mockRealm, 'sa-uuid-1', {
        name: 'test-key',
        scopes: ['read:users'],
      });

      expect(result.plainKey).toBe(
        'abcd1234ef567890abcd1234ef567890abcd1234ef567890abcd1234ef567890',
      );
      expect(result.keyWarning).toBeDefined();
      expect(cryptoService.generateSecret).toHaveBeenCalledWith(32);
      expect(cryptoService.hashSecret).toHaveBeenCalledWith(
        'abcd1234ef567890abcd1234ef567890abcd1234ef567890abcd1234ef567890',
      );
      expect(prisma.apiKey.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            serviceAccountId: 'sa-uuid-1',
            keyPrefix: 'abcd1234',
            keyHash: '$argon2id$v=19$...',
          }),
        }),
      );
    });

    it('should throw NotFoundException when service account does not exist', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(null);

      await expect(
        service.createApiKey(mockRealm, 'nonexistent', {}),
      ).rejects.toThrow(NotFoundException);
    });

    it('should set expiresAt when provided', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      cryptoService.generateSecret.mockReturnValue(
        'abcd1234ef567890abcd1234ef567890abcd1234ef567890abcd1234ef567890',
      );
      cryptoService.hashSecret.mockResolvedValue('hash');
      prisma.apiKey.create.mockResolvedValue({
        ...mockApiKey,
        expiresAt: new Date('2027-01-01'),
      });

      const result = await service.createApiKey(mockRealm, 'sa-uuid-1', {
        expiresAt: '2027-01-01T00:00:00.000Z',
      });

      expect(prisma.apiKey.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            expiresAt: new Date('2027-01-01T00:00:00.000Z'),
          }),
        }),
      );
      expect(result).toBeDefined();
    });

    it('stores every restriction, and returns them with the key', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      cryptoService.generateSecret.mockReturnValue('a'.repeat(64));
      cryptoService.hashSecret.mockResolvedValue('hash');
      prisma.apiKey.create.mockImplementation(async ({ data }) => ({
        ...mockApiKey,
        ...data,
      }));

      const result = await service.createApiKey(mockRealm, 'sa-uuid-1', {
        scopes: ['orders:read'],
        expiresAt: '2027-01-01',
        rateLimitPerMinute: 60,
        maxRequestsPerDay: 1000,
        maxRequestsPerMonth: 20000,
        requireIpRestriction: true,
        allowedIpRanges: [' 10.0.0.0/8 ', '2001:db8::/32', '10.0.0.0/8'],
      });

      expect(prisma.apiKey.create).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            requireIpRestriction: true,
            allowedIpRanges: true,
            rateLimitPerMinute: true,
            maxRequestsPerDay: true,
            maxRequestsPerMonth: true,
          }),
        }),
      );
      expect(result).toMatchObject({
        scopes: ['orders:read'],
        expiresAt: new Date('2027-01-01'),
        rateLimitPerMinute: 60,
        maxRequestsPerDay: 1000,
        maxRequestsPerMonth: 20000,
        requireIpRestriction: true,
        // Trimmed, without the repeat.
        allowedIpRanges: ['10.0.0.0/8', '2001:db8::/32'],
      });
    });
  });

  describe('updateApiKey', () => {
    beforeEach(() => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      prisma.apiKey.findFirst.mockResolvedValue({ id: 'key-uuid-1' });
      prisma.apiKey.update.mockImplementation(async ({ data }) => ({
        ...mockApiKey,
        ...data,
      }));
    });

    it('changes the IP ranges and the other restrictions', async () => {
      const result = await service.updateApiKey(
        mockRealm,
        'sa-uuid-1',
        'key-uuid-1',
        {
          requireIpRestriction: true,
          allowedIpRanges: ['192.168.1.0/24 ', '::1'],
          rateLimitPerMinute: 5,
          maxRequestsPerDay: 50,
          maxRequestsPerMonth: 500,
          scopes: ['a', 'b'],
          expiresAt: '2027-06-01T00:00:00.000Z',
        },
      );

      expect(prisma.apiKey.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'key-uuid-1', serviceAccountId: 'sa-uuid-1' },
        }),
      );
      expect(prisma.apiKey.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'key-uuid-1' } }),
      );
      expect(result).toMatchObject({
        requireIpRestriction: true,
        allowedIpRanges: ['192.168.1.0/24', '::1'],
        rateLimitPerMinute: 5,
        maxRequestsPerDay: 50,
        maxRequestsPerMonth: 500,
        scopes: ['a', 'b'],
        expiresAt: new Date('2027-06-01T00:00:00.000Z'),
      });
    });

    it('leaves out what is not sent, and clears what is null', async () => {
      await service.updateApiKey(mockRealm, 'sa-uuid-1', 'key-uuid-1', {
        expiresAt: null,
        rateLimitPerMinute: null,
        allowedIpRanges: null,
        scopes: null,
      });

      const { data } = prisma.apiKey.update.mock.calls[0][0];
      expect(data).toMatchObject({
        expiresAt: null,
        rateLimitPerMinute: null,
        allowedIpRanges: [],
        scopes: [],
      });
      expect(data.requireIpRestriction).toBeUndefined();
      expect(data.maxRequestsPerDay).toBeUndefined();
      expect(data.name).toBeUndefined();
    });

    it('cannot reach a key of another service account', async () => {
      prisma.apiKey.findFirst.mockResolvedValue(null);

      await expect(
        service.updateApiKey(mockRealm, 'sa-uuid-1', 'other-key', {
          allowedIpRanges: ['10.0.0.0/8'],
        }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.apiKey.update).not.toHaveBeenCalled();
    });

    it('cannot reach a service account of another realm', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(null);

      await expect(
        service.updateApiKey(mockRealm, 'sa-other', 'key-uuid-1', {}),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.apiKey.update).not.toHaveBeenCalled();
    });
  });

  describe('authorizeApiKey', () => {
    const KEY = 'abcd1234ef567890';
    const authorize = (ip: string | null = '10.1.2.3') =>
      service.authorizeApiKey('realm-1', KEY, ip ?? undefined);
    const rejection = async (ip?: string | null) => {
      const err = await authorize(ip).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiKeyRejectedError);
      return err as ApiKeyRejectedError;
    };
    const withKey = (overrides: Record<string, unknown> = {}) => {
      prisma.apiKey.findMany.mockResolvedValue([
        { ...mockApiKey, ...overrides },
      ]);
      cryptoService.verifySecret.mockResolvedValue({ valid: true });
      prisma.apiKey.update.mockResolvedValue({});
    };

    it('returns the key when it is valid, and records the use', async () => {
      withKey();

      await expect(authorize()).resolves.toEqual(mockApiKey);
      expect(cryptoService.verifySecret).toHaveBeenCalledWith(
        '$argon2id$hash',
        KEY,
      );
      expect(prisma.apiKey.update).toHaveBeenCalledWith({
        where: { id: 'key-uuid-1' },
        data: { lastUsedAt: expect.any(Date), requestCount: { increment: 1 } },
      });
    });

    it("looks the key up by its prefix among the realm's live keys only", async () => {
      withKey();

      await authorize();

      expect(prisma.apiKey.findMany).toHaveBeenCalledWith({
        where: {
          keyPrefix: 'abcd1234',
          revoked: false,
          serviceAccount: { realmId: 'realm-1' },
        },
        include: { serviceAccount: true },
      });
    });

    it('moves an Argon2 key hash to the fast format, only if the row still holds it', async () => {
      withKey();
      cryptoService.verifySecret.mockResolvedValue({
        valid: true,
        rehash: 'sha256$new',
      });

      await authorize();

      expect(prisma.apiKey.updateMany).toHaveBeenCalledWith({
        where: { id: 'key-uuid-1', keyHash: '$argon2id$hash' },
        data: { keyHash: 'sha256$new' },
      });
    });

    it('still accepts the key when the hash upgrade fails', async () => {
      withKey();
      cryptoService.verifySecret.mockResolvedValue({
        valid: true,
        rehash: 'sha256$new',
      });
      prisma.apiKey.updateMany.mockRejectedValue(new Error('db down'));

      await expect(authorize()).resolves.toEqual(mockApiKey);
    });

    it('refuses an unknown key (no candidate in this realm)', async () => {
      prisma.apiKey.findMany.mockResolvedValue([]);

      expect((await rejection()).reason).toBe('invalid_key');
      expect(prisma.apiKey.update).not.toHaveBeenCalled();
    });

    it('refuses a key that is too short to have a prefix', async () => {
      const err = await service
        .authorizeApiKey('realm-1', 'abc', undefined)
        .catch((e: unknown) => e);

      expect((err as ApiKeyRejectedError).reason).toBe('invalid_key');
      expect(prisma.apiKey.findMany).not.toHaveBeenCalled();
    });

    it('refuses a key whose hash does not match', async () => {
      withKey();
      cryptoService.verifySecret.mockResolvedValue({ valid: false });

      expect((await rejection()).reason).toBe('invalid_key');
    });

    it('refuses an expired key without verifying it', async () => {
      withKey({ expiresAt: new Date(Date.now() - 1000) });

      expect((await rejection()).reason).toBe('invalid_key');
      expect(cryptoService.verifySecret).not.toHaveBeenCalled();
    });

    it('refuses a key whose service account is disabled', async () => {
      withKey({ serviceAccount: { ...mockServiceAccount, enabled: false } });

      expect((await rejection()).reason).toBe('invalid_key');
      expect(cryptoService.verifySecret).not.toHaveBeenCalled();
    });

    describe('IP restriction', () => {
      it('allows an address inside a CIDR range or equal to an exact entry', async () => {
        withKey({
          requireIpRestriction: true,
          allowedIpRanges: ['10.0.0.0/8', '192.168.1.1', '2001:db8::/32'],
        });

        await expect(authorize('10.200.0.1')).resolves.toBeDefined();
        await expect(authorize('192.168.1.1')).resolves.toBeDefined();
        await expect(authorize('::ffff:10.0.0.9')).resolves.toBeDefined();
        await expect(authorize('2001:db8::1')).resolves.toBeDefined();
      });

      it('refuses any other address, and records no use', async () => {
        withKey({
          requireIpRestriction: true,
          allowedIpRanges: ['10.0.0.0/8', '192.168.1.1'],
        });

        expect((await rejection('192.168.1.2')).reason).toBe('ip_not_allowed');
        expect(prisma.apiKey.update).not.toHaveBeenCalled();
      });

      it('refuses everything when the list is empty or unreadable', async () => {
        withKey({ requireIpRestriction: true, allowedIpRanges: [] });
        expect((await rejection('10.0.0.1')).reason).toBe('ip_not_allowed');

        withKey({ requireIpRestriction: true, allowedIpRanges: ['nonsense'] });
        expect((await rejection('10.0.0.1')).reason).toBe('ip_not_allowed');

        withKey({
          requireIpRestriction: true,
          allowedIpRanges: ['10.0.0.0/8'],
        });
        expect((await rejection(null)).reason).toBe('ip_not_allowed');
      });

      it('ignores the ranges when the key does not require the restriction', async () => {
        withKey({
          requireIpRestriction: false,
          allowedIpRanges: ['10.0.0.0/8'],
        });

        await expect(authorize('203.0.113.5')).resolves.toBeDefined();
      });
    });

    describe('rate limit and quotas', () => {
      let counters: Map<string, number>;

      beforeEach(() => {
        // 10:15:30 UTC: 30 s left in the minute.
        jest.useFakeTimers({ now: new Date('2026-11-30T10:15:30.000Z') });
        counters = new Map();
        redis.isAvailable.mockReturnValue(true);
        redis.incr.mockImplementation(async (key: string) => {
          const n = (counters.get(key) ?? 0) + 1;
          counters.set(key, n);
          return n;
        });
      });

      afterEach(() => jest.useRealTimers());

      it('allows rateLimitPerMinute uses a minute, then 429s until the minute ends', async () => {
        withKey({ rateLimitPerMinute: 2 });

        await authorize();
        await authorize();
        const err = await rejection();

        expect(err.reason).toBe('rate_limited');
        expect(err.throttled).toBe(true);
        expect(err.limit).toEqual({ max: 2, retryAfterSeconds: 30 });
        expect(err.headers).toEqual({
          'X-RateLimit-Limit': '2',
          'X-RateLimit-Remaining': '0',
        });
        expect(redis.incr).toHaveBeenCalledWith(
          'apikey:rate_limited:key-uuid-1:2026-11-30T10:15',
          30,
        );

        // The next minute starts over.
        jest.setSystemTime(new Date('2026-11-30T10:16:00.000Z'));
        await expect(authorize()).resolves.toBeDefined();
      });

      it('counts the daily quota per UTC day', async () => {
        withKey({ maxRequestsPerDay: 2 });

        await authorize();
        await authorize();
        const err = await rejection();

        expect(err.reason).toBe('daily_quota_exceeded');
        expect(err.headers['X-RateLimit-Reset']).toBe('daily');
        expect(
          counters.get(
            counterKey('daily_quota_exceeded', 'key-uuid-1', '2026-11-30'),
          ),
        ).toBe(3);

        jest.setSystemTime(new Date('2026-12-01T00:00:01.000Z'));
        await expect(authorize()).resolves.toBeDefined();
      });

      it('counts the monthly quota per UTC month, not over the key lifetime', async () => {
        // A key used 10 000 times before is still within a fresh month.
        withKey({ maxRequestsPerMonth: 1, requestCount: 10_000 });

        await authorize();
        const err = await rejection();

        expect(err.reason).toBe('monthly_quota_exceeded');
        expect(err.headers['X-RateLimit-Reset']).toBe('monthly');
        expect(
          counters.get(
            counterKey('monthly_quota_exceeded', 'key-uuid-1', '2026-11'),
          ),
        ).toBe(2);
      });

      it('records no use for a throttled request', async () => {
        withKey({ maxRequestsPerDay: 1 });

        await authorize();
        prisma.apiKey.update.mockClear();
        await rejection();

        expect(prisma.apiKey.update).not.toHaveBeenCalled();
      });

      it('counts in memory without Redis', async () => {
        redis.isAvailable.mockReturnValue(false);
        withKey({ rateLimitPerMinute: 1, maxRequestsPerDay: 5 });

        await authorize();
        expect((await rejection()).reason).toBe('rate_limited');
        expect(redis.incr).not.toHaveBeenCalled();

        jest.setSystemTime(new Date('2026-11-30T10:16:00.000Z'));
        await expect(authorize()).resolves.toBeDefined();
      });

      it('counts in memory while Redis fails', async () => {
        redis.incr.mockRejectedValue(new Error('connection lost'));
        withKey({ maxRequestsPerDay: 1 });

        await authorize();
        expect((await rejection()).reason).toBe('daily_quota_exceeded');
      });
    });
  });

  describe('revokeApiKey', () => {
    it('should revoke an active key', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      prisma.apiKey.findFirst.mockResolvedValue(mockApiKey);
      prisma.apiKey.update.mockResolvedValue({ ...mockApiKey, revoked: true });

      const result = await service.revokeApiKey(
        mockRealm,
        'sa-uuid-1',
        'key-uuid-1',
      );

      expect(result.message).toMatch(/revoked successfully/i);
      expect(prisma.apiKey.update).toHaveBeenCalledWith({
        where: { id: 'key-uuid-1' },
        data: expect.objectContaining({
          revoked: true,
          revokedAt: expect.any(Date),
        }),
      });
    });

    it('should return a message when key is already revoked', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      prisma.apiKey.findFirst.mockResolvedValue({
        ...mockApiKey,
        revoked: true,
      });

      const result = await service.revokeApiKey(
        mockRealm,
        'sa-uuid-1',
        'key-uuid-1',
      );

      expect(result.message).toMatch(/already revoked/i);
      expect(prisma.apiKey.update).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when key does not exist', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      prisma.apiKey.findFirst.mockResolvedValue(null);

      await expect(
        service.revokeApiKey(mockRealm, 'sa-uuid-1', 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('rotateApiKey', () => {
    it('should create a new key and schedule the old key for expiry', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      prisma.apiKey.findFirst.mockResolvedValue(mockApiKey);
      cryptoService.generateSecret.mockReturnValue(
        'newkey1234567890newkey1234567890newkey1234567890newkey1234567890',
      );
      cryptoService.hashSecret.mockResolvedValue('$argon2id$newhash');
      const newKeyRecord = {
        ...mockApiKey,
        id: 'key-uuid-2',
        keyPrefix: 'newkey12',
        keyHash: '$argon2id$newhash',
      };
      prisma.apiKey.create.mockResolvedValue(newKeyRecord);
      prisma.apiKey.update.mockResolvedValue({});

      const result = await service.rotateApiKey(
        mockRealm,
        'sa-uuid-1',
        'key-uuid-1',
      );

      expect(result.newKey.plainKey).toBe(
        'newkey1234567890newkey1234567890newkey1234567890newkey1234567890',
      );
      expect(result.newKey.keyWarning).toBeDefined();
      expect(result.oldKeyId).toBe('key-uuid-1');
      expect(result.gracePeriodEndsAt).toBeInstanceOf(Date);

      // Old key should have been updated with a grace-period expiry
      expect(prisma.apiKey.update).toHaveBeenCalledWith({
        where: { id: 'key-uuid-1' },
        data: expect.objectContaining({ expiresAt: expect.any(Date) }),
      });
    });

    it("gives the new key the old key's IP restriction and quotas", async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      prisma.apiKey.findFirst.mockResolvedValue({
        ...mockApiKey,
        maxRequestsPerDay: 100,
        maxRequestsPerMonth: 1000,
        rateLimitPerMinute: 10,
        requireIpRestriction: true,
        allowedIpRanges: ['10.0.0.0/8'],
      });
      cryptoService.generateSecret.mockReturnValue('n'.repeat(64));
      cryptoService.hashSecret.mockResolvedValue('hash');
      prisma.apiKey.create.mockResolvedValue({ ...mockApiKey, id: 'key-2' });
      prisma.apiKey.update.mockResolvedValue({});

      await service.rotateApiKey(mockRealm, 'sa-uuid-1', 'key-uuid-1');

      expect(prisma.apiKey.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            scopes: ['read:users'],
            maxRequestsPerDay: 100,
            maxRequestsPerMonth: 1000,
            rateLimitPerMinute: 10,
            requireIpRestriction: true,
            allowedIpRanges: ['10.0.0.0/8'],
          }),
        }),
      );
    });

    it('should throw NotFoundException when key does not exist', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      prisma.apiKey.findFirst.mockResolvedValue(null);

      await expect(
        service.rotateApiKey(mockRealm, 'sa-uuid-1', 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('getUsageMetrics', () => {
    it('should return aggregated usage metrics', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      const usedDate = new Date('2026-01-01');
      const keys = [
        { ...mockApiKey, requestCount: 10, lastUsedAt: usedDate },
        { ...mockApiKey, id: 'key-uuid-2', requestCount: 5, lastUsedAt: null },
      ];
      prisma.apiKey.findMany.mockResolvedValue(keys);

      const result = await service.getUsageMetrics(mockRealm, 'sa-uuid-1');

      expect(result.serviceAccountId).toBe('sa-uuid-1');
      expect(result.totalRequests).toBe(15);
      expect(result.lastUsedAt).toEqual(usedDate);
      expect(result.keys).toHaveLength(2);
    });

    it('should return null lastUsedAt when no keys have been used', async () => {
      prisma.serviceAccount.findFirst.mockResolvedValue(mockServiceAccount);
      prisma.apiKey.findMany.mockResolvedValue([
        { ...mockApiKey, requestCount: 0, lastUsedAt: null },
      ]);

      const result = await service.getUsageMetrics(mockRealm, 'sa-uuid-1');

      expect(result.lastUsedAt).toBeNull();
      expect(result.totalRequests).toBe(0);
    });
  });
});
