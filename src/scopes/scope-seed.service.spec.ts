import { ScopeSeedService } from './scope-seed.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';

describe('ScopeSeedService', () => {
  let service: ScopeSeedService;
  let prisma: MockPrismaService;

  beforeEach(() => {
    prisma = createMockPrismaService();
    service = new ScopeSeedService(prisma as any);
  });

  describe('seedDefaultScopes', () => {
    it('should create all default and optional scopes', async () => {
      prisma.clientScope.findUnique.mockResolvedValue(null);
      prisma.clientScope.create.mockResolvedValue({});

      await service.seedDefaultScopes('realm-1');

      // 4 default + 3 optional + organization (assigned to no client).
      expect(prisma.clientScope.create).toHaveBeenCalledTimes(8);
    });

    it('seeds direct group names for all three outputs on an optional scope', async () => {
      prisma.clientScope.findUnique.mockResolvedValue(null);
      await service.seedDefaultScopes('realm-1');

      expect(prisma.clientScope.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          name: 'groups',
          builtIn: true,
          protocolMappers: {
            create: [
              {
                name: 'group membership',
                mapperType: 'oidc-group-membership-mapper',
                config: {
                  'claim.name': 'groups',
                  'full.path': 'false',
                  'access.token.claim': 'true',
                  'id.token.claim': 'true',
                  'userinfo.token.claim': 'true',
                },
              },
            ],
          },
        }),
      });
      expect(service.getDefaultScopeNames()).not.toContain('groups');
    });

    it('leaves an existing groups scope and its mappers alone', async () => {
      prisma.clientScope.findUnique.mockImplementation(
        ({ where }: { where: { realmId_name: { name: string } } }) =>
          where.realmId_name.name === 'groups' ? { id: 'custom-groups' } : null,
      );
      await service.seedDefaultScopes('realm-1');
      expect(prisma.clientScope.create).not.toHaveBeenCalledWith({
        data: expect.objectContaining({ name: 'groups' }),
      });
      expect(prisma.clientScope.update).not.toHaveBeenCalled();
      expect(prisma.protocolMapper.create).not.toHaveBeenCalled();
    });

    it('creates the organization scope with its mapper, but never assigns it to new clients', async () => {
      prisma.clientScope.findUnique.mockResolvedValue(null);
      prisma.clientScope.create.mockResolvedValue({});

      await service.seedDefaultScopes('realm-1');

      expect(prisma.clientScope.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'organization',
            builtIn: true,
            protocolMappers: {
              create: [
                expect.objectContaining({
                  name: 'organization',
                  mapperType: 'oidc-organization-membership-mapper',
                  config: expect.objectContaining({
                    'claim.name': 'organization',
                    'access.token.claim': 'true',
                    'id.token.claim': 'true',
                    'userinfo.token.claim': 'true',
                  }),
                }),
              ],
            },
          }),
        }),
      );
      expect(service.getDefaultScopeNames()).not.toContain('organization');
      expect(service.getOptionalScopeNames()).not.toContain('organization');
    });

    it('should skip existing scopes', async () => {
      // First two scopes exist, rest don't
      prisma.clientScope.findUnique
        .mockResolvedValueOnce({ id: 'existing-1' }) // openid exists
        .mockResolvedValueOnce({ id: 'existing-2' }) // profile exists
        .mockResolvedValue(null); // rest don't exist

      prisma.clientScope.create.mockResolvedValue({});

      await service.seedDefaultScopes('realm-1');

      expect(prisma.clientScope.create).toHaveBeenCalledTimes(6);
    });

    it('should create scopes with protocol mappers', async () => {
      prisma.clientScope.findUnique.mockResolvedValue(null);
      prisma.clientScope.create.mockResolvedValue({});

      await service.seedDefaultScopes('realm-1');

      // Check that openid scope includes 'sub' mapper
      expect(prisma.clientScope.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'openid',
            builtIn: true,
            protocolMappers: expect.objectContaining({
              create: expect.arrayContaining([
                expect.objectContaining({ name: 'sub' }),
              ]),
            }),
          }),
        }),
      );

      // Profile scope should have multiple mappers
      expect(prisma.clientScope.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'profile',
            protocolMappers: expect.objectContaining({
              create: expect.arrayContaining([
                expect.objectContaining({ name: 'username' }),
                expect.objectContaining({ name: 'full name' }),
              ]),
            }),
          }),
        }),
      );
    });

    it('sends the built-in claims to every output, and the roles to the access token only', async () => {
      prisma.clientScope.findUnique.mockResolvedValue(null);
      prisma.clientScope.create.mockResolvedValue({});

      await service.seedDefaultScopes('realm-1');

      const mappers = prisma.clientScope.create.mock.calls.flatMap(
        (call) =>
          (
            call[0] as {
              data: {
                protocolMappers: {
                  create: {
                    name: string;
                    mapperType: string;
                    config: Record<string, string>;
                  }[];
                };
              };
            }
          ).data.protocolMappers.create,
      );
      const config = (name: string) =>
        mappers.find((m) => m.name === name)?.config;
      expect(mappers.map((m) => m.mapperType)).not.toContain(
        'oidc-acr-amr-mapper',
      );
      expect(config('email')).toEqual({
        'user.attribute': 'email',
        'claim.name': 'email',
        'access.token.claim': 'true',
        'id.token.claim': 'true',
        'userinfo.token.claim': 'true',
      });
      expect(config('realm roles')).toEqual({
        'claim.name': 'realm_access',
        'access.token.claim': 'true',
        'id.token.claim': 'false',
        'userinfo.token.claim': 'false',
      });
    });

    it('should check for existing scopes by realmId and name', async () => {
      prisma.clientScope.findUnique.mockResolvedValue(null);
      prisma.clientScope.create.mockResolvedValue({});

      await service.seedDefaultScopes('realm-1');

      expect(prisma.clientScope.findUnique).toHaveBeenCalledWith({
        where: { realmId_name: { realmId: 'realm-1', name: 'openid' } },
      });
    });

    it('should skip all scopes when they already exist', async () => {
      prisma.clientScope.findUnique.mockResolvedValue({ id: 'existing' });

      await service.seedDefaultScopes('realm-1');

      expect(prisma.clientScope.create).not.toHaveBeenCalled();
    });
  });

  describe('getDefaultScopeNames', () => {
    it('should return default scope names', () => {
      const names = service.getDefaultScopeNames();

      expect(names).toContain('openid');
      expect(names).toContain('profile');
      expect(names).toContain('email');
      expect(names).toContain('roles');
      expect(names).toHaveLength(4);
    });
  });

  describe('getOptionalScopeNames', () => {
    it('should return optional scope names', () => {
      const names = service.getOptionalScopeNames();

      expect(names).toContain('web-origins');
      expect(names).toContain('offline_access');
      expect(names).toContain('groups');
      expect(names).toHaveLength(3);
    });
  });
});
