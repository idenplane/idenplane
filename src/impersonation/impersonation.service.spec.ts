import { lookupsBackedBy } from '../cache/cached-lookups.mock.js';
import {
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ImpersonationService } from './impersonation.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';

// ─── Fixtures ────────────────────────────────────────────

const realm = {
  id: 'realm-1',
  name: 'testrealm',
  impersonationEnabled: true,
  impersonationMaxDuration: 1800,
} as any;

const realmDisabled = { ...realm, impersonationEnabled: false };

const adminUser = {
  id: 'admin-1',
  realmId: 'realm-1',
  username: 'admin',
  enabled: true,
};

const targetUser = {
  id: 'target-1',
  realmId: 'realm-1',
  username: 'target',
  enabled: true,
};

const signingKey = {
  id: 'key-1',
  realmId: 'realm-1',
  kid: 'kid-1',
  algorithm: 'RS256',
  publicKey: '-----BEGIN PUBLIC KEY-----\nfake\n-----END PUBLIC KEY-----',
  privateKey: '-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----',
  active: true,
  createdAt: new Date(),
};

const session = {
  id: 'session-1',
  userId: 'target-1',
  expiresAt: new Date(Date.now() + 1800_000),
  createdAt: new Date(),
};

const impersonationSession = {
  id: 'imp-session-1',
  realmId: 'realm-1',
  adminUserId: 'admin-1',
  targetUserId: 'target-1',
  sessionId: 'session-1',
  active: true,
  expiresAt: new Date(Date.now() + 1800_000),
  endedAt: null,
  createdAt: new Date(),
};

// ─── Test suite ──────────────────────────────────────────

describe('ImpersonationService', () => {
  let service: ImpersonationService;
  let prisma: MockPrismaService;
  let jwkService: { signJwt: jest.Mock };
  let crypto: { generateSecret: jest.Mock; sha256: jest.Mock };
  let eventsService: {
    recordLoginEvent: jest.Mock;
    recordAdminEvent: jest.Mock;
  };

  beforeEach(() => {
    prisma = createMockPrismaService();

    jwkService = { signJwt: jest.fn().mockResolvedValue('signed-jwt') };

    crypto = {
      generateSecret: jest.fn().mockReturnValue('raw-refresh-token'),
      sha256: jest.fn().mockReturnValue('hashed-token'),
    };

    eventsService = {
      recordLoginEvent: jest.fn(),
      recordAdminEvent: jest.fn(),
    };

    service = new ImpersonationService(
      lookupsBackedBy(prisma as any) as any,
      prisma as any,
      jwkService as any,
      crypto as any,
      eventsService as any,
    );
  });

  // ─── startImpersonation ──────────────────────────────────

  it('requires a signed-in admin for every impersonation operation', async () => {
    const key = 'api-key:admin';
    await expect(
      service.startImpersonation(realm, key, 'target-1'),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.listActive(realm, key, 'target-1')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      service.endImpersonation(realm, 'imp-session-1', key),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.impersonationSession.findMany).not.toHaveBeenCalled();
    expect(prisma.impersonationSession.findUnique).not.toHaveBeenCalled();
    expect(prisma.session.create).not.toHaveBeenCalled();
  });

  describe('startImpersonation', () => {
    beforeEach(() => {
      prisma.user.findUnique
        .mockResolvedValueOnce(targetUser) // target user lookup
        .mockResolvedValueOnce(adminUser); // admin user lookup
      prisma.session.create.mockResolvedValue(session);
      (prisma as any).impersonationSession = {
        create: jest.fn().mockResolvedValue(impersonationSession),
        findUnique: jest.fn(),
        update: jest.fn(),
      };
      prisma.realmSigningKey.findFirst.mockResolvedValue(signingKey);
      prisma.refreshToken.create.mockResolvedValue({});
    });

    it('returns tokens with impersonation claims on success', async () => {
      const result = await service.startImpersonation(
        realm,
        'admin-1',
        'target-1',
        '127.0.0.1',
      );

      expect(result).toMatchObject({
        access_token: 'signed-jwt',
        token_type: 'Bearer',
        expires_in: 1800,
        refresh_token: 'raw-refresh-token',
        impersonation_session_id: 'imp-session-1',
      });

      // Access token payload should carry impersonation claims
      const [payload] = jwkService.signJwt.mock.calls[0];
      expect(payload.impersonated).toBe(true);
      expect(payload.act).toEqual({ sub: 'admin-1' });
      expect(payload.sub).toBe('target-1');

      // The session records its realm; it is issued to no client.
      const { data } = prisma.session.create.mock.calls[0][0];
      expect(data).toMatchObject({ userId: 'target-1', realmId: realm.id });
      expect(data.clientId).toBeUndefined();
    });

    it('throws ForbiddenException when impersonation is disabled on realm', async () => {
      await expect(
        service.startImpersonation(realmDisabled, 'admin-1', 'target-1'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws NotFoundException when target user does not exist', async () => {
      prisma.user.findUnique.mockReset();
      prisma.user.findUnique.mockResolvedValueOnce(null);

      await expect(
        service.startImpersonation(realm, 'admin-1', 'target-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException when target user belongs to a different realm', async () => {
      prisma.user.findUnique.mockReset();
      prisma.user.findUnique.mockResolvedValueOnce({
        ...targetUser,
        realmId: 'other-realm',
      });

      await expect(
        service.startImpersonation(realm, 'admin-1', 'target-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when target user is disabled', async () => {
      prisma.user.findUnique.mockReset();
      prisma.user.findUnique.mockResolvedValueOnce({
        ...targetUser,
        enabled: false,
      });

      await expect(
        service.startImpersonation(realm, 'admin-1', 'target-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException on self-impersonation', async () => {
      prisma.user.findUnique.mockReset();
      prisma.user.findUnique
        .mockResolvedValueOnce(adminUser) // target (same id)
        .mockResolvedValueOnce(adminUser); // admin

      await expect(
        service.startImpersonation(realm, 'admin-1', 'admin-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException when admin user does not exist', async () => {
      prisma.user.findUnique.mockReset();
      prisma.user.findUnique
        .mockResolvedValueOnce(targetUser) // target exists
        .mockResolvedValueOnce(null); // admin not found

      await expect(
        service.startImpersonation(realm, 'admin-1', 'target-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('records IMPERSONATION_START login event', async () => {
      await service.startImpersonation(
        realm,
        'admin-1',
        'target-1',
        '127.0.0.1',
      );

      expect(eventsService.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'IMPERSONATION_START',
          userId: 'target-1',
          realmId: 'realm-1',
        }),
      );
    });

    it('records admin event for audit trail', async () => {
      await service.startImpersonation(
        realm,
        'admin-1',
        'target-1',
        '127.0.0.1',
      );

      expect(eventsService.recordAdminEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          realmId: 'realm-1',
          adminUserId: 'admin-1',
          operationType: 'CREATE',
          resourceType: 'IMPERSONATION',
        }),
      );
    });

    it('stores a refresh token with the impersonation session duration', async () => {
      await service.startImpersonation(realm, 'admin-1', 'target-1');

      expect(prisma.refreshToken.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            sessionId: 'session-1',
            tokenHash: 'hashed-token',
          }),
        }),
      );
    });
  });

  describe('listActive', () => {
    it('scopes live sessions to the realm, admin and target and returns only impersonation metadata', async () => {
      prisma.impersonationSession.findMany.mockResolvedValue([
        impersonationSession,
        { ...impersonationSession, id: 'revoked', sessionId: 'gone' },
      ]);
      prisma.session.findMany.mockResolvedValue([session]);

      await expect(
        service.listActive(realm, 'admin-1', 'target-1'),
      ).resolves.toEqual([
        {
          impersonationSessionId: 'imp-session-1',
          createdAt: impersonationSession.createdAt,
          expiresAt: impersonationSession.expiresAt,
        },
      ]);
      expect(prisma.impersonationSession.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          adminUserId: 'admin-1',
          targetUserId: 'target-1',
          active: true,
          endedAt: null,
          expiresAt: { gt: expect.any(Date) },
        },
        select: { id: true, sessionId: true, createdAt: true, expiresAt: true },
        orderBy: { createdAt: 'desc' },
      });
      expect(prisma.session.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['session-1', 'gone'] },
          realmId: 'realm-1',
          userId: 'target-1',
          expiresAt: { gt: expect.any(Date) },
        },
        select: { id: true },
      });
    });

    it('does not look up OAuth sessions when the caller owns none', async () => {
      prisma.impersonationSession.findMany.mockResolvedValue([]);
      await expect(
        service.listActive(realm, 'admin-2', 'target-1'),
      ).resolves.toEqual([]);
      expect(prisma.session.findMany).not.toHaveBeenCalled();
    });
  });

  // ─── endImpersonation ────────────────────────────────────

  describe('endImpersonation', () => {
    beforeEach(() => {
      prisma.$transaction.mockImplementation(
        async (fn: (tx: MockPrismaService) => Promise<unknown>) => fn(prisma),
      );
      prisma.impersonationSession.findUnique.mockResolvedValue(
        impersonationSession,
      );
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      prisma.session.deleteMany.mockResolvedValue({ count: 1 });
    });

    it('ends an active impersonation session successfully', async () => {
      await service.endImpersonation(
        realm,
        'imp-session-1',
        'admin-1',
        '127.0.0.1',
      );

      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { sessionId: 'session-1' },
          data: { revoked: true },
        }),
      );

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.session.deleteMany).toHaveBeenCalledWith({
        where: { id: session.id, realmId: realm.id, userId: targetUser.id },
      });
      expect(prisma.impersonationSession.update).toHaveBeenCalledWith({
        where: {
          id: 'imp-session-1',
          realmId: realm.id,
          adminUserId: 'admin-1',
        },
        data: { active: false, endedAt: expect.any(Date) },
      });
    });

    it('can end a session after OAuth cleanup or disabling new impersonations', async () => {
      prisma.session.deleteMany.mockResolvedValue({ count: 0 });
      await service.endImpersonation(realmDisabled, 'imp-session-1', 'admin-1');
      expect(prisma.impersonationSession.update).toHaveBeenCalledTimes(1);
    });

    it('does not report or audit success when deleting the OAuth session fails', async () => {
      prisma.session.deleteMany.mockRejectedValue(new Error('database error'));
      await expect(
        service.endImpersonation(realm, 'imp-session-1', 'admin-1'),
      ).rejects.toThrow('database error');
      expect(prisma.impersonationSession.update).not.toHaveBeenCalled();
      expect(eventsService.recordLoginEvent).not.toHaveBeenCalled();
      expect(eventsService.recordAdminEvent).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when impersonation session does not exist', async () => {
      prisma.impersonationSession.findUnique.mockResolvedValue(null);

      await expect(
        service.endImpersonation(realm, 'imp-session-1', 'admin-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException when session belongs to a different realm', async () => {
      prisma.impersonationSession.findUnique.mockResolvedValue({
        ...impersonationSession,
        realmId: 'other-realm',
      });

      await expect(
        service.endImpersonation(realm, 'imp-session-1', 'admin-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws ForbiddenException when a different admin tries to end the session', async () => {
      await expect(
        service.endImpersonation(realm, 'imp-session-1', 'other-admin'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('returns successfully and does nothing when session is already ended', async () => {
      prisma.impersonationSession.findUnique.mockResolvedValue({
        ...impersonationSession,
        active: false,
      });

      await expect(
        service.endImpersonation(realm, 'imp-session-1', 'admin-1'),
      ).resolves.toBeUndefined();
    });

    it('records IMPERSONATION_END login event', async () => {
      await service.endImpersonation(
        realm,
        'imp-session-1',
        'admin-1',
        '127.0.0.1',
      );

      expect(eventsService.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'IMPERSONATION_END',
          userId: 'target-1',
          realmId: 'realm-1',
        }),
      );
    });

    it('records admin event on end', async () => {
      await service.endImpersonation(
        realm,
        'imp-session-1',
        'admin-1',
        '127.0.0.1',
      );

      expect(eventsService.recordAdminEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          realmId: 'realm-1',
          adminUserId: 'admin-1',
          operationType: 'DELETE',
          resourceType: 'IMPERSONATION',
        }),
      );
    });
  });
});
