import { BruteForceController } from './brute-force.controller.js';
import type { Realm } from '@prisma/client';

describe('BruteForceController', () => {
  let controller: BruteForceController;
  let bruteForceService: {
    getLockedUsers: jest.Mock;
    unlockUser: jest.Mock;
    getBlockedIps: jest.Mock;
    unblockIp: jest.Mock;
  };
  let stepUpService: {
    getSessionAcr: jest.Mock;
    satisfiesAcr: jest.Mock;
  };
  let loginService: {
    validateLoginSession: jest.Mock;
  };
  let crypto: {
    sha256: jest.Mock;
  };
  let prisma: {
    loginSession: {
      findUnique: jest.Mock;
    };
  };

  const realm = { id: 'realm-1', name: 'test-realm' } as Realm;

  beforeEach(() => {
    bruteForceService = {
      getLockedUsers: jest.fn(),
      unlockUser: jest.fn(),
      getBlockedIps: jest.fn(),
      unblockIp: jest.fn().mockResolvedValue(true),
    };
    stepUpService = {
      getSessionAcr: jest.fn().mockResolvedValue('urn:idenplane:acr:mfa'),
      satisfiesAcr: jest.fn().mockReturnValue(true),
    };
    loginService = {
      validateLoginSession: jest.fn().mockResolvedValue({ id: 'admin-1' }),
    };
    crypto = {
      sha256: jest.fn().mockReturnValue('hashed-session-token'),
    };
    prisma = {
      loginSession: {
        findUnique: jest.fn().mockResolvedValue({ id: 'session-1' }),
      },
    };
    controller = new BruteForceController(
      bruteForceService as any,
      stepUpService as any,
      loginService as any,
      crypto as any,
      prisma as any,
    );
  });

  describe('getLockedUsers', () => {
    it('should call service.getLockedUsers with realm id and return its result', async () => {
      const lockedUsers = [
        { userId: 'user-1', username: 'locked-user', failures: 5 },
      ];
      bruteForceService.getLockedUsers.mockResolvedValue(lockedUsers);

      await expect(controller.getLockedUsers(realm)).resolves.toEqual(
        lockedUsers,
      );

      expect(bruteForceService.getLockedUsers).toHaveBeenCalledWith('realm-1');
    });
  });

  describe('unlockUser', () => {
    it('should call service.unlockUser with realmId and userId', async () => {
      bruteForceService.unlockUser.mockResolvedValue(undefined);
      const realm = { id: 'realm-1', name: 'test' } as any;

      // Provide a request with adminUser (non-api-key) and IDENPLANE_SESSION cookie
      const req = {
        adminUser: { userId: 'admin-1' },
        cookies: { IDENPLANE_SESSION: 'valid-session-token' },
      } as any;

      await controller.unlockUser(realm, 'user-1', req);

      expect(bruteForceService.unlockUser).toHaveBeenCalledWith(
        'realm-1',
        'user-1',
      );
    });
  });

  describe('blocked IPs', () => {
    const recentMfaAdmin = {
      adminUser: {
        userId: 'admin-1',
        acr: 'urn:idenplane:acr:mfa',
        authTime: Math.floor(Date.now() / 1000),
      },
      cookies: {},
    } as any;

    it('lists the blocked IPs of the realm', async () => {
      const blocked = [
        { ipAddress: '203.0.113.7', lockedUntil: new Date('2026-12-01') },
      ];
      bruteForceService.getBlockedIps.mockResolvedValue(blocked);

      await expect(controller.getBlockedIps(realm)).resolves.toEqual(blocked);
      expect(bruteForceService.getBlockedIps).toHaveBeenCalledWith(realm);
    });

    it('unblocks an IP for an admin with a recent second factor', async () => {
      await expect(
        controller.unblockIp(realm, '2001:db8::7', recentMfaAdmin),
      ).resolves.toEqual({ message: 'IP unblocked' });
      expect(bruteForceService.unblockIp).toHaveBeenCalledWith(
        realm,
        '2001:db8::7',
      );
    });

    it('says so when the IP was not blocked', async () => {
      bruteForceService.unblockIp.mockResolvedValue(false);
      await expect(
        controller.unblockIp(realm, '203.0.113.7', recentMfaAdmin),
      ).resolves.toEqual({ message: 'IP was not blocked' });
    });

    it('refuses something that is not an IP address', async () => {
      await expect(
        controller.unblockIp(realm, 'not-an-ip', recentMfaAdmin),
      ).rejects.toThrow('Not an IP address');
      expect(bruteForceService.unblockIp).not.toHaveBeenCalled();
    });

    it('refuses the admin API key, as for unlocking a user', async () => {
      await expect(
        controller.unblockIp(realm, '203.0.113.7', {
          adminUser: { userId: 'api-key:admin' },
        } as any),
      ).rejects.toThrow(/API key authentication is not permitted/);
      expect(bruteForceService.unblockIp).not.toHaveBeenCalled();
    });

    it('refuses without a second factor', async () => {
      stepUpService.satisfiesAcr.mockReturnValue(false);
      await expect(
        controller.unblockIp(realm, '203.0.113.7', {
          adminUser: { userId: 'admin-1' },
          cookies: { IDENPLANE_SESSION: 'valid-session-token' },
        } as any),
      ).rejects.toThrow(/MFA step-up is required/);
      expect(bruteForceService.unblockIp).not.toHaveBeenCalled();
    });
  });
});
