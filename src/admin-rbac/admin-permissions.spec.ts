import {
  ADMIN_PERMISSIONS,
  ADMIN_PERMISSION_RESOURCES,
  READ_ONLY_PERMISSIONS,
  REALM_ADMIN_PERMISSIONS,
  decideDelegatedAccess,
  decideKeyAccess,
  holdsPermission,
  impliedPermissions,
  isAdminPermission,
  keyCoversRealm,
  resourceOfPath,
  routePermission,
  type ApiKeyScope,
} from './admin-permissions.js';
import { accessForMethod } from './admin-access-policy.js';
import type { AdminRouteScope } from './admin-route-policy.js';

const REALM_A = { id: 'id-a', name: 'realm-a' };
const REALM_B = { id: 'id-b', name: 'realm-b' };
const MASTER = { id: 'id-master', name: 'master' };
const MISSING = { id: null, name: null };

const REALM_SCOPE: AdminRouteScope = {
  kind: 'realm',
  param: 'realmName',
  lookup: 'name',
};
const GLOBAL_SCOPE: AdminRouteScope = { kind: 'global' };

function key(overrides: Partial<ApiKeyScope> = {}): ApiKeyScope {
  return {
    id: 'key-1',
    name: 'sample',
    permissions: new Set(['users:read']),
    allRealms: false,
    realmIds: new Set([REALM_A.id]),
    allowedIps: [],
    expiresAt: null,
    ...overrides,
  };
}

const users = { kind: 'permission', resource: 'users' } as const;

describe('admin permissions', () => {
  it('has a read and a write permission per resource', () => {
    expect(ADMIN_PERMISSIONS).toHaveLength(
      ADMIN_PERMISSION_RESOURCES.length * 2,
    );
    expect(ADMIN_PERMISSIONS).toContain('users:read');
    expect(ADMIN_PERMISSIONS).toContain('api-keys:write');
    expect(isAdminPermission('users:read')).toBe(true);
    expect(isAdminPermission('users:delete')).toBe(false);
    expect(isAdminPermission('*')).toBe(false);
  });

  it('the read-only preset holds only reads, and nothing server-wide', () => {
    expect(READ_ONLY_PERMISSIONS.every((p) => p.endsWith(':read'))).toBe(true);
    for (const p of [
      'system:read',
      'admin-accounts:read',
      'api-keys:read',
      'impersonation:read',
    ]) {
      expect(READ_ONLY_PERMISSIONS).not.toContain(p);
    }
    expect(READ_ONLY_PERMISSIONS).toContain('users:read');
  });

  it('the realm-admin set holds nothing server-wide', () => {
    expect(REALM_ADMIN_PERMISSIONS).toContain('users:write');
    expect(REALM_ADMIN_PERMISSIONS).not.toContain('system:write');
    expect(REALM_ADMIN_PERMISSIONS).not.toContain('api-keys:write');
  });

  it('write includes read of the same resource only', () => {
    const held = new Set(['users:write']);
    expect(holdsPermission(held, 'users', 'read')).toBe(true);
    expect(holdsPermission(held, 'users', 'write')).toBe(true);
    expect(holdsPermission(held, 'groups', 'read')).toBe(false);
    expect(holdsPermission(new Set(['users:read']), 'users', 'write')).toBe(
      false,
    );
    expect(impliedPermissions(['users:write', 'bogus'])).toEqual([
      'users:read',
      'users:write',
    ]);
  });

  describe('resourceOfPath', () => {
    it.each([
      ['/admin/realms/:realmName/users', 'users'],
      ['/admin/realms/:realmName/users/:userId', 'users'],
      ['/admin/realms/:realmName/users/:userId/sessions', 'sessions'],
      ['/admin/realms/:realmName/users/:userId/impersonate', 'impersonation'],
      ['/admin/realms/:realmName/clients/:clientId', 'clients'],
      ['/admin/realms/:realmName/clients/:clientId/roles', 'roles'],
      ['/admin/realms/:realmName/clients/:clientId/roles/:roleName', 'roles'],
      ['/admin/realms/:realmName', 'realms'],
      ['/admin/realms', 'realms'],
      ['/admin/api-keys', 'api-keys'],
      ['/admin/api-keys/:id/revoke', 'api-keys'],
      ['/setup-wizard/state', 'system'],
      ['/admin/secrets/keys', 'admin-accounts'],
      ['/admin/secrets/reencrypt', 'admin-accounts'],
      ['/admin/realms/:realmName/clients-initial-access', 'clients'],
      ['/admin/realms/:realmName/clients-initial-access/:id', 'clients'],
    ])('%s is %s', (path, resource) => {
      expect(resourceOfPath(path)).toBe(resource);
    });

    it('matches an exact entry exactly, not what is under it', () => {
      // `/admin/realms/:realmName` is exact: a new sub-resource is unmapped.
      expect(resourceOfPath('/admin/realms/:realmName/brand-new')).toBeNull();
      expect(resourceOfPath('/admin/unknown')).toBeNull();
    });
  });

  describe('routePermission', () => {
    it('reads the realm parameter whatever it is called', () => {
      expect(
        routePermission('GET', ['/admin/realms/:realm/auth-flows'], {
          kind: 'realm',
          param: 'realm',
          lookup: 'id-or-name',
        }),
      ).toEqual({ kind: 'permission', resource: 'authentication' });
    });

    it('allows only the reviewed own-account routes to a key', () => {
      const self: AdminRouteScope = { kind: 'self' };
      expect(routePermission('GET', ['/admin/auth/me'], self)).toEqual({
        kind: 'self',
      });
      expect(routePermission('POST', ['/admin/auth/mfa/totp'], self)).toEqual({
        kind: 'admin-user-only',
      });
    });

    it('is unmapped (deny) for an unknown path', () => {
      expect(
        routePermission(
          'GET',
          ['/admin/realms/:realmName/brand-new'],
          REALM_SCOPE,
        ).kind,
      ).toBe('unmapped');
    });

    it('is unmapped when the paths of one handler disagree', () => {
      expect(
        routePermission(
          'GET',
          ['/admin/realms/:realmName/users', '/admin/realms/:realmName/groups'],
          REALM_SCOPE,
        ).kind,
      ).toBe('unmapped');
    });
  });

  describe('decideKeyAccess', () => {
    it('allows a held permission in a realm of the key', () => {
      expect(
        decideKeyAccess(key(), users, 'read', REALM_SCOPE, REALM_A),
      ).toEqual({ allowed: true });
    });

    it('refuses a missing permission, naming it', () => {
      expect(
        decideKeyAccess(key(), users, 'write', REALM_SCOPE, REALM_A),
      ).toEqual({
        allowed: false,
        reason: 'requires users:write',
        permission: 'users:write',
      });
      expect(
        decideKeyAccess(
          key(),
          { kind: 'permission', resource: 'clients' },
          'read',
          REALM_SCOPE,
          REALM_A,
        ).allowed,
      ).toBe(false);
    });

    it('refuses another realm, a missing realm and an unresolved one', () => {
      expect(
        decideKeyAccess(key(), users, 'read', REALM_SCOPE, REALM_B).allowed,
      ).toBe(false);
      expect(
        decideKeyAccess(key(), users, 'read', REALM_SCOPE, MISSING).allowed,
      ).toBe(false);
      expect(
        decideKeyAccess(key(), users, 'read', REALM_SCOPE, null).allowed,
      ).toBe(false);
    });

    it('never lets a key limited to realms into master', () => {
      const k = key({ realmIds: new Set([REALM_A.id, MASTER.id]) });
      expect(
        decideKeyAccess(k, users, 'read', REALM_SCOPE, MASTER).allowed,
      ).toBe(false);
    });

    it('needs admin-accounts:write to change the master realm', () => {
      const all = key({
        allRealms: true,
        permissions: new Set(['users:write']),
      });
      expect(decideKeyAccess(all, users, 'read', REALM_SCOPE, MASTER)).toEqual({
        allowed: true,
      });
      expect(
        decideKeyAccess(all, users, 'write', REALM_SCOPE, MASTER).allowed,
      ).toBe(false);
      const admin = key({
        allRealms: true,
        permissions: new Set(['users:write', 'admin-accounts:write']),
      });
      expect(
        decideKeyAccess(admin, users, 'write', REALM_SCOPE, MASTER).allowed,
      ).toBe(true);
    });

    it('lets a key for all realms into every realm, even one that does not exist', () => {
      const all = key({ allRealms: true });
      expect(
        decideKeyAccess(all, users, 'read', REALM_SCOPE, REALM_B).allowed,
      ).toBe(true);
      expect(
        decideKeyAccess(all, users, 'read', REALM_SCOPE, MISSING).allowed,
      ).toBe(true);
    });

    it('needs all realms for a server-wide route, except the keys API', () => {
      const system = { kind: 'permission', resource: 'system' } as const;
      const limited = key({
        permissions: new Set(['system:read', 'api-keys:write']),
      });
      expect(
        decideKeyAccess(limited, system, 'read', GLOBAL_SCOPE, null).allowed,
      ).toBe(false);
      expect(
        decideKeyAccess(
          key({ ...limited, allRealms: true }),
          system,
          'read',
          GLOBAL_SCOPE,
          null,
        ).allowed,
      ).toBe(true);
      expect(
        decideKeyAccess(
          limited,
          { kind: 'permission', resource: 'api-keys' },
          'write',
          GLOBAL_SCOPE,
          null,
        ).allowed,
      ).toBe(true);
    });

    it('refuses admin-user-only and unmapped routes, allows own-account ones', () => {
      const all = key({
        allRealms: true,
        permissions: new Set(ADMIN_PERMISSIONS),
      });
      expect(
        decideKeyAccess(
          all,
          { kind: 'admin-user-only' },
          'write',
          { kind: 'self' },
          null,
        ).allowed,
      ).toBe(false);
      expect(
        decideKeyAccess(
          all,
          { kind: 'unmapped', reason: 'no mapping' },
          'read',
          REALM_SCOPE,
          REALM_A,
        ),
      ).toEqual({ allowed: false, reason: 'no mapping' });
      expect(
        decideKeyAccess(key(), { kind: 'self' }, 'read', { kind: 'self' }, null)
          .allowed,
      ).toBe(true);
    });
  });

  it('keyCoversRealm: master only for a key for all realms', () => {
    expect(keyCoversRealm(key(), REALM_A)).toBe(true);
    expect(keyCoversRealm(key(), REALM_B)).toBe(false);
    expect(keyCoversRealm(key(), MASTER)).toBe(false);
    expect(keyCoversRealm(key({ allRealms: true }), MASTER)).toBe(true);
  });
});

describe('decideDelegatedAccess', () => {
  const resources = [
    'realms',
    'users',
    'groups',
    'roles',
    'clients',
    'sessions',
    'events',
  ];
  it.each(ADMIN_PERMISSION_RESOURCES)(
    'limits both scopes on %s',
    (resource) => {
      const route = { kind: 'permission', resource } as const;
      const covered = resources.includes(resource);
      expect(decideDelegatedAccess('read', route, 'read').allowed).toBe(
        covered,
      );
      expect(decideDelegatedAccess('read', route, 'write').allowed).toBe(false);
      expect(decideDelegatedAccess('write', route, 'read').allowed).toBe(
        covered,
      );
      expect(decideDelegatedAccess('write', route, 'write').allowed).toBe(
        covered,
      );
    },
  );

  it.each([
    ['GET', '/admin/auth/me', true],
    ['GET', '/admin/auth/permissions', true],
    ['GET', '/admin/realms', true],
    ['GET', '/admin/realms/themes', false],
    ['GET', '/admin/auth/mfa', false],
    ['GET', '/admin/auth/refresh', false],
    ['POST', '/admin/auth/login-with-api-key', false],
    ['POST', '/admin/auth/step-up', false],
    ['POST', '/admin/auth/step-up/passkey', false],
    ['POST', '/admin/auth/me', false],
    ['GET', '/admin/auth/new', false],
  ] as const)('%s %s', (method, path, allowed) => {
    const route = routePermission(method, [path], { kind: 'self' });
    const access = accessForMethod(method, { sensitiveRead: false });
    for (const scope of ['read', 'write'] as const) {
      expect(decideDelegatedAccess(scope, route, access, [path]).allowed).toBe(
        allowed,
      );
    }
  });

  it('fails closed on missing or ambiguous mappings', () => {
    const unmapped = { kind: 'unmapped', reason: 'new route' } as const;
    expect(decideDelegatedAccess('write', unmapped, 'read').allowed).toBe(
      false,
    );
    const self = { kind: 'self' } as const;
    expect(decideDelegatedAccess('write', self, 'read').allowed).toBe(false);
    expect(
      decideDelegatedAccess('write', self, 'read', [
        '/admin/auth/me',
        '/admin/realms/themes',
      ]).allowed,
    ).toBe(false);
  });

  it.each([
    ['read', 'master', 'read', false],
    ['write', 'master', 'read', false],
    ['write', 'master', 'write', false],
    ['read', 'realm-a', 'read', true],
    ['write', 'realm-a', 'write', true],
  ] as const)('%s scope in %s for a %s', (scope, realm, access, allowed) => {
    expect(decideDelegatedAccess(scope, users, access, [], realm).allowed).toBe(
      allowed,
    );
  });

  it('counts a secret read as a write', () => {
    const access = accessForMethod('GET', { sensitiveRead: true });
    expect(decideDelegatedAccess('read', users, access).allowed).toBe(false);
    expect(decideDelegatedAccess('write', users, access).allowed).toBe(true);
  });
});
