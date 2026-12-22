import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { RolesService } from './roles.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';

describe('RolesService', () => {
  let service: RolesService;
  let prisma: MockPrismaService;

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

  const mockRole = {
    id: 'role-1',
    realmId: 'realm-1',
    clientId: null,
    name: 'admin',
    description: 'Administrator role',
    createdAt: new Date(),
  };

  const mockClient = {
    id: 'client-uuid-1',
    realmId: 'realm-1',
    clientId: 'my-app',
  };

  const mockClientsService = {
    findByClientId: jest.fn().mockResolvedValue(mockClient),
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    mockClientsService.findByClientId.mockReset();
    mockClientsService.findByClientId.mockResolvedValue(mockClient);
    service = new RolesService(prisma as any, mockClientsService as any);
  });

  // ─── Realm Roles ────────────────────────────────────────

  describe('createRealmRole', () => {
    it('persists an explicit MFA requirement and allows turning it off', async () => {
      prisma.role.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(mockRole);
      await service.createRealmRole(mockRealm, 'admin', undefined, true);
      expect(prisma.role.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ name: 'admin', requireMfa: true }),
      });
      await service.updateRealmRole(mockRealm, 'admin', { requireMfa: false });
      expect(prisma.role.update).toHaveBeenCalledWith({
        where: { id: mockRole.id },
        data: { requireMfa: false },
      });
    });

    it('should create a realm role', async () => {
      prisma.role.findFirst.mockResolvedValue(null);
      prisma.role.create.mockResolvedValue(mockRole);

      const result = await service.createRealmRole(
        mockRealm,
        'admin',
        'Administrator role',
      );

      expect(result).toEqual(mockRole);
      expect(prisma.role.create).toHaveBeenCalledWith({
        data: {
          realmId: 'realm-1',
          name: 'admin',
          description: 'Administrator role',
        },
      });
    });

    it('should create a realm role without a description', async () => {
      prisma.role.findFirst.mockResolvedValue(null);
      prisma.role.create.mockResolvedValue({
        ...mockRole,
        description: undefined,
      });

      await service.createRealmRole(mockRealm, 'viewer');

      expect(prisma.role.create).toHaveBeenCalledWith({
        data: {
          realmId: 'realm-1',
          name: 'viewer',
          description: undefined,
        },
      });
    });

    it('should throw ConflictException when role already exists', async () => {
      prisma.role.findFirst.mockResolvedValue(mockRole);

      await expect(service.createRealmRole(mockRealm, 'admin')).rejects.toThrow(
        ConflictException,
      );
    });
  });

  describe('findRealmRoles', () => {
    it('should return all realm roles ordered by name, with composite', async () => {
      const roles = [
        { ...mockRole, _count: { composites: 2 } },
        {
          ...mockRole,
          id: 'role-2',
          name: 'viewer',
          _count: { composites: 0 },
        },
      ];
      prisma.role.findMany.mockResolvedValue(roles);

      const result = await service.findRealmRoles(mockRealm);

      expect(result).toEqual([
        { ...mockRole, composite: true },
        { ...mockRole, id: 'role-2', name: 'viewer', composite: false },
      ]);
      expect(prisma.role.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', clientId: null },
        include: { _count: { select: { composites: true } } },
        orderBy: { name: 'asc' },
      });
    });

    it('should return an empty array when no roles exist', async () => {
      prisma.role.findMany.mockResolvedValue([]);

      const result = await service.findRealmRoles(mockRealm);

      expect(result).toEqual([]);
    });
  });

  describe('deleteRealmRole', () => {
    it('should delete the realm role', async () => {
      prisma.role.findFirst.mockResolvedValue(mockRole);
      prisma.role.delete.mockResolvedValue(mockRole);

      await service.deleteRealmRole(mockRealm, 'admin');

      expect(prisma.role.findFirst).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', clientId: null, name: 'admin' },
      });
      expect(prisma.role.delete).toHaveBeenCalledWith({
        where: { id: 'role-1' },
      });
    });

    it('should throw NotFoundException when role does not exist', async () => {
      prisma.role.findFirst.mockResolvedValue(null);

      await expect(
        service.deleteRealmRole(mockRealm, 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── Client Roles ──────────────────────────────────────

  describe('createClientRole', () => {
    it('should create a client role', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      const clientRole = {
        ...mockRole,
        clientId: 'client-uuid-1',
        name: 'editor',
      };
      prisma.role.create.mockResolvedValue(clientRole);

      const result = await service.createClientRole(
        mockRealm,
        'my-app',
        'editor',
        'Editor role',
      );

      expect(result).toEqual(clientRole);
      expect(prisma.role.create).toHaveBeenCalledWith({
        data: {
          realmId: 'realm-1',
          clientId: 'client-uuid-1',
          name: 'editor',
          description: 'Editor role',
        },
      });
    });

    it('should throw NotFoundException when client does not exist', async () => {
      mockClientsService.findByClientId.mockRejectedValueOnce(
        new NotFoundException('Client not found'),
      );

      await expect(
        service.createClientRole(mockRealm, 'nonexistent', 'role'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('client role by name', () => {
    const clientRole = {
      ...mockRole,
      id: 'role-c1',
      clientId: 'client-uuid-1',
      name: 'editor',
    };

    it('refuses a second role of the same name on the client', async () => {
      prisma.role.findFirst.mockResolvedValue(clientRole);
      await expect(
        service.createClientRole(mockRealm, 'my-app', 'editor'),
      ).rejects.toThrow(ConflictException);
      expect(prisma.role.create).not.toHaveBeenCalled();
    });

    it('finds one role of the client, scoped to that client', async () => {
      prisma.role.findFirst.mockResolvedValue(clientRole);
      expect(
        await service.findClientRoleByName(mockRealm, 'my-app', 'editor'),
      ).toBe(clientRole);
      expect(mockClientsService.findByClientId).toHaveBeenCalledWith(
        mockRealm,
        'my-app',
      );
      expect(prisma.role.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          clientId: 'client-uuid-1',
          name: 'editor',
        },
      });
    });

    it('404s a role the client does not have, and a client that does not exist', async () => {
      prisma.role.findFirst.mockResolvedValue(null);
      await expect(
        service.findClientRoleByName(mockRealm, 'my-app', 'nope'),
      ).rejects.toThrow(NotFoundException);
      mockClientsService.findByClientId.mockRejectedValueOnce(
        new NotFoundException('Client not found'),
      );
      await expect(
        service.deleteClientRole(mockRealm, 'nope', 'editor'),
      ).rejects.toThrow(NotFoundException);
    });

    it('updates the description, and renames unless the name is taken on that client', async () => {
      prisma.role.findFirst
        .mockResolvedValueOnce(clientRole)
        .mockResolvedValueOnce(null);
      prisma.role.update.mockResolvedValue({ ...clientRole, name: 'writer' });
      await service.updateClientRole(mockRealm, 'my-app', 'editor', {
        name: 'writer',
        description: 'd',
      });
      expect(prisma.role.update).toHaveBeenCalledWith({
        where: { id: 'role-c1' },
        data: { name: 'writer', description: 'd' },
      });
      prisma.role.findFirst
        .mockResolvedValueOnce(clientRole)
        .mockResolvedValueOnce({ ...clientRole, id: 'other', name: 'writer' });
      await expect(
        service.updateClientRole(mockRealm, 'my-app', 'editor', {
          name: 'writer',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('deletes the role', async () => {
      prisma.role.findFirst.mockResolvedValue(clientRole);
      await service.deleteClientRole(mockRealm, 'my-app', 'editor');
      expect(prisma.role.delete).toHaveBeenCalledWith({
        where: { id: 'role-c1' },
      });
    });
  });

  describe('findClientRoles', () => {
    it('should return all roles for a client', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      const roles = [{ ...mockRole, clientId: 'client-uuid-1' }];
      prisma.role.findMany.mockResolvedValue(roles);

      const result = await service.findClientRoles(mockRealm, 'my-app');

      expect(result).toEqual([{ ...roles[0], composite: false }]);
      expect(prisma.role.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', clientId: 'client-uuid-1' },
        include: { _count: { select: { composites: true } } },
        orderBy: { name: 'asc' },
      });
    });

    it('should throw NotFoundException when client does not exist', async () => {
      mockClientsService.findByClientId.mockRejectedValueOnce(
        new NotFoundException('Client not found'),
      );

      await expect(
        service.findClientRoles(mockRealm, 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── Realm Role Assignment ───────────────────────────────

  describe('assignRealmRoles', () => {
    it('should assign roles to a user', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'user-1' });
      prisma.role.findMany.mockResolvedValue([
        { id: 'role-1', name: 'admin' },
        { id: 'role-2', name: 'viewer' },
      ]);
      prisma.userRole.createMany.mockResolvedValue({ count: 2 });

      const result = await service.assignRealmRoles(mockRealm, 'user-1', [
        'admin',
        'viewer',
      ]);

      expect(result).toEqual({ assigned: ['admin', 'viewer'] });
      expect(prisma.userRole.createMany).toHaveBeenCalledWith({
        data: [
          { userId: 'user-1', roleId: 'role-1' },
          { userId: 'user-1', roleId: 'role-2' },
        ],
        skipDuplicates: true,
      });
    });

    it('should throw NotFoundException when user does not exist', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.assignRealmRoles(mockRealm, 'nonexistent', ['admin']),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when some roles do not exist', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'user-1' });
      prisma.role.findMany.mockResolvedValue([{ id: 'role-1', name: 'admin' }]);

      await expect(
        service.assignRealmRoles(mockRealm, 'user-1', ['admin', 'missing']),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException when roleNames is empty', async () => {
      await expect(
        service.assignRealmRoles(mockRealm, 'user-1', []),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when roleNames is undefined (never throws TypeError)', async () => {
      await expect(
        service.assignRealmRoles(mockRealm, 'user-1', undefined as any),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('getUserRealmRoles', () => {
    it('should return the user realm roles', async () => {
      const roles = [
        { id: 'role-1', name: 'admin' },
        { id: 'role-2', name: 'viewer' },
      ];
      prisma.role.findMany.mockResolvedValue(roles);

      const result = await service.getUserRealmRoles(mockRealm, 'user-1');

      expect(result).toEqual(roles);
      expect(prisma.role.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          clientId: null,
          userRoles: { some: { userId: 'user-1' } },
        },
        orderBy: { name: 'asc' },
      });
    });

    it('should return an empty array when user has no roles', async () => {
      prisma.role.findMany.mockResolvedValue([]);

      const result = await service.getUserRealmRoles(mockRealm, 'user-1');

      expect(result).toEqual([]);
    });
  });

  describe('removeUserRealmRoles', () => {
    const mockUser = { id: 'user-1', realmId: 'realm-1' };

    it('should remove roles from a user', async () => {
      prisma.user.findFirst.mockResolvedValue(mockUser);
      prisma.role.findMany.mockResolvedValue([{ id: 'role-1', name: 'admin' }]);
      prisma.userRole.deleteMany.mockResolvedValue({ count: 1 });

      const result = await service.removeUserRealmRoles(mockRealm, 'user-1', [
        'admin',
      ]);

      expect(result).toEqual({ removed: ['admin'] });
      expect(prisma.userRole.deleteMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-1',
          roleId: { in: ['role-1'] },
        },
      });
    });

    it('should throw NotFoundException when user does not exist', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.removeUserRealmRoles(mockRealm, 'nonexistent', ['admin']),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException when roleNames is empty', async () => {
      await expect(
        service.removeUserRealmRoles(mockRealm, 'user-1', []),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when roleNames is undefined', async () => {
      await expect(
        service.removeUserRealmRoles(mockRealm, 'user-1', undefined as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should handle removal of non-existent roles gracefully', async () => {
      prisma.user.findFirst.mockResolvedValue(mockUser);
      prisma.role.findMany.mockResolvedValue([]);
      prisma.userRole.deleteMany.mockResolvedValue({ count: 0 });

      const result = await service.removeUserRealmRoles(mockRealm, 'user-1', [
        'nonexistent',
      ]);

      expect(result).toEqual({ removed: ['nonexistent'] });
      expect(prisma.userRole.deleteMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-1',
          roleId: { in: [] },
        },
      });
    });
  });

  // ─── Client Role Assignment ─────────────────────────────

  describe('assignClientRoles', () => {
    it('should assign client roles to a user', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        realmId: 'realm-1',
      });
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.role.findMany.mockResolvedValue([
        { id: 'crole-1', name: 'editor' },
      ]);
      prisma.userRole.createMany.mockResolvedValue({ count: 1 });

      const result = await service.assignClientRoles(
        mockRealm,
        'user-1',
        'my-app',
        ['editor'],
      );

      expect(result).toEqual({ assigned: ['editor'] });
      expect(prisma.userRole.createMany).toHaveBeenCalledWith({
        data: [{ userId: 'user-1', roleId: 'crole-1' }],
        skipDuplicates: true,
      });
    });

    it('should throw NotFoundException when client does not exist', async () => {
      mockClientsService.findByClientId.mockRejectedValueOnce(
        new NotFoundException('Client not found'),
      );

      await expect(
        service.assignClientRoles(mockRealm, 'user-1', 'nonexistent', [
          'editor',
        ]),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException when roleNames is empty', async () => {
      await expect(
        service.assignClientRoles(mockRealm, 'user-1', 'my-app', []),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when roleNames is undefined', async () => {
      await expect(
        service.assignClientRoles(
          mockRealm,
          'user-1',
          'my-app',
          undefined as any,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('getUserClientRoles', () => {
    it('should return the user client roles', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        realmId: 'realm-1',
      });
      const roles = [{ id: 'crole-1', name: 'editor' }];
      prisma.role.findMany.mockResolvedValue(roles);

      const result = await service.getUserClientRoles(
        mockRealm,
        'user-1',
        'my-app',
      );

      expect(result).toEqual(roles);
      expect(prisma.role.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          clientId: 'client-uuid-1',
          userRoles: { some: { userId: 'user-1' } },
        },
        orderBy: { name: 'asc' },
      });
    });

    it('should throw NotFoundException when client does not exist', async () => {
      mockClientsService.findByClientId.mockRejectedValueOnce(
        new NotFoundException('Client not found'),
      );

      await expect(
        service.getUserClientRoles(mockRealm, 'user-1', 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('removeUserClientRoles', () => {
    const mockUser = { id: 'user-1', realmId: 'realm-1' };

    it('should remove client roles from a user', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.user.findFirst.mockResolvedValue(mockUser);
      prisma.role.findMany.mockResolvedValue([
        { id: 'crole-1', name: 'editor' },
      ]);
      prisma.userRole.deleteMany.mockResolvedValue({ count: 1 });

      const result = await service.removeUserClientRoles(
        mockRealm,
        'user-1',
        'my-app',
        ['editor'],
      );

      expect(result).toEqual({ removed: ['editor'] });
      expect(prisma.userRole.deleteMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-1',
          roleId: { in: ['crole-1'] },
        },
      });
    });

    it('should throw NotFoundException when client does not exist', async () => {
      mockClientsService.findByClientId.mockRejectedValueOnce(
        new NotFoundException('Client not found'),
      );

      await expect(
        service.removeUserClientRoles(mockRealm, 'user-1', 'nonexistent', [
          'editor',
        ]),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when user does not exist', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.removeUserClientRoles(mockRealm, 'nonexistent-user', 'my-app', [
          'editor',
        ]),
      ).rejects.toThrow(NotFoundException);
    });

    it('should handle removal of non-existent roles gracefully', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.user.findFirst.mockResolvedValue(mockUser);
      prisma.role.findMany.mockResolvedValue([]);
      prisma.userRole.deleteMany.mockResolvedValue({ count: 0 });

      const result = await service.removeUserClientRoles(
        mockRealm,
        'user-1',
        'my-app',
        ['nonexistent'],
      );

      expect(result).toEqual({ removed: ['nonexistent'] });
    });

    it('should throw BadRequestException when roleNames is empty', async () => {
      await expect(
        service.removeUserClientRoles(mockRealm, 'user-1', 'my-app', []),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when roleNames is undefined', async () => {
      await expect(
        service.removeUserClientRoles(
          mockRealm,
          'user-1',
          'my-app',
          undefined as any,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ─── Composite roles ─────────────────────────────────────

  describe('composite roles', () => {
    const role = (
      id: string,
      name: string,
      clientId: string | null = null,
    ) => ({
      ...mockRole,
      id,
      name,
      clientId,
    });

    it('adds realm and client roles to a realm role', async () => {
      prisma.role.findFirst.mockResolvedValue(role('manager', 'manager'));
      prisma.role.findMany
        .mockResolvedValueOnce([
          { id: 'viewer', name: 'viewer', clientId: null },
        ])
        .mockResolvedValueOnce([
          { id: 'read', name: 'invoice:read', clientId: 'client-uuid-1' },
        ]);
      prisma.roleComposite.createMany.mockResolvedValue({ count: 2 });

      await service.addRealmRoleComposites(mockRealm, 'manager', {
        realmRoles: ['viewer'],
        clientRoles: [{ clientId: 'my-app', roles: ['invoice:read'] }],
      });

      expect(prisma.roleComposite.createMany).toHaveBeenCalledWith({
        data: [
          { parentRoleId: 'manager', childRoleId: 'viewer' },
          { parentRoleId: 'manager', childRoleId: 'read' },
        ],
        skipDuplicates: true,
      });
      expect(mockClientsService.findByClientId).toHaveBeenCalledWith(
        mockRealm,
        'my-app',
      );
    });

    it('refuses a role containing itself', async () => {
      prisma.role.findFirst.mockResolvedValue(role('manager', 'manager'));
      prisma.role.findMany.mockResolvedValueOnce([
        { id: 'manager', name: 'manager', clientId: null },
      ]);

      await expect(
        service.addRealmRoleComposites(mockRealm, 'manager', {
          realmRoles: ['manager'],
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.roleComposite.createMany).not.toHaveBeenCalled();
    });

    it('refuses a link that closes a cycle (400)', async () => {
      // viewer already contains manager, through editor.
      prisma.role.findFirst.mockResolvedValue(role('manager', 'manager'));
      prisma.role.findMany.mockResolvedValueOnce([
        { id: 'viewer', name: 'viewer', clientId: null },
      ]);
      prisma.roleComposite.findMany.mockImplementation(({ where }: any) =>
        Promise.resolve(
          where.parentRoleId.in.includes('viewer')
            ? [{ childRoleId: 'editor' }]
            : where.parentRoleId.in.includes('editor')
              ? [{ childRoleId: 'manager' }]
              : [],
        ),
      );

      await expect(
        service.addRealmRoleComposites(mockRealm, 'manager', {
          realmRoles: ['viewer'],
        }),
      ).rejects.toThrow(/would create a cycle/);
      expect(prisma.roleComposite.createMany).not.toHaveBeenCalled();
    });

    it('reports roles that do not exist (404)', async () => {
      prisma.role.findFirst.mockResolvedValue(role('manager', 'manager'));
      prisma.role.findMany.mockResolvedValueOnce([]);

      await expect(
        service.addRealmRoleComposites(mockRealm, 'manager', {
          realmRoles: ['ghost'],
        }),
      ).rejects.toThrow(/Roles not found: ghost/);
    });

    it('needs at least one role to add', async () => {
      prisma.role.findFirst.mockResolvedValue(role('manager', 'manager'));

      await expect(
        service.addRealmRoleComposites(mockRealm, 'manager', {}),
      ).rejects.toThrow(BadRequestException);
    });

    it('makes a client role composite', async () => {
      prisma.role.findFirst.mockResolvedValue(
        role('approve', 'invoice:approve', 'client-uuid-1'),
      );
      prisma.role.findMany.mockResolvedValueOnce([
        { id: 'viewer', name: 'viewer', clientId: null },
      ]);

      await service.addClientRoleComposites(
        mockRealm,
        'my-app',
        'invoice:approve',
        {
          realmRoles: ['viewer'],
        },
      );

      expect(prisma.roleComposite.createMany).toHaveBeenCalledWith({
        data: [{ parentRoleId: 'approve', childRoleId: 'viewer' }],
        skipDuplicates: true,
      });
    });

    it('lists the contained roles, realm roles first', async () => {
      prisma.role.findFirst.mockResolvedValue(role('manager', 'manager'));
      prisma.roleComposite.findMany.mockResolvedValue([
        {
          childRole: {
            ...role('read', 'invoice:read'),
            client: { clientId: 'billing' },
          },
        },
        { childRole: { ...role('viewer', 'viewer'), client: null } },
      ]);

      const out = await service.getRealmRoleComposites(mockRealm, 'manager');

      expect(out.map((r) => r.name)).toEqual(['viewer', 'invoice:read']);
      expect(prisma.roleComposite.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { parentRoleId: 'manager' } }),
      );
    });

    it('removes contained roles', async () => {
      prisma.role.findFirst.mockResolvedValue(role('manager', 'manager'));
      prisma.role.findMany.mockResolvedValueOnce([
        { id: 'viewer', name: 'viewer', clientId: null },
      ]);
      prisma.roleComposite.deleteMany.mockResolvedValue({ count: 1 });

      await service.removeRealmRoleComposites(mockRealm, 'manager', {
        realmRoles: ['viewer', 'ghost'],
      });

      expect(prisma.roleComposite.deleteMany).toHaveBeenCalledWith({
        where: { parentRoleId: 'manager', childRoleId: { in: ['viewer'] } },
      });
    });
  });

  describe('getUserEffectiveRoles', () => {
    it('returns realm and client roles, through groups and composites', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'user-1' });
      const view = (id: string, name: string, client: string | null) => ({
        id,
        name,
        clientId: client ? `db-${client}` : null,
        client: client ? { clientId: client } : null,
      });
      prisma.userRole.findMany.mockResolvedValue([
        { role: view('manager', 'manager', null) },
      ]);
      prisma.userGroup.findMany.mockResolvedValue([{ groupId: 'g1' }]);
      prisma.group.findMany.mockResolvedValue([
        {
          parentId: null,
          groupRoles: [{ role: view('deploy', 'deploy', 'ci') }],
        },
      ]);
      prisma.roleComposite.findMany.mockImplementation(({ where }: any) =>
        Promise.resolve(
          where.parentRoleId.in.includes('manager')
            ? [{ childRole: view('viewer', 'viewer', null) }]
            : [],
        ),
      );

      expect(await service.getUserEffectiveRoles(mockRealm, 'user-1')).toEqual({
        realmRoles: ['manager', 'viewer'],
        clientRoles: { ci: ['deploy'] },
      });
      await expect(
        service.getUserEffectiveRoles(mockRealm, 'user-1', {
          first: 1,
          max: 2,
        }),
      ).resolves.toEqual({
        realmRoles: ['viewer'],
        clientRoles: { ci: ['deploy'] },
      });
    });

    it('404s for a user of another realm', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(
        service.getUserEffectiveRoles(mockRealm, 'elsewhere'),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
