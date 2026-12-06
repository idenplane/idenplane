import { ClientAssertionReplayCache } from './client-assertion-replay.js';

describe('ClientAssertionReplayCache', () => {
  let prisma: {
    clientAssertionJti: {
      create: jest.Mock;
      updateMany: jest.Mock;
      deleteMany: jest.Mock;
    };
    nhiAssertionJti: {
      create: jest.Mock;
      updateMany: jest.Mock;
      deleteMany: jest.Mock;
    };
    dpopProofJti: {
      create: jest.Mock;
      updateMany: jest.Mock;
      deleteMany: jest.Mock;
    };
  };
  let redis: { setIfAbsent: jest.Mock };
  let leader: { isLeader: jest.Mock };
  let cache: ClientAssertionReplayCache;
  const until = () => new Date(Date.now() + 90_000);
  const unique = Object.assign(new Error('unique'), { code: 'P2002' });

  beforeEach(() => {
    prisma = {
      clientAssertionJti: {
        create: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      nhiAssertionJti: {
        create: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      dpopProofJti: {
        create: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    redis = { setIfAbsent: jest.fn().mockResolvedValue(null) };
    leader = { isLeader: jest.fn().mockReturnValue(true) };
    cache = new ClientAssertionReplayCache(
      prisma as never,
      redis as never,
      leader as never,
    );
  });

  describe('with Redis', () => {
    it('claims with SET NX for the remaining lifetime, keyed by a hash', async () => {
      redis.setIfAbsent.mockResolvedValue(true);
      await expect(cache.claim('c-1', 'jti-1', until())).resolves.toBe(true);
      const [key, , ttl] = redis.setIfAbsent.mock.calls[0];
      expect(key).toMatch(/^client_assertion:jti:[A-Za-z0-9_-]{43}$/);
      expect(key).not.toContain('jti-1');
      expect(ttl).toBeGreaterThanOrEqual(89);
      expect(ttl).toBeLessThanOrEqual(90);
      expect(prisma.clientAssertionJti.create).not.toHaveBeenCalled();
    });

    it('is a replay when the key exists', async () => {
      redis.setIfAbsent.mockResolvedValue(false);
      await expect(cache.claim('c-1', 'jti-1', until())).resolves.toBe(false);
    });

    it('keys each client separately', async () => {
      redis.setIfAbsent.mockResolvedValue(true);
      await cache.claim('c-1', 'same', until());
      await cache.claim('c-2', 'same', until());
      const [a, b] = redis.setIfAbsent.mock.calls.map((c) => c[0]);
      expect(a).not.toBe(b);
    });

    it('falls back to the database when Redis fails', async () => {
      redis.setIfAbsent.mockRejectedValue(new Error('down'));
      await expect(cache.claim('c-1', 'jti-1', until())).resolves.toBe(true);
      expect(prisma.clientAssertionJti.create).toHaveBeenCalled();
    });
  });

  describe('without Redis', () => {
    it('claims by inserting the (client, jti) row', async () => {
      const expiresAt = until();
      await expect(cache.claim('c-1', 'jti-1', expiresAt)).resolves.toBe(true);
      expect(prisma.clientAssertionJti.create).toHaveBeenCalledWith({
        data: { clientId: 'c-1', jti: 'jti-1', expiresAt },
      });
    });

    it('is a replay when the row exists and has not expired', async () => {
      prisma.clientAssertionJti.create.mockRejectedValue(unique);
      await expect(cache.claim('c-1', 'jti-1', until())).resolves.toBe(false);
      expect(prisma.clientAssertionJti.updateMany).toHaveBeenCalledWith({
        where: {
          clientId: 'c-1',
          jti: 'jti-1',
          expiresAt: { lte: expect.any(Date) },
        },
        data: { expiresAt: expect.any(Date), createdAt: expect.any(Date) },
      });
    });

    it('takes over an expired row', async () => {
      prisma.clientAssertionJti.create.mockRejectedValue(unique);
      prisma.clientAssertionJti.updateMany.mockResolvedValue({ count: 1 });
      await expect(cache.claim('c-1', 'jti-1', until())).resolves.toBe(true);
    });

    it('passes on any other database error', async () => {
      prisma.clientAssertionJti.create.mockRejectedValue(new Error('db down'));
      await expect(cache.claim('c-1', 'jti-1', until())).rejects.toThrow(
        'db down',
      );
    });
  });

  describe('claimForNhiIdentity', () => {
    it('uses its own Redis namespace, apart from the clients', async () => {
      redis.setIfAbsent.mockResolvedValue(true);
      await cache.claim('same-id', 'jti-1', until());
      await cache.claimForNhiIdentity('same-id', 'jti-1', until());
      const [a, b] = redis.setIfAbsent.mock.calls.map((c) => c[0] as string);
      expect(a).toMatch(/^client_assertion:jti:/);
      expect(b).toMatch(/^nhi_assertion:jti:[A-Za-z0-9_-]{43}$/);
    });

    it('is a replay when Redis has the key', async () => {
      redis.setIfAbsent.mockResolvedValue(false);
      await expect(
        cache.claimForNhiIdentity('n-1', 'jti-1', until()),
      ).resolves.toBe(false);
    });

    it('claims by inserting the (identity, jti) row without Redis', async () => {
      const expiresAt = until();
      await expect(
        cache.claimForNhiIdentity('n-1', 'jti-1', expiresAt),
      ).resolves.toBe(true);
      expect(prisma.nhiAssertionJti.create).toHaveBeenCalledWith({
        data: { nhiIdentityId: 'n-1', jti: 'jti-1', expiresAt },
      });
      expect(prisma.clientAssertionJti.create).not.toHaveBeenCalled();
    });

    it('is a replay when the row exists and has not expired', async () => {
      prisma.nhiAssertionJti.create.mockRejectedValue(unique);
      await expect(
        cache.claimForNhiIdentity('n-1', 'jti-1', until()),
      ).resolves.toBe(false);
      expect(prisma.nhiAssertionJti.updateMany).toHaveBeenCalledWith({
        where: {
          nhiIdentityId: 'n-1',
          jti: 'jti-1',
          expiresAt: { lte: expect.any(Date) },
        },
        data: { expiresAt: expect.any(Date), createdAt: expect.any(Date) },
      });
    });

    it('takes over an expired row', async () => {
      prisma.nhiAssertionJti.create.mockRejectedValue(unique);
      prisma.nhiAssertionJti.updateMany.mockResolvedValue({ count: 1 });
      await expect(
        cache.claimForNhiIdentity('n-1', 'jti-1', until()),
      ).resolves.toBe(true);
    });
  });

  describe('DPoP proofs (per key)', () => {
    it('claims by inserting the (jkt, jti) row without Redis', async () => {
      const expiresAt = until();
      await expect(
        cache.claimDpopProof('jkt-1', 'jti-1', expiresAt),
      ).resolves.toBe(true);
      expect(prisma.dpopProofJti.create).toHaveBeenCalledWith({
        data: { jkt: 'jkt-1', jti: 'jti-1', expiresAt },
      });
    });

    it('is a replay when the row exists and has not expired', async () => {
      prisma.dpopProofJti.create.mockRejectedValue(unique);
      await expect(
        cache.claimDpopProof('jkt-1', 'jti-1', until()),
      ).resolves.toBe(false);
      expect(prisma.dpopProofJti.updateMany).toHaveBeenCalledWith({
        where: {
          jkt: 'jkt-1',
          jti: 'jti-1',
          expiresAt: { lte: expect.any(Date) },
        },
        data: { expiresAt: expect.any(Date), createdAt: expect.any(Date) },
      });
    });

    it('uses its own Redis key space', async () => {
      redis.setIfAbsent.mockResolvedValue(true);
      await cache.claimDpopProof('jkt-1', 'jti-1', until());
      expect(redis.setIfAbsent).toHaveBeenCalledWith(
        expect.stringMatching(/^dpop_proof:jti:/),
        '1',
        expect.any(Number),
      );
      expect(prisma.dpopProofJti.create).not.toHaveBeenCalled();
    });
  });

  describe('cleanupExpired', () => {
    it('deletes expired rows on the leader only', async () => {
      await cache.cleanupExpired();
      expect(prisma.clientAssertionJti.deleteMany).toHaveBeenCalledWith({
        where: { expiresAt: { lt: expect.any(Date) } },
      });
      expect(prisma.nhiAssertionJti.deleteMany).toHaveBeenCalledWith({
        where: { expiresAt: { lt: expect.any(Date) } },
      });
      expect(prisma.dpopProofJti.deleteMany).toHaveBeenCalledWith({
        where: { expiresAt: { lt: expect.any(Date) } },
      });
      prisma.clientAssertionJti.deleteMany.mockClear();
      leader.isLeader.mockReturnValue(false);
      await cache.cleanupExpired();
      expect(prisma.clientAssertionJti.deleteMany).not.toHaveBeenCalled();
    });
  });
});
