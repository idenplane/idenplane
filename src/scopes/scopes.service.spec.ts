import { ScopesService } from './scopes.service.js';

describe('ScopesService', () => {
  let service: ScopesService;

  beforeEach(() => {
    const mockPrisma = {} as any;
    service = new ScopesService(mockPrisma);
  });

  describe('parseAndValidate', () => {
    it('should parse a space-delimited scope string', () => {
      expect(service.parseAndValidate('openid profile email')).toEqual([
        'openid',
        'profile',
        'email',
      ]);
    });

    it('should filter out unrecognized scopes', () => {
      expect(service.parseAndValidate('openid foo bar email')).toEqual([
        'openid',
        'email',
      ]);
    });

    it('should return empty array for undefined', () => {
      expect(service.parseAndValidate(undefined)).toEqual([]);
    });

    it('should return empty array for empty string', () => {
      expect(service.parseAndValidate('')).toEqual([]);
    });
  });

  describe('getClaimsForScopes', () => {
    it('should return sub for openid scope', () => {
      const claims = service.getClaimsForScopes(['openid']);
      expect(claims.has('sub')).toBe(true);
    });

    it('should return email claims for email scope', () => {
      const claims = service.getClaimsForScopes(['email']);
      expect(claims.has('email')).toBe(true);
      expect(claims.has('email_verified')).toBe(true);
    });

    it('should return profile claims for profile scope', () => {
      const claims = service.getClaimsForScopes(['profile']);
      expect(claims.has('preferred_username')).toBe(true);
      expect(claims.has('given_name')).toBe(true);
      expect(claims.has('family_name')).toBe(true);
      expect(claims.has('name')).toBe(true);
    });

    it('should return role claims for roles scope', () => {
      const claims = service.getClaimsForScopes(['roles']);
      expect(claims.has('realm_access')).toBe(true);
      expect(claims.has('resource_access')).toBe(true);
    });

    it('should merge claims from multiple scopes', () => {
      const claims = service.getClaimsForScopes(['openid', 'email']);
      expect(claims.has('sub')).toBe(true);
      expect(claims.has('email')).toBe(true);
    });
  });

  describe('hasOpenidScope', () => {
    it('should return true when openid is present', () => {
      expect(service.hasOpenidScope(['openid', 'profile'])).toBe(true);
    });

    it('should return false when openid is absent', () => {
      expect(service.hasOpenidScope(['profile', 'email'])).toBe(false);
    });
  });

  describe('toString', () => {
    it('should join scopes with spaces', () => {
      expect(service.toString(['openid', 'profile'])).toBe('openid profile');
    });
  });

  describe('the organization scope', () => {
    it('keeps organization and organization:<alias> when parsing', () => {
      expect(
        service.parseAndValidate(
          'openid organization organization:acme organization:* organization:BAD',
        ),
      ).toEqual([
        'openid',
        'organization',
        'organization:acme',
        'organization:*',
      ]);
    });

    const prismaWith = (assignments: {
      defaults?: string[];
      optional?: string[];
    }) => ({
      clientDefaultScope: {
        findMany: jest.fn().mockResolvedValue(
          (assignments.defaults ?? []).map((name) => ({
            clientScope: { name },
          })),
        ),
        count: jest.fn().mockResolvedValue(assignments.defaults?.length ?? 0),
      },
      clientOptionalScope: {
        findMany: jest.fn().mockResolvedValue(
          (assignments.optional ?? []).map((name) => ({
            clientScope: { name },
          })),
        ),
        count: jest.fn().mockResolvedValue(assignments.optional?.length ?? 0),
      },
      clientScope: { findMany: jest.fn().mockResolvedValue([]) },
      organizationMember: { findMany: jest.fn() },
    });

    it('grants organization:<alias> when the client has the organization scope (optional or default)', async () => {
      for (const assignment of [
        { defaults: ['openid'], optional: ['organization'] },
        { defaults: ['openid', 'organization'] },
      ]) {
        const svc = new ScopesService(prismaWith(assignment) as any);
        await expect(
          svc.getClientEffectiveScopes('client-db-id', 'realm-1', [
            'openid',
            'organization:acme',
          ]),
        ).resolves.toEqual(
          expect.arrayContaining(['openid', 'organization:acme']),
        );
      }
    });

    it('does not grant an organization scope the client does not have', async () => {
      const svc = new ScopesService(
        prismaWith({ defaults: ['openid'], optional: ['profile'] }) as any,
      );
      await expect(
        svc.getClientEffectiveScopes('client-db-id', 'realm-1', [
          'openid',
          'organization',
          'organization:acme',
        ]),
      ).resolves.toEqual(['openid']);
    });

    it('drops organization scopes on any grant unless the client has the scope', async () => {
      const without = prismaWith({});
      const svc = new ScopesService(without as any);
      await expect(
        svc.withoutUnassignedOrganizationScopes('realm-1', 'app', [
          'openid',
          'organization:acme',
        ]),
      ).resolves.toEqual(['openid']);
      expect(without.clientDefaultScope.count).toHaveBeenCalledWith({
        where: {
          client: { realmId: 'realm-1', clientId: 'app' },
          clientScope: { name: 'organization' },
        },
      });

      const withScope = new ScopesService(
        prismaWith({ optional: ['organization'] }) as any,
      );
      await expect(
        withScope.withoutUnassignedOrganizationScopes('realm-1', 'app', [
          'openid',
          'organization:acme',
        ]),
      ).resolves.toEqual(['openid', 'organization:acme']);
    });

    it('does not query when no organization scope is asked for', async () => {
      const prisma = prismaWith({});
      const svc = new ScopesService(prisma as any);
      await expect(
        svc.withoutUnassignedOrganizationScopes('realm-1', 'app', ['openid']),
      ).resolves.toEqual(['openid']);
      expect(prisma.clientDefaultScope.count).not.toHaveBeenCalled();
    });

    it('loads the mappers of organization:<alias> from the organization scope', async () => {
      const prisma = prismaWith({});
      const svc = new ScopesService(prisma as any);
      await svc.getScopeMappers(
        ['openid', 'organization:acme', 'organization:beta'],
        'realm-1',
      );
      expect(prisma.clientScope.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', name: { in: ['openid', 'organization'] } },
        include: { protocolMappers: true },
      });
    });

    it("loads the user's enabled organizations in the realm, narrowed to the aliases asked for", async () => {
      const prisma = prismaWith({});
      prisma.organizationMember.findMany.mockResolvedValue([
        { organization: { id: 'id-b', slug: 'beta', name: 'Beta' } },
        { organization: { id: 'id-a', slug: 'acme', name: 'Acme' } },
      ]);
      const svc = new ScopesService(prisma as any);

      await expect(
        svc.organizationsForClaim('realm-1', 'user-1', ['organization']),
      ).resolves.toEqual([
        { id: 'id-a', alias: 'acme', name: 'Acme' },
        { id: 'id-b', alias: 'beta', name: 'Beta' },
      ]);
      expect(prisma.organizationMember.findMany).toHaveBeenLastCalledWith({
        where: {
          userId: 'user-1',
          organization: { realmId: 'realm-1', enabled: true },
        },
        select: {
          organization: { select: { id: true, slug: true, name: true } },
        },
      });

      await svc.organizationsForClaim('realm-1', 'user-1', [
        'organization:acme',
      ]);
      expect(prisma.organizationMember.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: {
            userId: 'user-1',
            organization: {
              realmId: 'realm-1',
              enabled: true,
              slug: { in: ['acme'] },
            },
          },
        }),
      );
    });

    it('leaves the claim out when the organizations cannot be loaded', async () => {
      const prisma = prismaWith({});
      prisma.organizationMember.findMany.mockRejectedValue(
        new Error('db down'),
      );
      const svc = new ScopesService(prisma as any);
      await expect(
        svc.organizationsForClaim('realm-1', 'user-1', ['organization']),
      ).resolves.toEqual([]);
    });
  });
});
