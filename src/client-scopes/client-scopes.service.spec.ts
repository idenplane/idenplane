import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ClientScopesService } from './client-scopes.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';

describe('ClientScopesService', () => {
  let service: ClientScopesService;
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

  const mockScope = {
    id: 'scope-1',
    realmId: 'realm-1',
    name: 'profile',
    description: 'User profile scope',
    protocol: 'openid-connect',
    builtIn: false,
    protocolMappers: [],
    createdAt: new Date(),
  };

  const mockMapper = {
    id: 'mapper-1',
    clientScopeId: 'scope-1',
    name: 'email-mapper',
    mapperType: 'oidc-usermodel-attribute-mapper',
    protocol: 'openid-connect',
    config: { 'claim.name': 'email', 'user.attribute': 'email' },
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
    service = new ClientScopesService(prisma as any, mockClientsService as any);
  });

  // ─── findAll ────────────────────────────────────────────

  describe('findAll', () => {
    it('should return all scopes with protocol mappers', async () => {
      const scopes = [mockScope];
      prisma.clientScope.findMany.mockResolvedValue(scopes);

      const result = await service.findAll(mockRealm);

      expect(result).toEqual(scopes);
      expect(prisma.clientScope.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        include: { protocolMappers: true },
        orderBy: { name: 'asc' },
      });
    });

    it('should return an empty array when no scopes exist', async () => {
      prisma.clientScope.findMany.mockResolvedValue([]);

      const result = await service.findAll(mockRealm);

      expect(result).toEqual([]);
    });
  });

  // ─── findById ───────────────────────────────────────────

  describe('findById', () => {
    it('should return the scope when found', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);

      const result = await service.findById(mockRealm, 'scope-1');

      expect(result).toEqual(mockScope);
      expect(prisma.clientScope.findFirst).toHaveBeenCalledWith({
        where: { id: 'scope-1', realmId: 'realm-1' },
        include: { protocolMappers: true },
      });
    });

    it('should throw NotFoundException when scope does not exist', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(null);

      await expect(service.findById(mockRealm, 'nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── create ─────────────────────────────────────────────

  describe('create', () => {
    it('should create a scope successfully', async () => {
      prisma.clientScope.findUnique.mockResolvedValue(null);
      prisma.clientScope.create.mockResolvedValue(mockScope);

      const result = await service.create(mockRealm, {
        name: 'profile',
        description: 'User profile scope',
      });

      expect(result).toEqual(mockScope);
      expect(prisma.clientScope.create).toHaveBeenCalledWith({
        data: {
          realmId: 'realm-1',
          name: 'profile',
          description: 'User profile scope',
          protocol: 'openid-connect',
        },
        include: { protocolMappers: true },
      });
    });

    it('rejects unsupported protocols while preserving legacy metadata on edit', async () => {
      await expect(
        service.create(mockRealm, { name: 'profile', protocol: 'saml' }),
      ).rejects.toThrow('openid-connect');
      await expect(
        service.addMapper(mockRealm, 'scope-1', {
          name: 'claim',
          protocol: 'saml',
        }),
      ).rejects.toThrow('openid-connect');
      prisma.clientScope.findFirst.mockResolvedValue({
        ...mockScope,
        protocol: 'legacy',
      });
      await expect(
        service.update(mockRealm, 'scope-1', { protocol: 'saml' }),
      ).rejects.toThrow('openid-connect');
      await service.update(mockRealm, 'scope-1', { protocol: 'legacy' });
      expect(prisma.clientScope.update).toHaveBeenCalledTimes(1);
    });

    it('should throw ConflictException when scope name already exists', async () => {
      prisma.clientScope.findUnique.mockResolvedValue(mockScope);

      await expect(
        service.create(mockRealm, { name: 'profile' }),
      ).rejects.toThrow(ConflictException);
    });
  });

  // ─── update ─────────────────────────────────────────────

  describe('update', () => {
    it('should update the scope successfully', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      const updated = { ...mockScope, description: 'Updated desc' };
      prisma.clientScope.update.mockResolvedValue(updated);

      const result = await service.update(mockRealm, 'scope-1', {
        description: 'Updated desc',
      });

      expect(result).toEqual(updated);
      expect(prisma.clientScope.update).toHaveBeenCalledWith({
        where: { id: 'scope-1' },
        data: { description: 'Updated desc', protocol: undefined },
        include: { protocolMappers: true },
      });
    });

    it('should throw NotFoundException when scope does not exist', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(null);

      await expect(
        service.update(mockRealm, 'nonexistent', { description: 'x' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── remove ─────────────────────────────────────────────

  describe('remove', () => {
    it('should delete the scope successfully', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      prisma.clientScope.delete.mockResolvedValue(mockScope);

      await service.remove(mockRealm, 'scope-1');

      expect(prisma.clientScope.delete).toHaveBeenCalledWith({
        where: { id: 'scope-1' },
      });
    });

    it('should throw ConflictException for built-in scopes', async () => {
      const builtInScope = { ...mockScope, builtIn: true };
      prisma.clientScope.findFirst.mockResolvedValue(builtInScope);

      await expect(service.remove(mockRealm, 'scope-1')).rejects.toThrow(
        ConflictException,
      );
    });

    it('should throw NotFoundException when scope does not exist', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(null);

      await expect(service.remove(mockRealm, 'nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── addMapper ──────────────────────────────────────────

  describe('addMapper', () => {
    it('should add a protocol mapper to a scope', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      prisma.protocolMapper.create.mockResolvedValue(mockMapper);

      const result = await service.addMapper(mockRealm, 'scope-1', {
        name: 'email-mapper',
        mapperType: 'oidc-usermodel-attribute-mapper',
        config: mockMapper.config,
      });

      expect(result).toEqual(mockMapper);
      expect(prisma.protocolMapper.create).toHaveBeenCalledWith({
        data: {
          clientScopeId: 'scope-1',
          name: 'email-mapper',
          mapperType: 'oidc-usermodel-attribute-mapper',
          protocol: 'openid-connect',
          // Left out, so all three on, as the Keycloak admin console does.
          config: {
            ...mockMapper.config,
            'access.token.claim': 'true',
            'id.token.claim': 'true',
            'userinfo.token.claim': 'true',
          },
        },
      });
    });

    it('accepts the Keycloak protocolMapper alias and keeps its flat claim name', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      await service.addMapper(mockRealm, 'scope-1', {
        name: 'roles',
        protocolMapper: 'oidc-usermodel-realm-role-mapper',
        config: { 'claim.name': 'role_names' },
      });
      expect(prisma.protocolMapper.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          mapperType: 'oidc-usermodel-realm-role-mapper',
          config: expect.objectContaining({ 'claim.name': 'role_names' }),
        }),
      });
    });

    it('rejects a missing, unknown or conflicting mapper type', async () => {
      for (const type of [
        {},
        { mapperType: 'unsupported' },
        { protocolMapper: 'unsupported' },
        {
          mapperType: 'oidc-role-list-mapper',
          protocolMapper: 'oidc-full-name-mapper',
        },
      ]) {
        await expect(
          service.addMapper(mockRealm, 'scope-1', { name: 'm', ...type }),
        ).rejects.toThrow(/mapperType/);
      }
      expect(prisma.protocolMapper.create).not.toHaveBeenCalled();
    });

    it.each<[string, Record<string, unknown>]>([
      [
        'oidc-hardcoded-claim-mapper',
        { 'claim.name': 'code', 'claim.value': '' },
      ],
      [
        'oidc-audience-mapper',
        { 'claim.name': 'aud', 'included.client.audience': 'api' },
      ],
      [
        'oidc-audience-mapper',
        { 'included.custom.audience': 'https://api.example.com' },
      ],
      ['oidc-role-list-mapper', {}],
      ['oidc-group-membership-mapper', {}],
      ['oidc-organization-membership-mapper', {}],
      ['oidc-full-name-mapper', {}],
      ['oidc-acr-amr-mapper', {}],
    ])('accepts a minimal %s config', async (mapperType, config) => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      await service.addMapper(mockRealm, 'scope-1', {
        name: 'm',
        mapperType,
        config,
      });
      expect(prisma.protocolMapper.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          mapperType,
          config: expect.objectContaining(config),
        }),
      });
    });

    it('keeps the target switches the mapper sets', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      prisma.protocolMapper.create.mockResolvedValue(mockMapper);

      await service.addMapper(mockRealm, 'scope-1', {
        name: 'roles',
        mapperType: 'oidc-role-list-mapper',
        config: { 'id.token.claim': false, 'userinfo.token.claim': 'false' },
      });

      expect(prisma.protocolMapper.create.mock.calls[0][0].data.config).toEqual(
        {
          'access.token.claim': 'true',
          'id.token.claim': false,
          'userinfo.token.claim': 'false',
        },
      );
    });

    it.each(['yes', 1, null, 'TRUE'])(
      'refuses a target switch that is not true or false (%p)',
      async (value) => {
        prisma.clientScope.findFirst.mockResolvedValue(mockScope);

        await expect(
          service.addMapper(mockRealm, 'scope-1', {
            name: 'm',
            mapperType: 'oidc-hardcoded-claim-mapper',
            config: {
              'claim.name': 'team',
              'claim.value': 'sales',
              'id.token.claim': value,
            },
          }),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.protocolMapper.create).not.toHaveBeenCalled();
      },
    );

    it('should throw NotFoundException when scope does not exist', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(null);

      await expect(
        service.addMapper(mockRealm, 'bad-scope', {
          name: 'mapper',
          mapperType: 'oidc-full-name-mapper',
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── updateMapper ───────────────────────────────────────

  describe('updateMapper', () => {
    it('should update a protocol mapper', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      prisma.protocolMapper.findFirst.mockResolvedValue(mockMapper);
      const updatedMapper = { ...mockMapper, name: 'renamed-mapper' };
      prisma.protocolMapper.update.mockResolvedValue(updatedMapper);

      const result = await service.updateMapper(
        mockRealm,
        'scope-1',
        'mapper-1',
        { name: 'renamed-mapper' },
      );

      expect(result).toEqual(updatedMapper);
      expect(prisma.protocolMapper.update).toHaveBeenCalledWith({
        where: { id: 'mapper-1' },
        data: { name: 'renamed-mapper', config: undefined },
      });
      expect(prisma.protocolMapper.findFirst).toHaveBeenCalledWith({
        where: { id: 'mapper-1', clientScopeId: mockScope.id },
        select: { id: true, mapperType: true, protocol: true, config: true },
      });
    });

    it('keeps the stored target switches a new config leaves out', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      prisma.protocolMapper.findFirst.mockResolvedValue({
        id: 'mapper-1',
        mapperType: 'oidc-role-list-mapper',
        config: {
          'claim.name': 'old',
          'access.token.claim': 'true',
          'id.token.claim': 'false',
        },
      });
      prisma.protocolMapper.update.mockResolvedValue(mockMapper);

      await service.updateMapper(mockRealm, 'scope-1', 'mapper-1', {
        config: { 'claim.name': 'new', 'userinfo.token.claim': 'true' },
      });

      expect(prisma.protocolMapper.update).toHaveBeenCalledWith({
        where: { id: 'mapper-1' },
        data: {
          name: undefined,
          config: {
            'claim.name': 'new',
            'access.token.claim': 'true',
            'id.token.claim': 'false',
            'userinfo.token.claim': 'true',
          },
        },
      });
    });

    it('leaves a mapper stored without switches without them', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      prisma.protocolMapper.findFirst.mockResolvedValue({
        id: 'mapper-1',
        mapperType: 'oidc-role-list-mapper',
        config: { 'claim.name': 'old' },
      });
      prisma.protocolMapper.update.mockResolvedValue(mockMapper);

      await service.updateMapper(mockRealm, 'scope-1', 'mapper-1', {
        config: { 'claim.name': 'new' },
      });

      expect(prisma.protocolMapper.update.mock.calls[0][0].data.config).toEqual(
        { 'claim.name': 'new' },
      );
    });

    it('refuses to change the mapper type or protocol', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      prisma.protocolMapper.findFirst.mockResolvedValue(mockMapper);
      for (const change of [
        { mapperType: 'oidc-full-name-mapper' },
        { protocolMapper: 'oidc-role-list-mapper' },
        { protocol: 'saml' },
      ]) {
        await expect(
          service.updateMapper(mockRealm, 'scope-1', 'mapper-1', change),
        ).rejects.toThrow(BadRequestException);
      }
      expect(prisma.protocolMapper.update).not.toHaveBeenCalled();
    });

    it('refuses a target switch that is not true or false', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      prisma.protocolMapper.findFirst.mockResolvedValue(mockMapper);
      await expect(
        service.updateMapper(mockRealm, 'scope-1', 'mapper-1', {
          config: { ...mockMapper.config, 'access.token.claim': 'maybe' },
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.protocolMapper.update).not.toHaveBeenCalled();
    });

    it('refuses a mapper of another scope or realm', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      prisma.protocolMapper.findFirst.mockResolvedValue(null);

      await expect(
        service.updateMapper(mockRealm, 'scope-1', 'foreign-mapper', {
          name: 'x',
        }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.protocolMapper.update).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when scope does not exist', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(null);

      await expect(
        service.updateMapper(mockRealm, 'bad-scope', 'mapper-1', {
          name: 'x',
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  it.each<[string, Record<string, unknown>, string]>([
    [
      'oidc-usermodel-attribute-mapper',
      { 'user.attribute': 'email' },
      'claim.name',
    ],
    [
      'oidc-usermodel-attribute-mapper',
      { 'claim.name': 'mail' },
      'user.attribute',
    ],
    [
      'oidc-usermodel-attribute-mapper',
      { 'claim.name': 'mail', 'user.attribute': 'unknown' },
      'user.attribute',
    ],
    ['oidc-hardcoded-claim-mapper', { 'claim.value': 'a' }, 'claim.name'],
    ['oidc-hardcoded-claim-mapper', { 'claim.name': 'team' }, 'claim.value'],
    [
      'oidc-hardcoded-claim-mapper',
      { 'claim.name': 'team', 'claim.value': null },
      'claim.value',
    ],
    ['oidc-usermodel-realm-role-mapper', {}, 'claim.name'],
    ['oidc-role-list-mapper', { 'claim.name': '  ' }, 'claim.name'],
    ['oidc-role-list-mapper', { 'claim.name': 'acr' }, 'reserved'],
    ['oidc-audience-mapper', {}, 'included.client.audience'],
    [
      'oidc-audience-mapper',
      { 'included.custom.audience': ' ' },
      'included.custom.audience',
    ],
  ])(
    'refuses invalid %s config %j on create and replacement',
    async (mapperType, config, message) => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      prisma.protocolMapper.findFirst.mockResolvedValue({
        ...mockMapper,
        mapperType,
      });
      await expect(
        service.addMapper(mockRealm, 'scope-1', {
          name: 'm',
          mapperType,
          config,
        }),
      ).rejects.toThrow(message);
      await expect(
        service.updateMapper(mockRealm, 'scope-1', 'mapper-1', { config }),
      ).rejects.toThrow(message);
      expect(prisma.protocolMapper.create).not.toHaveBeenCalled();
      expect(prisma.protocolMapper.update).not.toHaveBeenCalled();
    },
  );

  // ─── removeMapper ──────────────────────────────────────

  describe('removeMapper', () => {
    it('should delete a protocol mapper', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      prisma.protocolMapper.findFirst.mockResolvedValue({ id: 'mapper-1' });
      prisma.protocolMapper.delete.mockResolvedValue(mockMapper);

      await service.removeMapper(mockRealm, 'scope-1', 'mapper-1');

      expect(prisma.protocolMapper.delete).toHaveBeenCalledWith({
        where: { id: 'mapper-1' },
      });
    });

    it('should throw NotFoundException when scope does not exist', async () => {
      prisma.clientScope.findFirst.mockResolvedValue(null);

      await expect(
        service.removeMapper(mockRealm, 'bad-scope', 'mapper-1'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── getDefaultScopes ──────────────────────────────────

  describe('getDefaultScopes', () => {
    it('should return default scopes for a client', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      const defaults = [
        {
          clientId: 'client-uuid-1',
          clientScopeId: 'scope-1',
          clientScope: mockScope,
        },
      ];
      prisma.clientDefaultScope.findMany.mockResolvedValue(defaults);

      const result = await service.getDefaultScopes(mockRealm, 'my-app');

      expect(result).toEqual(defaults);
      expect(prisma.clientDefaultScope.findMany).toHaveBeenCalledWith({
        where: { clientId: 'client-uuid-1' },
        include: { clientScope: true },
      });
    });

    it('should throw NotFoundException when client does not exist', async () => {
      mockClientsService.findByClientId.mockRejectedValueOnce(
        new NotFoundException('Client not found'),
      );

      await expect(
        service.getDefaultScopes(mockRealm, 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── assignDefaultScope ─────────────────────────────────

  describe('assignDefaultScope', () => {
    it('should assign a default scope to a client', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      const assignment = {
        clientId: 'client-uuid-1',
        clientScopeId: 'scope-1',
      };
      prisma.clientDefaultScope.create.mockResolvedValue(assignment);

      const result = await service.assignDefaultScope(
        mockRealm,
        'my-app',
        'scope-1',
      );

      expect(result).toEqual(assignment);
      expect(prisma.clientDefaultScope.create).toHaveBeenCalledWith({
        data: { clientId: 'client-uuid-1', clientScopeId: 'scope-1' },
      });
    });

    it('should throw NotFoundException when client does not exist', async () => {
      mockClientsService.findByClientId.mockRejectedValueOnce(
        new NotFoundException('Client not found'),
      );

      await expect(
        service.assignDefaultScope(mockRealm, 'bad-client', 'scope-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when scope does not exist', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.clientScope.findFirst.mockResolvedValue(null);

      await expect(
        service.assignDefaultScope(mockRealm, 'my-app', 'bad-scope'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── removeDefaultScope ─────────────────────────────────

  describe('removeDefaultScope', () => {
    it('should remove a default scope from a client', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.clientDefaultScope.deleteMany.mockResolvedValue({ count: 1 });

      await service.removeDefaultScope(mockRealm, 'my-app', 'scope-1');

      expect(prisma.clientDefaultScope.deleteMany).toHaveBeenCalledWith({
        where: { clientId: 'client-uuid-1', clientScopeId: 'scope-1' },
      });
    });

    it('should throw NotFoundException when client does not exist', async () => {
      mockClientsService.findByClientId.mockRejectedValueOnce(
        new NotFoundException('Client not found'),
      );

      await expect(
        service.removeDefaultScope(mockRealm, 'bad-client', 'scope-1'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── getOptionalScopes ─────────────────────────────────

  describe('getOptionalScopes', () => {
    it('should return optional scopes for a client', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      const optionals = [
        {
          clientId: 'client-uuid-1',
          clientScopeId: 'scope-1',
          clientScope: mockScope,
        },
      ];
      prisma.clientOptionalScope.findMany.mockResolvedValue(optionals);

      const result = await service.getOptionalScopes(mockRealm, 'my-app');

      expect(result).toEqual(optionals);
      expect(prisma.clientOptionalScope.findMany).toHaveBeenCalledWith({
        where: { clientId: 'client-uuid-1' },
        include: { clientScope: true },
      });
    });

    it('should throw NotFoundException when client does not exist', async () => {
      mockClientsService.findByClientId.mockRejectedValueOnce(
        new NotFoundException('Client not found'),
      );

      await expect(
        service.getOptionalScopes(mockRealm, 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── assignOptionalScope ────────────────────────────────

  describe('assignOptionalScope', () => {
    it('should assign an optional scope to a client', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      const assignment = {
        clientId: 'client-uuid-1',
        clientScopeId: 'scope-1',
      };
      prisma.clientOptionalScope.create.mockResolvedValue(assignment);

      const result = await service.assignOptionalScope(
        mockRealm,
        'my-app',
        'scope-1',
      );

      expect(result).toEqual(assignment);
      expect(prisma.clientOptionalScope.create).toHaveBeenCalledWith({
        data: { clientId: 'client-uuid-1', clientScopeId: 'scope-1' },
      });
    });

    it('answers 409 when the scope is already assigned', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.clientScope.findFirst.mockResolvedValue(mockScope);
      prisma.clientOptionalScope.create.mockRejectedValue(
        Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
      );

      await expect(
        service.assignOptionalScope(mockRealm, 'my-app', 'scope-1'),
      ).rejects.toThrow(ConflictException);
    });

    it('should throw NotFoundException when client does not exist', async () => {
      mockClientsService.findByClientId.mockRejectedValueOnce(
        new NotFoundException('Client not found'),
      );

      await expect(
        service.assignOptionalScope(mockRealm, 'bad-client', 'scope-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when scope does not exist', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.clientScope.findFirst.mockResolvedValue(null);

      await expect(
        service.assignOptionalScope(mockRealm, 'my-app', 'bad-scope'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── removeOptionalScope ────────────────────────────────

  describe('removeOptionalScope', () => {
    it('should remove an optional scope from a client', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.clientOptionalScope.deleteMany.mockResolvedValue({ count: 1 });

      await service.removeOptionalScope(mockRealm, 'my-app', 'scope-1');

      expect(prisma.clientOptionalScope.deleteMany).toHaveBeenCalledWith({
        where: { clientId: 'client-uuid-1', clientScopeId: 'scope-1' },
      });
    });

    it('should throw NotFoundException when client does not exist', async () => {
      mockClientsService.findByClientId.mockRejectedValueOnce(
        new NotFoundException('Client not found'),
      );

      await expect(
        service.removeOptionalScope(mockRealm, 'bad-client', 'scope-1'),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
