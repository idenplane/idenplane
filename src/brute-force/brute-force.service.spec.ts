import { BruteForceService } from './brute-force.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm, User } from '@prisma/client';

describe('BruteForceService', () => {
  let service: BruteForceService;
  let prisma: MockPrismaService;

  const mockRealm: Realm = {
    id: 'realm-1',
    name: 'test-realm',
    bruteForceEnabled: true,
    maxLoginFailures: 3,
    lockoutDuration: 300,
    failureResetTime: 600,
    permanentLockoutAfter: 0,
  } as Realm;

  const disabledRealm: Realm = {
    ...mockRealm,
    bruteForceEnabled: false,
  };

  const mockUser: User = {
    id: 'user-1',
    realmId: 'realm-1',
    username: 'alice',
    lockedUntil: null,
  } as User;

  beforeEach(() => {
    prisma = createMockPrismaService();

    // Make $transaction call its callback with prisma as the transaction object
    (prisma.$transaction as jest.Mock).mockImplementation(
      async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma),
    );

    // Add missing Prisma model mocks used by BruteForceService
    (prisma as any).totpFailureTracking = {
      create: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    };
    (prisma as any).webAuthnFailureTracking = {
      create: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(0),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    };

    service = new BruteForceService(prisma as any);
  });

  // ─── checkLocked ────────────────────────────────────────────

  describe('checkLocked', () => {
    it('should return false when brute force is disabled', () => {
      const result = service.checkLocked(disabledRealm, mockUser);

      expect(result).toEqual({ locked: false });
    });

    it('should return false when user has no lockedUntil', () => {
      const result = service.checkLocked(mockRealm, mockUser);

      expect(result).toEqual({ locked: false });
    });

    it('should return true with lockedUntil when lock is in the future', () => {
      const futureDate = new Date(Date.now() + 60_000);
      const lockedUser = { ...mockUser, lockedUntil: futureDate } as User;

      const result = service.checkLocked(mockRealm, lockedUser);

      expect(result).toEqual({ locked: true, lockedUntil: futureDate });
    });

    it('should return false when lockedUntil is in the past', () => {
      const pastDate = new Date(Date.now() - 60_000);
      const expiredUser = { ...mockUser, lockedUntil: pastDate } as User;

      const result = service.checkLocked(mockRealm, expiredUser);

      expect(result).toEqual({ locked: false });
    });
  });

  // ─── recordFailure ──────────────────────────────────────────

  describe('recordFailure', () => {
    it('should do nothing when brute force is disabled', async () => {
      await service.recordFailure(disabledRealm, 'user-1', '10.0.0.1');

      expect(prisma.loginFailure.create).not.toHaveBeenCalled();
    });

    it('reruns a transaction that PostgreSQL aborted as a serialization conflict', async () => {
      const conflict = Object.assign(new Error('DriverAdapterError'), {
        cause: { kind: 'TransactionWriteConflict' },
      });
      const real = (prisma.$transaction as jest.Mock).getMockImplementation()!;
      (prisma.$transaction as jest.Mock)
        .mockRejectedValueOnce(conflict)
        .mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'P2034' }))
        .mockImplementation(real);
      prisma.loginFailure.create.mockResolvedValue({});
      prisma.loginFailure.count.mockResolvedValue(1);

      await service.recordFailure(mockRealm, 'user-1', '10.0.0.1');

      expect(prisma.$transaction).toHaveBeenCalledTimes(3);
      expect(prisma.loginFailure.create).toHaveBeenCalledTimes(1);
    });

    it('locks the user row before counting, so concurrent failures queue instead of aborting', async () => {
      const order: string[] = [];
      (prisma.$queryRaw as jest.Mock).mockImplementation(async () => {
        order.push('lock');
        return [];
      });
      prisma.loginFailure.create.mockImplementation(async () => {
        order.push('create');
        return {};
      });
      prisma.loginFailure.count.mockImplementation(async () => {
        order.push('count');
        return 1;
      });

      await service.recordFailure(mockRealm, 'user-1', '10.0.0.1');

      expect(order).toEqual(['lock', 'create', 'count']);
      expect((prisma.$transaction as jest.Mock).mock.calls[0][1]).toEqual({
        isolationLevel: 'ReadCommitted',
      });
    });

    it('retries a deadlock as well', async () => {
      const real = (prisma.$transaction as jest.Mock).getMockImplementation()!;
      (prisma.$transaction as jest.Mock)
        .mockRejectedValueOnce(
          Object.assign(new Error('deadlock detected'), { code: '40P01' }),
        )
        .mockImplementation(real);
      prisma.loginFailure.count.mockResolvedValue(1);

      await service.recordFailure(mockRealm, 'user-1', '10.0.0.1');

      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    });

    it('does not retry other errors', async () => {
      (prisma.$transaction as jest.Mock).mockRejectedValueOnce(
        new Error('boom'),
      );
      await expect(service.recordFailure(mockRealm, 'user-1')).rejects.toThrow(
        'boom',
      );
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('sends the lockout notification once, after the transaction', async () => {
      const notify = jest
        .spyOn(
          service as unknown as {
            sendLockoutNotification: () => Promise<void>;
          },
          'sendLockoutNotification',
        )
        .mockResolvedValue(undefined);
      const real = (prisma.$transaction as jest.Mock).getMockImplementation()!;
      let committed = false;
      (prisma.$transaction as jest.Mock).mockImplementation(
        async (fn: never, opts: never) => {
          const result = await real(fn, opts);
          expect(notify).not.toHaveBeenCalled();
          committed = true;
          return result;
        },
      );
      prisma.loginFailure.create.mockResolvedValue({});
      prisma.loginFailure.count.mockResolvedValue(mockRealm.maxLoginFailures);
      prisma.user.update.mockResolvedValue({} as never);

      await service.recordFailure(mockRealm, 'user-1');

      expect(committed).toBe(true);
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it('should create a failure record', async () => {
      prisma.loginFailure.create.mockResolvedValue({});
      prisma.loginFailure.count.mockResolvedValue(1);

      await service.recordFailure(mockRealm, 'user-1', '10.0.0.1');

      expect(prisma.loginFailure.create).toHaveBeenCalledWith({
        data: {
          realmId: 'realm-1',
          userId: 'user-1',
          ipAddress: '10.0.0.1',
        },
      });
    });

    it('should pass null for ipAddress when not provided', async () => {
      prisma.loginFailure.create.mockResolvedValue({});
      prisma.loginFailure.count.mockResolvedValue(1);

      await service.recordFailure(mockRealm, 'user-1');

      expect(prisma.loginFailure.create).toHaveBeenCalledWith({
        data: {
          realmId: 'realm-1',
          userId: 'user-1',
          ipAddress: null,
        },
      });
    });

    it('should lock user when failure count reaches maxLoginFailures', async () => {
      prisma.loginFailure.create.mockResolvedValue({});
      prisma.loginFailure.count.mockResolvedValue(3); // equals maxLoginFailures
      prisma.user.update.mockResolvedValue({});

      await service.recordFailure(mockRealm, 'user-1', '10.0.0.1');

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { lockedUntil: expect.any(Date) },
      });

      // Verify the lockout duration is approximately lockoutDuration seconds from now
      const updateCall = prisma.user.update.mock.calls[0][0];
      const lockedUntil = updateCall.data.lockedUntil as Date;
      const expectedTime = Date.now() + 300 * 1000;
      expect(Math.abs(lockedUntil.getTime() - expectedTime)).toBeLessThan(1000);
    });

    it('should not lock user when failure count is below threshold', async () => {
      prisma.loginFailure.create.mockResolvedValue({});
      prisma.loginFailure.count.mockResolvedValue(2); // below maxLoginFailures of 3

      await service.recordFailure(mockRealm, 'user-1', '10.0.0.1');

      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('should permanently lock user when permanentLockoutAfter > 0 and threshold is reached', async () => {
      const realmWithPermanent: Realm = {
        ...mockRealm,
        permanentLockoutAfter: 2,
      };

      prisma.loginFailure.create.mockResolvedValue({});
      // First count: recent failures >= maxLoginFailures
      prisma.loginFailure.count
        .mockResolvedValueOnce(3)
        // Second count: total failures (2 lockouts * 3 = 6 total)
        .mockResolvedValueOnce(6);
      prisma.user.update.mockResolvedValue({});

      await service.recordFailure(realmWithPermanent, 'user-1', '10.0.0.1');

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: {
          lockedUntil: new Date('2099-12-31T23:59:59Z'),
          // Permanently locked accounts are also disabled (security hardening).
          enabled: false,
        },
      });
    });
  });

  // ─── resetFailures ──────────────────────────────────────────

  describe('lockout notification', () => {
    it('escapes the username and realm name in the email', async () => {
      const sendEmail = jest.fn().mockResolvedValue(undefined);
      const withEmail = new BruteForceService(
        prisma as any,
        {
          sendEmail,
        } as any,
      );
      prisma.user.findUnique.mockResolvedValue({
        email: 'demo@example.com',
        username: '<img src=x onerror=alert(1)>',
      } as never);

      await (
        withEmail as unknown as {
          sendLockoutNotification: (
            r: Realm,
            id: string,
            permanent: boolean,
          ) => Promise<void>;
        }
      ).sendLockoutNotification(
        { ...mockRealm, name: 'demo"<b>' } as Realm,
        'user-1',
        false,
      );

      const html = sendEmail.mock.calls[0][3] as string;
      expect(html).not.toContain('<img');
      expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
      expect(html).toContain('demo&quot;&lt;b&gt;');
    });
  });

  describe('resetFailures', () => {
    it('should delete failures and set lockedUntil to null', async () => {
      prisma.loginFailure.deleteMany.mockResolvedValue({ count: 5 });
      prisma.user.update.mockResolvedValue({});

      await service.resetFailures('realm-1', 'user-1');

      expect(prisma.loginFailure.deleteMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', userId: 'user-1' },
      });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { lockedUntil: null },
      });
    });
  });

  // ─── unlockUser ─────────────────────────────────────────────

  describe('unlockUser', () => {
    it('should set lockedUntil to null and re-enable the account', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        realmId: 'realm-1',
      });
      prisma.user.update.mockResolvedValue({});
      prisma.loginFailure.deleteMany.mockResolvedValue({ count: 0 });

      await service.unlockUser('realm-1', 'user-1');

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1', realmId: 'realm-1' },
        data: { lockedUntil: null, enabled: true },
      });
    });

    it('should throw NotFoundException for user in wrong realm', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.unlockUser('realm-1', 'user-from-other-realm'),
      ).rejects.toThrow('User not found');
    });
  });

  // ─── getLockedUsers ─────────────────────────────────────────

  describe('getLockedUsers', () => {
    it('should query users with lockedUntil in the future', async () => {
      const lockedUsers = [
        {
          id: 'user-1',
          username: 'alice',
          email: 'alice@test.com',
          lockedUntil: new Date(),
        },
      ];
      prisma.user.findMany.mockResolvedValue(lockedUsers);

      const result = await service.getLockedUsers('realm-1');

      expect(result).toEqual(lockedUsers);
      expect(prisma.user.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          lockedUntil: { gt: expect.any(Date) },
        },
        select: {
          id: true,
          username: true,
          email: true,
          lockedUntil: true,
        },
      });
    });

    it('should return empty array when no users are locked', async () => {
      prisma.user.findMany.mockResolvedValue([]);

      const result = await service.getLockedUsers('realm-1');

      expect(result).toEqual([]);
    });
  });

  // ─── cleanupOldFailures ─────────────────────────────────────

  describe('cleanupOldFailures', () => {
    it('should delete failure records older than 24 hours', async () => {
      prisma.loginFailure.deleteMany.mockResolvedValue({ count: 10 });
      (prisma as any).totpFailureTracking.deleteMany.mockResolvedValue({
        count: 0,
      });
      (prisma as any).webAuthnFailureTracking.deleteMany.mockResolvedValue({
        count: 0,
      });

      await service.cleanupOldFailures();

      expect(prisma.loginFailure.deleteMany).toHaveBeenCalledWith({
        where: {
          failedAt: { lt: expect.any(Date) },
        },
      });

      // Verify the cutoff is approximately 24 hours ago
      const deleteCall = prisma.loginFailure.deleteMany.mock.calls[0][0];
      const cutoff = deleteCall.where.failedAt.lt as Date;
      const expected = Date.now() - 24 * 60 * 60 * 1000;
      expect(Math.abs(cutoff.getTime() - expected)).toBeLessThan(1000);
    });

    it('should handle zero deleted records gracefully', async () => {
      prisma.loginFailure.deleteMany.mockResolvedValue({ count: 0 });
      (prisma as any).totpFailureTracking.deleteMany.mockResolvedValue({
        count: 0,
      });
      (prisma as any).webAuthnFailureTracking.deleteMany.mockResolvedValue({
        count: 0,
      });

      await expect(service.cleanupOldFailures()).resolves.toBeUndefined();
    });
  });

  // ─── per-IP lockout ─────────────────────────────────────────

  describe('per-IP lockout', () => {
    const IP = '203.0.113.7';
    const OTHER_IP = '198.51.100.2';
    const ipRealm: Realm = {
      ...mockRealm,
      // High enough that no account lock interferes with these tests.
      maxLoginFailures: 100,
      ipLockoutEnabled: true,
      ipLockoutMaxFailures: 5,
      ipLockoutWindow: 600,
      ipLockoutDuration: 300,
    } as Realm;

    /** login_failures in memory, read the way Prisma would. */
    let rows: Array<{
      realmId: string;
      userId: string | null;
      ipAddress: string | null;
      failedAt: Date;
    }>;
    let warn: jest.SpyInstance;

    const matches = (row: Record<string, unknown>, where: object) =>
      Object.entries(where).every(([key, cond]) =>
        cond && typeof cond === 'object' && 'gte' in cond
          ? (row[key] as Date) >= (cond as { gte: Date }).gte
          : row[key] === cond,
      );

    beforeEach(() => {
      jest.useFakeTimers({ now: new Date('2026-12-01T10:00:00Z') });
      rows = [];
      attempt = 0;
      prisma.loginFailure.create.mockImplementation(
        async ({ data }: { data: Omit<(typeof rows)[0], 'failedAt'> }) => {
          rows.push({ ...data, failedAt: new Date() });
          return {};
        },
      );
      prisma.loginFailure.count.mockImplementation(
        async ({ where }: { where: object }) =>
          rows.filter((r) => matches(r, where)).length,
      );
      prisma.loginFailure.findMany.mockImplementation(
        async ({ where, take }: { where: object; take: number }) =>
          rows
            .filter((r) => matches(r, where))
            .sort((a, b) => b.failedAt.getTime() - a.failedAt.getTime())
            .slice(0, take)
            .map((r) => ({ failedAt: r.failedAt })),
      );
      warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    /** One failed sign-in a second, each against a different username. */
    let attempt = 0;
    async function spray(count: number, ip = IP, realm = ipRealm) {
      for (let i = 0; i < count; i++) {
        attempt++;
        jest.advanceTimersByTime(1000);
        // Known accounts and unknown usernames both count.
        if (attempt % 2 === 1) {
          await service.recordFailure(realm, `user-${attempt}`, ip);
        } else {
          await service.recordIpFailure(realm, ip);
        }
      }
    }

    it('blocks an IP after ipLockoutMaxFailures failures across usernames', async () => {
      await spray(4);
      expect((await service.checkIpLocked(ipRealm, IP)).locked).toBe(false);

      await spray(1);
      const status = await service.checkIpLocked(ipRealm, IP);
      expect(status.locked).toBe(true);
      expect(status.lockedUntil).toEqual(new Date(Date.now() + 300_000));

      // Five different usernames, so no account reached a lock of its own,
      // and the block touches no account.
      expect(rows.map((r) => r.userId)).toEqual([
        'user-1',
        null,
        'user-3',
        null,
        'user-5',
      ]);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('logs the block once, at warn', async () => {
      await spray(5);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain(`Sign-in from IP ${IP}`);
      expect(warn.mock.calls[0][0]).toContain('blocked until');

      // A request already in flight when the block began fails too: no
      // second log line.
      await spray(1);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('blocks only that IP and only in that realm', async () => {
      await spray(5);

      expect((await service.checkIpLocked(ipRealm, OTHER_IP)).locked).toBe(
        false,
      );
      expect(
        (await service.checkIpLocked({ ...ipRealm, id: 'realm-2' }, IP)).locked,
      ).toBe(false);
    });

    it('ends the block after ipLockoutDuration', async () => {
      await spray(5);
      jest.advanceTimersByTime(299_000);
      expect((await service.checkIpLocked(ipRealm, IP)).locked).toBe(true);

      jest.advanceTimersByTime(2_000);
      expect((await service.checkIpLocked(ipRealm, IP)).locked).toBe(false);
    });

    it('does not block when the failures are spread over more than the window', async () => {
      // Five failures, 200 s apart: never five within 600 s.
      for (let i = 0; i < 5; i++) {
        jest.advanceTimersByTime(200_000);
        await service.recordIpFailure(ipRealm, IP);
      }

      expect((await service.checkIpLocked(ipRealm, IP)).locked).toBe(false);
      expect(warn).not.toHaveBeenCalled();
    });

    it('counts nothing and blocks nothing when ipLockoutEnabled is off', async () => {
      const off = { ...ipRealm, ipLockoutEnabled: false } as Realm;

      await service.recordIpFailure(off, IP);
      expect(prisma.loginFailure.create).not.toHaveBeenCalled();

      // Failures of known accounts are still stored for their own lockout,
      // with the IP, but do not block it.
      await spray(10, IP, off);
      expect((await service.checkIpLocked(off, IP)).locked).toBe(false);
      expect(prisma.loginFailure.findMany).not.toHaveBeenCalled();
    });

    it('is off with brute-force protection', async () => {
      const off = { ...ipRealm, bruteForceEnabled: false } as Realm;

      await service.recordIpFailure(off, IP);
      expect(prisma.loginFailure.create).not.toHaveBeenCalled();
      expect((await service.checkIpLocked(off, IP)).locked).toBe(false);
    });

    it('ignores a missing or unknown client IP', async () => {
      await service.recordIpFailure(ipRealm, undefined);
      await service.recordIpFailure(ipRealm, 'unknown');
      expect(prisma.loginFailure.create).not.toHaveBeenCalled();
      expect((await service.checkIpLocked(ipRealm, null)).locked).toBe(false);
    });

    it('stores an unknown-username failure without an account', async () => {
      await service.recordIpFailure(ipRealm, IP);

      expect(prisma.loginFailure.create).toHaveBeenCalledWith({
        data: { realmId: ipRealm.id, userId: null, ipAddress: IP },
      });
    });
  });
});
