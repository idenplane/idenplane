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
        'orders:read',
        'orders:write',
      ]);
    });
  });
});
