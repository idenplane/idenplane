import {
  BadGatewayException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { LdapOperationError } from '../user-federation/ldap.client.js';
import { UsersService } from './users.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';

describe('UsersService', () => {
  let revokeConsent: jest.Mock;
  let sessionsService: { revokeAllUserSessions: jest.Mock };
  let service: UsersService;
  let prisma: MockPrismaService;
  let cryptoService: {
    hashPassword: jest.Mock;
    verifyPassword: jest.Mock;
    generateSecret: jest.Mock;
    sha256: jest.Mock;
  };
  let verificationService: {
    createEmailToken: jest.Mock;
    validateToken: jest.Mock;
  };
  let emailService: { isConfigured: jest.Mock; sendEmail: jest.Mock };
  let configService: { get: jest.Mock };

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

  const mockUser = {
    id: 'user-1',
    realmId: 'realm-1',
    username: 'testuser',
    email: 'test@example.com',
    emailVerified: false,
    firstName: 'Test',
    lastName: 'User',
    enabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    // Both forms are in use: a callback, and an array of queued operations.
    prisma.$transaction.mockImplementation(async (write) =>
      typeof write === 'function' ? write(prisma) : Promise.all(write),
    );
    cryptoService = {
      hashPassword: jest.fn(),
      verifyPassword: jest.fn(),
      generateSecret: jest.fn(),
      sha256: jest.fn(),
    };
    verificationService = {
      createEmailToken: jest.fn().mockResolvedValue('raw-token'),
      validateToken: jest.fn(),
    };
    emailService = {
      isConfigured: jest.fn().mockResolvedValue(false),
      sendEmail: jest.fn().mockResolvedValue(undefined),
    };
    configService = {
      get: jest.fn().mockReturnValue('http://localhost:3000'),
    };
    const passwordPolicyService = {
      validate: jest.fn().mockReturnValue({ valid: true, errors: [] }),
      checkHistory: jest.fn().mockResolvedValue(false),
      recordHistory: jest.fn().mockResolvedValue(undefined),
      isExpired: jest.fn().mockReturnValue(false),
    };
    const themeEmailService = {
      getSubject: jest.fn().mockReturnValue('Verify Your Email — Idenplane'),
      renderEmail: jest.fn().mockReturnValue('<html>verify</html>'),
    };
    const bruteForceService = {
      resetFailures: jest.fn().mockResolvedValue(undefined),
    };
    sessionsService = { revokeAllUserSessions: jest.fn() };
    revokeConsent = jest.fn();
    service = new UsersService(
      prisma as any,
      cryptoService as any,
      verificationService as any,
      emailService as any,
      configService as any,
      passwordPolicyService as any,
      themeEmailService as any,
      bruteForceService as any,
      { revokeConsent } as any,
      sessionsService as any,
    );
  });

  it('clears history-only refusals for a single client or all clients, counting only grants', async () => {
    prisma.user.findFirst.mockResolvedValue(mockUser);
    prisma.client.findFirst.mockResolvedValue({ id: 'app' });
    prisma.userConsent.findUnique.mockResolvedValue(null);
    expect(
      await service.revokeUserConsents(mockRealm, mockUser.id, 'app'),
    ).toEqual({ revoked: 0 });
    expect(revokeConsent).toHaveBeenCalledWith(
      mockRealm.id,
      mockUser.id,
      'app',
    );
    revokeConsent.mockClear();
    prisma.userConsent.findMany.mockResolvedValue([{ clientId: 'granted' }]);
    prisma.userConsentHistory.groupBy.mockResolvedValue([
      { clientId: 'granted' },
      { clientId: 'refused' },
    ]);
    expect(await service.revokeUserConsents(mockRealm, mockUser.id)).toEqual({
      revoked: 1,
    });
    expect(revokeConsent.mock.calls).toEqual([
      [mockRealm.id, mockUser.id, 'granted'],
      [mockRealm.id, mockUser.id, 'refused'],
    ]);
  });

  describe('create', () => {
    it('marks an initial password as temporary when requested', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      cryptoService.hashPassword.mockResolvedValue('hashed-temporary');
      prisma.user.create.mockResolvedValue(mockUser);

      await service.create(mockRealm, {
        username: 'testuser',
        password: 'Temporary123!',
        temporary: true,
      });

      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            passwordHash: 'hashed-temporary',
            passwordChangeRequired: true,
          }),
        }),
      );
    });

    it('should create a user without a password', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue(mockUser);

      const result = await service.create(mockRealm, {
        username: 'testuser',
        email: 'test@example.com',
      });

      expect(result).toEqual(mockUser);
      expect(cryptoService.hashPassword).not.toHaveBeenCalled();
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            realmId: 'realm-1',
            username: 'testuser',
            email: 'test@example.com',
            passwordHash: undefined,
          }),
        }),
      );
    });

    it('refuses a language the realm does not offer', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(
        service.create(
          {
            ...mockRealm,
            defaultLocale: 'de',
            supportedLocales: ['de'],
          } as Realm,
          { username: 'testuser', locale: 'en' },
        ),
      ).rejects.toThrow("locale 'en' is not one of the realm's languages (de)");
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('should create a user with a hashed password', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      cryptoService.hashPassword.mockResolvedValue('hashed-password');
      prisma.user.create.mockResolvedValue(mockUser);

      await service.create(mockRealm, {
        username: 'testuser',
        password: 'secret123',
      });

      expect(cryptoService.hashPassword).toHaveBeenCalledWith('secret123');
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            passwordHash: 'hashed-password',
          }),
        }),
      );
    });

    it('should throw ConflictException when username already exists', async () => {
      prisma.user.findUnique.mockResolvedValue(mockUser);

      await expect(
        service.create(mockRealm, { username: 'testuser' }),
      ).rejects.toThrow(ConflictException);
    });

    it('refuses to create an account with a differently cased address', async () => {
      prisma.user.findUnique.mockResolvedValueOnce(null);
      prisma.user.findFirst.mockResolvedValueOnce(mockUser);
      await expect(
        service.create(mockRealm, {
          username: 'newuser',
          email: 'TEST@example.com',
        }),
      ).rejects.toThrow(ConflictException);
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: mockRealm.id,
          email: { equals: 'TEST@example.com', mode: 'insensitive' },
        },
      });
    });

    it('refuses an email edit that would collide with another account', async () => {
      prisma.user.findFirst
        .mockResolvedValueOnce(mockUser)
        .mockResolvedValueOnce({ id: 'other' });
      await expect(
        service.update(mockRealm, mockUser.id, { email: 'OTHER@example.com' }),
      ).rejects.toThrow(ConflictException);
      expect(prisma.user.findFirst).toHaveBeenLastCalledWith({
        where: {
          realmId: mockRealm.id,
          id: { not: mockUser.id },
          email: { equals: 'OTHER@example.com', mode: 'insensitive' },
        },
      });
    });
  });

  describe('findAll', () => {
    it('should return paginated users and total count', async () => {
      const users = [mockUser];
      prisma.user.findMany.mockResolvedValue(users);
      prisma.user.count.mockResolvedValue(1);

      const result = await service.findAll(mockRealm, 0, 10);

      expect(result).toEqual({ users, total: 1 });
      expect(prisma.user.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        select: expect.any(Object),
        skip: 0,
        take: 10,
        orderBy: { createdAt: 'asc' },
      });
      expect(prisma.user.count).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
      });
    });

    it('should return empty array when no users exist', async () => {
      prisma.user.findMany.mockResolvedValue([]);
      prisma.user.count.mockResolvedValue(0);

      const result = await service.findAll(mockRealm, 0, 10);

      expect(result).toEqual({ users: [], total: 0 });
    });

    describe('filters', () => {
      beforeEach(() => {
        prisma.user.findMany.mockResolvedValue([]);
        prisma.user.count.mockResolvedValue(0);
      });
      const where = () => prisma.user.findMany.mock.calls[0][0].where;

      it('keeps the default search a case-insensitive substring', async () => {
        await service.findAll(mockRealm, 0, 10, { search: 'ali' });
        expect(where()).toEqual({
          realmId: 'realm-1',
          OR: [
            { username: { contains: 'ali', mode: 'insensitive' } },
            { email: { contains: 'ali', mode: 'insensitive' } },
            { firstName: { contains: 'ali', mode: 'insensitive' } },
            { lastName: { contains: 'ali', mode: 'insensitive' } },
          ],
        });
      });

      it('matches whole values with exact', async () => {
        await service.findAll(mockRealm, 0, 10, {
          username: 'alice',
          exact: true,
        });
        expect(where().AND).toEqual([
          { username: { equals: 'alice', mode: 'insensitive' } },
        ]);
      });

      it('filters on custom attributes of the realm (q)', async () => {
        await service.findAll(mockRealm, 0, 10, {
          q: 'department:sales team:"Platform Ops"',
        });
        expect(where().AND).toEqual([
          {
            attributes: {
              some: {
                attribute: { realmId: 'realm-1', name: 'department' },
                value: { contains: 'sales', mode: 'insensitive' },
              },
            },
          },
          {
            attributes: {
              some: {
                attribute: { realmId: 'realm-1', name: 'team' },
                value: { contains: 'Platform Ops', mode: 'insensitive' },
              },
            },
          },
        ]);
      });

      it('filters on direct group membership, by id or name', async () => {
        prisma.group.findFirst.mockResolvedValue({ id: 'g-1' });
        await service.findAll(mockRealm, 0, 10, { group: 'staff' });
        expect(prisma.group.findFirst).toHaveBeenCalledWith({
          where: {
            realmId: 'realm-1',
            OR: [{ id: 'staff' }, { name: 'staff' }],
          },
          select: { id: true },
        });
        expect(where().AND).toEqual([
          { userGroups: { some: { groupId: 'g-1' } } },
        ]);
      });

      it('matches no one for an unknown group or role, without a query', async () => {
        prisma.group.findFirst.mockResolvedValue(null);
        expect(
          await service.findAll(mockRealm, 0, 10, { group: 'nope' }),
        ).toEqual({ users: [], total: 0 });
        prisma.role.findFirst.mockResolvedValue(null);
        expect(
          await service.findAll(mockRealm, 0, 10, { role: 'nope' }),
        ).toEqual({ users: [], total: 0 });
        expect(prisma.user.findMany).not.toHaveBeenCalled();
      });

      it('finds role holders through composites, groups and subgroups', async () => {
        prisma.role.findFirst.mockResolvedValue({ id: 'viewer' });
        // manager contains viewer.
        prisma.roleComposite.findMany.mockImplementation(({ where: w }: any) =>
          Promise.resolve(
            w.childRoleId.in.includes('viewer')
              ? [{ parentRoleId: 'manager' }]
              : [],
          ),
        );
        prisma.groupRole.findMany.mockResolvedValue([{ groupId: 'g-top' }]);
        prisma.group.findMany
          .mockResolvedValueOnce([{ id: 'g-sub' }])
          .mockResolvedValueOnce([]);

        await service.findAll(mockRealm, 0, 10, { role: 'viewer' });

        expect(prisma.role.findFirst).toHaveBeenCalledWith({
          where: { realmId: 'realm-1', clientId: null, name: 'viewer' },
          select: { id: true },
        });
        expect(where().AND).toEqual([
          {
            OR: [
              {
                userRoles: { some: { roleId: { in: ['viewer', 'manager'] } } },
              },
              {
                userGroups: {
                  some: { groupId: { in: ['g-top', 'g-sub'] } },
                },
              },
            ],
          },
        ]);
      });

      it('finds holders of a client role', async () => {
        prisma.client.findFirst.mockResolvedValueOnce({ id: 'client-db-1' });
        prisma.role.findFirst.mockResolvedValue({ id: 'read' });
        prisma.groupRole.findMany.mockResolvedValue([]);

        await service.findAll(mockRealm, 0, 10, {
          role: 'invoice:read',
          roleClient: 'billing',
        });

        expect(prisma.role.findFirst).toHaveBeenCalledWith({
          where: {
            realmId: 'realm-1',
            clientId: 'client-db-1',
            name: 'invoice:read',
          },
          select: { id: true },
        });
        expect(where().AND).toEqual([
          { OR: [{ userRoles: { some: { roleId: { in: ['read'] } } } }] },
        ]);
      });
    });
  });

  describe('findRoleUsers', () => {
    it('pages direct holders with the same projection and count as the user list', async () => {
      prisma.role.findFirst.mockResolvedValue({ id: 'role-1' });
      prisma.user.findMany.mockResolvedValue([mockUser]);
      prisma.user.count.mockResolvedValue(3);

      await expect(
        service.findRoleUsers(mockRealm, 'viewer', 1, 1, false),
      ).resolves.toEqual({ users: [mockUser], total: 3 });
      const where = {
        realmId: mockRealm.id,
        userRoles: { some: { roleId: 'role-1' } },
      };
      expect(prisma.role.findFirst).toHaveBeenCalledWith({
        where: { realmId: mockRealm.id, clientId: null, name: 'viewer' },
        select: { id: true },
      });
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where,
          skip: 1,
          take: 1,
          select: expect.objectContaining({ username: true }),
        }),
      );
      expect(prisma.user.count).toHaveBeenCalledWith({ where });
      expect(prisma.groupRole.findMany).not.toHaveBeenCalled();
    });

    it('returns 404 for an unknown role', async () => {
      prisma.role.findFirst.mockResolvedValue(null);
      await expect(
        service.findRoleUsers(mockRealm, 'missing', 0, 20, false),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('findById', () => {
    it('should return the user when found', async () => {
      prisma.user.findFirst.mockResolvedValue(mockUser);

      const result = await service.findById(mockRealm, 'user-1');

      expect(result).toEqual({ ...mockUser, passwordChangeRequired: false });
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: { id: 'user-1', realmId: 'realm-1' },
        select: expect.any(Object),
      });
    });

    it('should throw NotFoundException when user does not exist', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(service.findById(mockRealm, 'nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('ends every session when the user is disabled, and only then', async () => {
      prisma.user.findFirst.mockResolvedValue({ ...mockUser, enabled: true });
      prisma.user.update.mockResolvedValue({ ...mockUser, enabled: false });
      await service.update(mockRealm, 'user-1', { enabled: false });
      expect(sessionsService.revokeAllUserSessions).toHaveBeenCalledWith(
        mockRealm,
        'user-1',
      );

      sessionsService.revokeAllUserSessions.mockClear();
      prisma.user.findFirst.mockResolvedValue({ ...mockUser, enabled: true });
      await service.update(mockRealm, 'user-1', { firstName: 'X' });
      await service.update(mockRealm, 'user-1', { enabled: true });
      expect(sessionsService.revokeAllUserSessions).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      'clears directory enablement ownership on an explicit enabled=%s update',
      async (enabled) => {
        prisma.user.findFirst.mockResolvedValue({
          ...mockUser,
          enabled: false,
          federationDisabled: true,
        });
        prisma.user.update.mockResolvedValue({
          ...mockUser,
          enabled,
          federationDisabled: null,
        });
        await service.update(mockRealm, 'user-1', { enabled });
        expect(prisma.user.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              enabled,
              federationDisabled: null,
            }),
          }),
        );
      },
    );

    it('should update and return the user', async () => {
      prisma.user.findFirst.mockResolvedValue(mockUser);
      const updatedUser = { ...mockUser, firstName: 'Updated' };
      prisma.user.update.mockResolvedValue(updatedUser);

      const result = await service.update(mockRealm, 'user-1', {
        firstName: 'Updated',
      });

      expect(result).toEqual(updatedUser);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: {
          email: undefined,
          firstName: 'Updated',
          lastName: undefined,
          enabled: undefined,
          emailVerified: undefined,
        },
        select: expect.any(Object),
      });
    });

    it("sets the user's language, and clears it with an empty string", async () => {
      prisma.user.findFirst.mockResolvedValue(mockUser);
      prisma.user.update.mockResolvedValue(mockUser);

      await service.update(mockRealm, 'user-1', { locale: 'ar' });
      expect(prisma.user.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ locale: 'ar' }),
        }),
      );

      await service.update(mockRealm, 'user-1', { locale: '' });
      expect(prisma.user.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ locale: null }),
        }),
      );
    });

    it('refuses a language the realm does not offer, but keeps a saved one sent back', async () => {
      const narrowed = {
        ...mockRealm,
        defaultLocale: 'en',
        supportedLocales: ['en', 'fr'],
      } as Realm;
      prisma.user.findFirst.mockResolvedValue({ ...mockUser, locale: 'de' });
      prisma.user.update.mockResolvedValue(mockUser);

      await expect(
        service.update(narrowed, 'user-1', { locale: 'ar' }),
      ).rejects.toThrow(
        "locale 'ar' is not one of the realm's languages (en, fr)",
      );
      expect(prisma.user.update).not.toHaveBeenCalled();

      // Saved before the realm narrowed its languages: still readable, and
      // the form may send it back unchanged.
      await service.update(narrowed, 'user-1', {
        locale: 'de',
        firstName: 'X',
      });
      await service.update(narrowed, 'user-1', { locale: 'fr' });
      expect(prisma.user.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ locale: 'fr' }),
        }),
      );
    });

    it('should throw NotFoundException when user does not exist', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.update(mockRealm, 'nonexistent', { firstName: 'X' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('remove', () => {
    it('should delete the user', async () => {
      prisma.user.findFirst.mockResolvedValue(mockUser);
      prisma.user.delete.mockResolvedValue(mockUser);

      await service.remove(mockRealm, 'user-1');

      expect(prisma.user.delete).toHaveBeenCalledWith({
        where: { id: 'user-1' },
      });
    });

    it('signs the user out everywhere before deleting them, so their apps are told', async () => {
      prisma.user.findFirst.mockResolvedValue(mockUser);
      prisma.user.delete.mockResolvedValue(mockUser);

      await service.remove(mockRealm, 'user-1');

      expect(sessionsService.revokeAllUserSessions).toHaveBeenCalledWith(
        mockRealm,
        'user-1',
      );
      expect(
        sessionsService.revokeAllUserSessions.mock.invocationCallOrder[0],
      ).toBeLessThan(prisma.user.delete.mock.invocationCallOrder[0]);
    });

    it('should throw NotFoundException when user does not exist', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(service.remove(mockRealm, 'nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  it('revokes an offline token and closes its session grace windows in one transaction', async () => {
    prisma.user.findFirst.mockResolvedValue(mockUser);
    prisma.refreshToken.findFirst.mockResolvedValue({
      id: 'rt-2',
      sessionId: 'session-1',
    });

    await service.revokeOfflineSession(mockRealm, mockUser.id, 'rt-2');

    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { sessionId: 'session-1', rotatedAt: { not: null } },
      data: { rotatedAt: null },
    });
    expect(prisma.refreshToken.update).toHaveBeenCalledWith({
      where: { id: 'rt-2' },
      data: { revoked: true, rotatedAt: null },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  describe('setPassword', () => {
    it('requires a change when an admin sets a temporary password', async () => {
      prisma.user.findFirst.mockResolvedValue(mockUser);
      cryptoService.hashPassword.mockResolvedValue('new-hashed-password');

      await service.setPassword(mockRealm, 'user-1', 'newpassword', true);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: expect.objectContaining({ passwordChangeRequired: true }),
      });
    });

    it('should hash and set the password for an existing user', async () => {
      prisma.user.findFirst.mockResolvedValue(mockUser);
      cryptoService.hashPassword.mockResolvedValue('new-hashed-password');
      prisma.user.update.mockResolvedValue({});

      await service.setPassword(mockRealm, 'user-1', 'newpassword');

      expect(cryptoService.hashPassword).toHaveBeenCalledWith('newpassword');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: {
          passwordHash: 'new-hashed-password',
          passwordChangedAt: expect.any(Date),
          passwordChangeRequired: null,
        },
      });
    });

    it("ends the user's sessions, offline ones included, after the new password is stored", async () => {
      prisma.user.findFirst.mockResolvedValue(mockUser);
      cryptoService.hashPassword.mockResolvedValue('new-hashed-password');
      prisma.user.update.mockResolvedValue({});

      await service.setPassword(mockRealm, 'user-1', 'newpassword');

      expect(sessionsService.revokeAllUserSessions).toHaveBeenCalledWith(
        mockRealm,
        'user-1',
      );
      expect(
        sessionsService.revokeAllUserSessions.mock.invocationCallOrder[0],
      ).toBeGreaterThan(prisma.user.update.mock.invocationCallOrder[0]);
    });

    it('should throw NotFoundException when user does not exist', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.setPassword(mockRealm, 'nonexistent', 'password'),
      ).rejects.toThrow(NotFoundException);
      expect(sessionsService.revokeAllUserSessions).not.toHaveBeenCalled();
    });
  });
});

describe('UsersService with a WRITABLE LDAP provider', () => {
  const realm = {
    id: 'realm-1',
    name: 'acme',
    passwordHistoryCount: 5,
  } as Realm;
  const user = {
    id: 'user-1',
    realmId: 'realm-1',
    username: 'alice',
    email: 'alice@example.test',
    emailVerified: true,
    firstName: 'Alice',
    lastName: 'Old',
    enabled: true,
  };
  const ref = {
    id: 'user-1',
    username: 'alice',
    federationLink: 'fed-1',
    federationExternalId: 'uuid-alice',
  };
  let prisma: MockPrismaService;
  let ldapWrite: {
    writableProvider: jest.Mock;
    writeProfile: jest.Mock;
    writePassword: jest.Mock;
    createEntry: jest.Mock;
    deleteEntry: jest.Mock;
  };
  let crypto: { hashPassword: jest.Mock };
  let sessions: { revokeAllUserSessions: jest.Mock };
  let policy: {
    validate: jest.Mock;
    checkHistory: jest.Mock;
    recordHistory: jest.Mock;
  };
  let service: UsersService;

  beforeEach(() => {
    prisma = createMockPrismaService();
    prisma.user.findFirst.mockResolvedValue(user);
    prisma.user.findUnique.mockResolvedValue(ref);
    prisma.user.update.mockResolvedValue(user);
    ldapWrite = {
      writableProvider: jest.fn().mockResolvedValue({ id: 'fed-1' }),
      writeProfile: jest.fn().mockResolvedValue(true),
      writePassword: jest.fn().mockResolvedValue(true),
      createEntry: jest.fn().mockResolvedValue(null),
      deleteEntry: jest.fn().mockResolvedValue(false),
    };
    crypto = { hashPassword: jest.fn() };
    sessions = { revokeAllUserSessions: jest.fn() };
    policy = {
      validate: jest.fn().mockReturnValue({ valid: true, errors: [] }),
      checkHistory: jest.fn().mockResolvedValue(false),
      recordHistory: jest.fn(),
    };
    service = new UsersService(
      prisma as any,
      crypto as any,
      {} as any,
      {} as any,
      {} as any,
      policy as any,
      {} as any,
      { resetFailures: jest.fn() } as any,
      {} as any,
      sessions as any,
      undefined,
      ldapWrite as any,
    );
  });

  it('writes the changed profile fields to LDAP before saving them', async () => {
    await service.update(realm, 'user-1', {
      firstName: 'Alice',
      lastName: 'Smith',
      email: '',
    });
    expect(ldapWrite.writeProfile).toHaveBeenCalledWith(ref, {
      fields: { lastName: 'Smith', email: null },
    });
    expect(ldapWrite.writeProfile.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.user.update.mock.invocationCallOrder[0],
    );
  });

  it('saves nothing when LDAP refuses the profile change (502)', async () => {
    ldapWrite.writeProfile.mockRejectedValue(
      new LdapOperationError('write', 'insufficient access rights'),
    );
    await expect(
      service.update(realm, 'user-1', { lastName: 'Smith' }),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('sets the password in LDAP only, never as a local hash', async () => {
    await service.setPassword(realm, 'user-1', 'N3w-password');
    expect(policy.validate).toHaveBeenCalled();
    expect(ldapWrite.writePassword).toHaveBeenCalledWith(ref, 'N3w-password');
    expect(crypto.hashPassword).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(policy.recordHistory).not.toHaveBeenCalled();
    expect(sessions.revokeAllUserSessions).toHaveBeenCalledWith(
      realm,
      'user-1',
    );
  });

  it('refuses to set a directory password as temporary', async () => {
    await expect(
      service.setPassword(realm, 'user-1', 'N3w-password', true),
    ).rejects.toThrow(
      'Temporary passwords are available only for local accounts',
    );
    expect(ldapWrite.writePassword).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('changes nothing when LDAP refuses the password', async () => {
    ldapWrite.writePassword.mockRejectedValue(
      new LdapOperationError('write', 'constraint violation (LDAP result 19)'),
    );
    await expect(
      service.setPassword(realm, 'user-1', 'N3w-password'),
    ).rejects.toThrow(/LDAP write failed: constraint violation/);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  describe('sync registrations', () => {
    const undo = jest.fn().mockResolvedValue(undefined);
    const dto = {
      username: 'nina',
      firstName: 'Nina',
      lastName: 'North',
      password: 'N1na-password',
    };

    beforeEach(() => {
      prisma.user.findUnique.mockResolvedValue(null);
      crypto.hashPassword.mockResolvedValue('hash');
      undo.mockClear();
    });

    it('creates the LDAP entry first and links the user to it, with no local password', async () => {
      ldapWrite.createEntry.mockResolvedValue({
        federationId: 'fed-1',
        externalId: 'uuid-nina',
        dn: 'uid=nina,ou=people',
        undo,
      });
      prisma.user.create.mockResolvedValue({ ...user, id: 'user-2' });
      await service.create(realm, dto as never);
      expect(ldapWrite.createEntry).toHaveBeenCalledWith(
        'realm-1',
        {
          username: 'nina',
          email: undefined,
          firstName: 'Nina',
          lastName: 'North',
        },
        'N1na-password',
        undefined,
      );
      expect(prisma.user.create.mock.calls[0][0].data).toMatchObject({
        username: 'nina',
        passwordHash: undefined,
        federationLink: 'fed-1',
        federationExternalId: 'uuid-nina',
      });
      expect(policy.recordHistory).not.toHaveBeenCalled();
    });

    it('deletes the new entry when the local user cannot be created', async () => {
      ldapWrite.createEntry.mockResolvedValue({
        federationId: 'fed-1',
        externalId: 'uuid-nina',
        dn: 'uid=nina,ou=people',
        undo,
      });
      prisma.user.create.mockRejectedValue(new Error('db down'));
      await expect(service.create(realm, dto as never)).rejects.toThrow(
        'db down',
      );
      expect(undo).toHaveBeenCalled();
    });

    it('creates no user when LDAP refuses (409 for a taken name)', async () => {
      ldapWrite.createEntry.mockRejectedValue(
        new LdapOperationError('write', 'entry already exists', 68),
      );
      await expect(service.create(realm, dto as never)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('deletes the LDAP entry before the user, and keeps the user when LDAP refuses', async () => {
      prisma.user.findUnique.mockResolvedValue(ref);
      await service.remove(realm, 'user-1');
      expect(ldapWrite.deleteEntry).toHaveBeenCalledWith(ref);
      expect(ldapWrite.deleteEntry.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.user.delete.mock.invocationCallOrder[0],
      );

      prisma.user.delete.mockClear();
      ldapWrite.deleteEntry.mockRejectedValue(
        new LdapOperationError('write', 'insufficient access rights'),
      );
      await expect(service.remove(realm, 'user-1')).rejects.toBeInstanceOf(
        BadGatewayException,
      );
      expect(prisma.user.delete).not.toHaveBeenCalled();
    });
  });

  it('keeps a read-only provider’s users as before (local hash)', async () => {
    ldapWrite.writableProvider.mockResolvedValue(null);
    crypto.hashPassword.mockResolvedValue('hash');
    await service.setPassword(realm, 'user-1', 'N3w-password');
    expect(ldapWrite.writePassword).not.toHaveBeenCalled();
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: {
        passwordHash: 'hash',
        passwordChangedAt: expect.any(Date),
        passwordChangeRequired: null,
      },
    });
  });
});
