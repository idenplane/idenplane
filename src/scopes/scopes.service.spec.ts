import { ScopesService } from './scopes.service.js';
import { InvalidScopeError } from './scope-names.js';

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

  it('loads no audience or other protocol mappers for an empty grant', async () => {
    await expect(service.getScopeMappers([], 'realm-1')).resolves.toEqual([]);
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

  it('keeps requested built-in scopes when only a custom default scope is assigned', async () => {
    const prisma = {
      clientDefaultScope: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ clientScope: { name: 'custom-default' } }]),
      },
      clientOptionalScope: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const svc = new ScopesService(prisma as never);
    await expect(
      svc.getClientEffectiveScopes('client-1', 'realm-1', [
        'openid',
        'profile',
        'email',
      ]),
    ).resolves.toEqual(['custom-default', 'openid', 'profile', 'email']);
  });

  it.each(['default', 'optional'])(
    'keeps a removed built-in scope off the code with a %s assignment',
    async (kind) => {
      const assignment = [{ clientScope: { name: 'openid' } }];
      const prisma = {
        clientDefaultScope: {
          findMany: jest
            .fn()
            .mockResolvedValue(kind === 'default' ? assignment : []),
        },
        clientOptionalScope: {
          findMany: jest
            .fn()
            .mockResolvedValue(kind === 'optional' ? assignment : []),
        },
      };
      const svc = new ScopesService(prisma as never);
      await expect(
        svc.getClientEffectiveScopes('client-1', 'realm-1', [
          'openid',
          'profile',
          'email',
          'roles',
        ]),
      ).resolves.toEqual(['openid']);
    },
  );

  describe('resolveClientScopes', () => {
    const client = { id: 'client-1', realmId: 'realm-1' };
    const row = (name: string, builtIn = false) => ({
      clientScope: { name, builtIn },
    });
    let prisma: {
      clientDefaultScope: { findMany: jest.Mock };
      clientOptionalScope: { findMany: jest.Mock };
      clientScope: { findMany: jest.Mock };
    };

    beforeEach(() => {
      prisma = {
        clientDefaultScope: {
          findMany: jest
            .fn()
            .mockResolvedValue([
              row('openid', true),
              row('profile', true),
              row('orders:read'),
            ]),
        },
        clientOptionalScope: {
          findMany: jest
            .fn()
            .mockResolvedValue([
              row('offline_access', true),
              row('web-origins', true),
              row('orders:write'),
            ]),
        },
        clientScope: {
          findMany: jest.fn().mockResolvedValue([
            { name: 'openid', builtIn: true },
            { name: 'web-origins', builtIn: true },
            { name: 'billing:read', builtIn: false },
            { name: 'groups', builtIn: true },
            { name: 'orders:read', builtIn: false },
            { name: 'orders:write', builtIn: false },
          ]),
        },
      };
      service = new ScopesService(prisma as any);
    });

    it('keeps the requested built-in scopes as before, assigned or not', async () => {
      await expect(
        service.resolveClientScopes(client, 'openid email roles'),
      ).resolves.toEqual(['openid', 'email', 'roles', 'orders:read']);
    });

    it("grants the client's optional scopes when requested and its default ones always", async () => {
      await expect(
        service.resolveClientScopes(client, 'openid orders:write'),
      ).resolves.toEqual(['openid', 'orders:write', 'orders:read']);
      await expect(
        service.resolveClientScopes(client, undefined),
      ).resolves.toEqual(['orders:read']);
    });

    it('requires both assignment and a request for the optional built-in groups scope', async () => {
      await expect(
        service.resolveClientScopes(client, 'openid groups', { strict: true }),
      ).rejects.toEqual(new InvalidScopeError(['groups']));
      prisma.clientOptionalScope.findMany.mockResolvedValue([
        row('groups', true),
      ]);
      await expect(
        service.resolveClientScopes(client, 'openid'),
      ).resolves.toEqual(['openid', 'orders:read']);
      await expect(
        service.resolveClientScopes(client, 'openid groups', { strict: true }),
      ).resolves.toEqual(['openid', 'groups', 'orders:read']);
    });

    it('never grants a built-in scope that is not an OIDC scope (web-origins)', async () => {
      await expect(
        service.resolveClientScopes(client, 'openid web-origins', {
          strict: true,
        }),
      ).resolves.toEqual(['openid', 'orders:read']);
    });

    it('drops a name that is no client scope of the realm, as before', async () => {
      await expect(
        service.resolveClientScopes(client, 'openid phone', { strict: true }),
      ).resolves.toEqual(['openid', 'orders:read']);
    });

    it("refuses a realm client scope that is not the client's when strict", async () => {
      await expect(
        service.resolveClientScopes(client, 'openid billing:read', {
          strict: true,
        }),
      ).rejects.toEqual(new InvalidScopeError(['billing:read']));
    });

    it('drops it otherwise (a grant issued before the assignment was removed)', async () => {
      await expect(
        service.resolveClientScopes(client, 'openid billing:read'),
      ).resolves.toEqual(['openid', 'orders:read']);
      expect(prisma.clientScope.findMany).not.toHaveBeenCalled();
    });

    it('reads the assignments through the in-process cache when it has one', async () => {
      const lookups = {
        clientScopes: jest.fn((_id: string, load: () => Promise<unknown>) =>
          load(),
        ),
        realmScopeNames: jest.fn(),
      };
      service = new ScopesService(prisma as any, lookups as any);

      await service.resolveClientScopes(client, 'openid');

      expect(lookups.clientScopes).toHaveBeenCalledWith(
        'client-1',
        expect.any(Function),
      );
    });

    it("lists the built-in OIDC scopes, then the realm's own, for discovery", async () => {
      await expect(service.realmScopeNames('realm-1')).resolves.toEqual([
        'openid',
        'profile',
        'email',
        'roles',
        'offline_access',
        'billing:read',
        'groups',
        'orders:read',
        'orders:write',
      ]);
    });
  });

  describe('the organization scope', () => {
    const client = { id: 'client-1', realmId: 'realm-1' };
    const row = (name: string, builtIn = false) => ({
      clientScope: { name, builtIn },
    });
    const prismaWith = (assignments: {
      defaults?: string[];
      optional?: string[];
    }) => ({
      clientDefaultScope: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            (assignments.defaults ?? []).map((name) =>
              row(name, ['openid', 'organization'].includes(name)),
            ),
          ),
      },
      clientOptionalScope: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            (assignments.optional ?? []).map((name) =>
              row(name, ['openid', 'organization'].includes(name)),
            ),
          ),
      },
      clientScope: {
        findMany: jest.fn().mockResolvedValue([
          { name: 'openid', builtIn: true },
          { name: 'organization', builtIn: true },
          { name: 'web-origins', builtIn: true },
        ]),
      },
      organizationMember: { findMany: jest.fn() },
      userGroup: { findMany: jest.fn() },
      group: { findMany: jest.fn() },
    });

    it('is not a built-in OIDC scope: parsing keeps only those', () => {
      expect(
        service.parseAndValidate('openid organization organization:acme'),
      ).toEqual(['openid']);
    });

    it('grants organization and organization:<alias> when the client has the scope as optional', async () => {
      const svc = new ScopesService(
        prismaWith({ defaults: ['openid'], optional: ['organization'] }) as any,
      );
      await expect(
        svc.resolveClientScopes(client, 'openid organization:acme', {
          strict: true,
        }),
      ).resolves.toEqual(['openid', 'organization:acme']);
      await expect(
        svc.resolveClientScopes(client, 'openid organization:*', {
          strict: true,
        }),
      ).resolves.toEqual(['openid', 'organization:*']);
      await expect(
        svc.resolveClientScopes(client, 'openid organization'),
      ).resolves.toEqual(['openid', 'organization']);
      await expect(svc.resolveClientScopes(client, 'openid')).resolves.toEqual([
        'openid',
      ]);
    });

    it('always grants it when the client has it as a default', async () => {
      const svc = new ScopesService(
        prismaWith({ defaults: ['openid', 'organization'] }) as any,
      );
      await expect(svc.resolveClientScopes(client, 'openid')).resolves.toEqual([
        'openid',
        'organization',
      ]);
    });

    it('refuses organization and organization:<alias> with invalid_scope when the client does not have it', async () => {
      const svc = new ScopesService(
        prismaWith({ defaults: ['openid'] }) as any,
      );
      await expect(
        svc.resolveClientScopes(client, 'openid organization', {
          strict: true,
        }),
      ).rejects.toEqual(new InvalidScopeError(['organization']));
      await expect(
        svc.resolveClientScopes(client, 'openid organization:acme', {
          strict: true,
        }),
      ).rejects.toEqual(new InvalidScopeError(['organization:acme']));
      // A grant issued before the assignment was removed: dropped.
      await expect(
        svc.resolveClientScopes(client, 'openid organization:acme'),
      ).resolves.toEqual(['openid']);
    });

    it('is listed for discovery, unlike the other built-in non-OIDC scopes', async () => {
      const svc = new ScopesService(prismaWith({}) as any);
      const names = await svc.realmScopeNames('realm-1');
      expect(names).toContain('organization');
      expect(names).not.toContain('web-origins');
    });

    it('grants organization:<alias> on /authorize when the client has the scope (optional or default)', async () => {
      for (const assignment of [
        { defaults: ['openid'], optional: ['organization'] },
        { defaults: ['openid', 'organization'] },
      ]) {
        const prisma = prismaWith(assignment);
        prisma.clientDefaultScope.findMany.mockResolvedValue(
          (assignment.defaults ?? []).map((name) => ({
            clientScope: { name },
          })),
        );
        prisma.clientOptionalScope.findMany.mockResolvedValue(
          ((assignment as { optional?: string[] }).optional ?? []).map(
            (name) => ({ clientScope: { name } }),
          ),
        );
        const svc = new ScopesService(prisma as any);
        await expect(
          svc.getClientEffectiveScopes('client-1', 'realm-1', [
            'openid',
            'organization:acme',
          ]),
        ).resolves.toEqual(
          expect.arrayContaining(['openid', 'organization:acme']),
        );
      }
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
        'organization',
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

    it("loads the user's groups in the realm with their paths, reading parents level by level", async () => {
      const prisma = prismaWith({});
      prisma.userGroup.findMany.mockResolvedValue([
        { group: { id: 'g-sales', name: 'sales', parentId: null } },
        { group: { id: 'g-backend', name: 'backend', parentId: 'g-eng' } },
        { group: { id: 'g-eng', name: 'engineering', parentId: 'g-root' } },
      ]);
      prisma.group.findMany.mockResolvedValueOnce([
        { id: 'g-root', name: 'org', parentId: null },
      ]);
      const svc = new ScopesService(prisma as any);

      await expect(svc.groupsForClaim('realm-1', 'user-1')).resolves.toEqual([
        { name: 'engineering', path: '/org/engineering' },
        { name: 'backend', path: '/org/engineering/backend' },
        { name: 'sales', path: '/sales' },
      ]);
      expect(prisma.userGroup.findMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', group: { realmId: 'realm-1' } },
        select: {
          group: { select: { id: true, name: true, parentId: true } },
        },
      });
      // g-eng was a membership already: only g-root is read, once.
      expect(prisma.group.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.group.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['g-root'] }, realmId: 'realm-1' },
        select: { id: true, name: true, parentId: true },
      });
    });

    it('reads no parents for top-level groups, and stops at a cycle', async () => {
      const prisma = prismaWith({});
      prisma.userGroup.findMany.mockResolvedValue([
        { group: { id: 'g-a', name: 'a', parentId: 'g-b' } },
      ]);
      prisma.group.findMany.mockResolvedValueOnce([
        { id: 'g-b', name: 'b', parentId: 'g-a' },
      ]);
      const svc = new ScopesService(prisma as any);
      await expect(svc.groupsForClaim('realm-1', 'user-1')).resolves.toEqual([
        { name: 'a', path: '/b/a' },
      ]);
      expect(prisma.group.findMany).toHaveBeenCalledTimes(1);

      prisma.userGroup.findMany.mockResolvedValue([
        { group: { id: 'g-top', name: 'top', parentId: null } },
      ]);
      prisma.group.findMany.mockClear();
      await expect(svc.groupsForClaim('realm-1', 'user-1')).resolves.toEqual([
        { name: 'top', path: '/top' },
      ]);
      expect(prisma.group.findMany).not.toHaveBeenCalled();
    });

    it('leaves the groups claim out when the groups cannot be loaded', async () => {
      const prisma = prismaWith({});
      prisma.userGroup.findMany.mockRejectedValue(new Error('db down'));
      const svc = new ScopesService(prisma as any);
      await expect(svc.groupsForClaim('realm-1', 'user-1')).resolves.toEqual(
        [],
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
