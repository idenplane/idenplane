import { writeFileSync } from 'node:fs';
import type { Type } from '@nestjs/common';
import { AppModule } from '../app.module.js';
import {
  adminRoutesOf,
  walkModules,
  type AdminRouteEntry,
} from './admin-route-inventory.js';
import { accessMatrix, accessMatrixMarkdown } from './admin-access-matrix.js';
import { accessForMethod } from './admin-access-policy.js';
import {
  decideDelegatedAccess,
  KEY_SELF_ROUTES,
  routePermission,
} from './admin-permissions.js';

/*
 * Fitness test: every admin route the application mounts has an
 * authorization policy that can be worked out from its metadata. A route
 * with no recognisable realm parameter that is not declared
 * @AdminScope('global') fails here (at runtime it would be super-admin only).
 *
 * Set ADMIN_RBAC_MATRIX_OUT=<file> to write the access matrix as Markdown.
 */

/** Routes any admin may call. Adding one needs a deliberate review. */
const SELF_ROUTES = [
  'GET /admin/auth/me',
  'POST /admin/auth/change-password',
  'GET /admin/auth/connected-apps',
  'DELETE /admin/auth/connected-apps/:clientId',
  // Who am I, in permissions (the MCP server reads it).
  'GET /admin/auth/permissions',
  'GET /admin/realms',
  'GET /admin/realms/themes',
  // The signed-in admin's own console MFA (docs/docs/security/admin-mfa.md).
  'GET /admin/auth/mfa',
  'POST /admin/auth/mfa/totp',
  'POST /admin/auth/mfa/totp/activate',
  'DELETE /admin/auth/mfa/totp',
  'POST /admin/auth/mfa/passkeys/options',
  'POST /admin/auth/mfa/passkeys',
  'DELETE /admin/auth/mfa/passkeys/:id',
  'POST /admin/auth/mfa/recovery-codes',
  'POST /admin/auth/step-up',
  'POST /admin/auth/step-up/passkey/options',
  'POST /admin/auth/step-up/passkey',
];

/**
 * Routes a password-only admin token still reaches when the admin has a
 * factor or MFA is required. Everything else is refused until the admin
 * enrols or steps up. Adding one needs a deliberate review.
 */
const MFA_EXEMPT_ROUTES = {
  always: [
    'GET /admin/auth/me',
    'GET /admin/auth/mfa',
    'POST /admin/auth/step-up',
    'POST /admin/auth/step-up/passkey/options',
    'POST /admin/auth/step-up/passkey',
  ],
  'first-factor': [
    'POST /admin/auth/mfa/totp',
    'POST /admin/auth/mfa/totp/activate',
    'POST /admin/auth/mfa/passkeys/options',
    'POST /admin/auth/mfa/passkeys',
  ],
};

/** Routes that need a second factor checked in the last 15 minutes. */
const RECENT_MFA_ROUTES = [
  'DELETE /admin/auth/mfa/totp',
  'DELETE /admin/auth/mfa/passkeys/:id',
  'POST /admin/auth/mfa/recovery-codes',
  'DELETE /admin/admin-accounts/:userId/mfa',
  // Lifting a per-IP sign-in block (brute-force.controller.ts).
  'POST /admin/realms/:realmName/brute-force/blocked-ips/:ip/unblock',
  // Creating, editing and rotating a scoped admin API key.
  'POST /admin/api-keys',
  'PATCH /admin/api-keys/:id',
  'POST /admin/api-keys/:id/rotate',
];

const key = (e: AdminRouteEntry) => `${e.method} ${e.paths.join(', ')}`;

describe('admin route authorization (fitness)', () => {
  let modules: Set<unknown>;
  let controllers: Type<unknown>[];
  let routes: AdminRouteEntry[];

  beforeAll(async () => {
    ({ modules, controllers } = await walkModules(AppModule));
    routes = adminRoutesOf(controllers);
  }, 120_000);

  it('finds the admin API', () => {
    expect(controllers.length).toBeGreaterThan(40);
    expect(routes.length).toBeGreaterThan(300);
  });

  it('resolves a policy for every admin route', () => {
    const problems = routes
      .filter((r) => r.policy.problem)
      .map(
        (r) => `${key(r)} (${r.controller}.${r.handler}): ${r.policy.problem}`,
      );
    expect(problems).toEqual([]);
  });

  it('keeps own-account routes to the reviewed list', () => {
    const self = routes
      .filter((r) => r.policy.scope.kind === 'self')
      .map(key)
      .sort();
    expect(self).toEqual([...SELF_ROUTES].sort());
  });

  it('keeps the routes a password-only token reaches to the reviewed list', () => {
    for (const kind of ['always', 'first-factor'] as const) {
      const exempt = routes
        .filter((r) => r.policy.mfaExempt === kind)
        .map(key)
        .sort();
      expect([kind, exempt]).toEqual([
        kind,
        [...MFA_EXEMPT_ROUTES[kind]].sort(),
      ]);
    }
  });

  it('asks for a recent MFA check on the reviewed sensitive routes', () => {
    const recent = routes
      .filter((r) => r.policy.recentMfa)
      .map(key)
      .sort();
    expect(recent).toEqual([...RECENT_MFA_ROUTES].sort());
  });

  it('treats server-wide routes as server-wide', () => {
    const scopeOf = (method: string, path: string) =>
      routes.find((r) => r.method === method && r.paths.includes(path))?.policy
        .scope.kind;
    for (const [method, path] of [
      ['POST', '/admin/realms'],
      ['POST', '/admin/realms/import'],
      ['DELETE', '/admin/realms/:realmName'],
      ['GET', '/admin/realms/:realmName/export'],
      ['GET', '/admin/plugins'],
      ['GET', '/admin/plugins/:name'],
      ['POST', '/admin/upgrade'],
      ['GET', '/admin/system/version'],
      ['GET', '/admin/system/usage'],
      ['GET', '/admin/metrics'],
      ['POST', '/admin/migration/keycloak'],
      ['GET', '/setup-wizard/state'],
      ['PUT', '/admin/admin-accounts/:userId/realms'],
      ['DELETE', '/admin/admin-accounts/:userId/mfa'],
      ['GET', '/admin/admin-mfa/policy'],
      ['GET', '/admin/mcp/connections'],
      ['DELETE', '/admin/mcp/connections/:clientId'],
      ['PUT', '/admin/admin-mfa/policy'],
      ['GET', '/admin/secrets/keys'],
      ['POST', '/admin/secrets/reencrypt'],
      ['GET', '/admin/secrets/reencrypt'],
      ['GET', '/admin/api-keys'],
      ['POST', '/admin/api-keys'],
      ['POST', '/admin/api-keys/:id/revoke'],
      ['PATCH', '/admin/api-keys/:id'],
      ['POST', '/admin/api-keys/:id/rotate'],
    ]) {
      expect([method, path, scopeOf(method, path)]).toEqual([
        method,
        path,
        'global',
      ]);
    }
  });

  it('never reads a plugin name as a realm', () => {
    for (const r of routes.filter((e) =>
      e.paths[0].startsWith('/admin/plugins'),
    )) {
      expect(r.policy.scope.kind).toBe('global');
    }
  });

  it('scopes realm routes by their realm parameter', () => {
    const flows = routes.filter((r) =>
      r.paths[0].startsWith('/admin/realms/:realm/auth-flows'),
    );
    expect(flows.length).toBeGreaterThan(0);
    for (const r of flows) {
      expect(r.policy.scope).toEqual({
        kind: 'realm',
        param: 'realm',
        lookup: 'id-or-name',
      });
    }
    const approve = routes.find(
      (r) => r.paths[0] === '/realms/:realmName/registration/approve/:userId',
    );
    expect(approve?.policy.scope).toEqual({
      kind: 'realm',
      param: 'realmName',
      lookup: 'name',
    });
  });

  // Scoped admin API keys (admin-permissions.ts): deny by default.
  it('maps every admin route to a scoped-key permission', () => {
    const unmapped = routes
      .map((r) => ({
        r,
        p: routePermission(r.method, r.paths, r.policy.scope),
      }))
      .filter(({ p }) => p.kind === 'unmapped')
      .map(
        ({ r, p }) =>
          `${key(r)} (${r.controller}.${r.handler}): ${p.kind === 'unmapped' ? p.reason : ''}`,
      );
    expect(unmapped).toEqual([]);
  });

  it('lets a scoped key call only the reviewed own-account routes', () => {
    const anyKey = routes
      .filter(
        (r) =>
          routePermission(r.method, r.paths, r.policy.scope).kind === 'self',
      )
      .map(key)
      .sort();
    expect(anyKey).toEqual([...KEY_SELF_ROUTES].sort());
  });

  it('keeps console session and factor routes out of delegated access', () => {
    const reachable = routes
      .filter((r) => r.policy.scope.kind === 'self')
      .filter(
        (r) =>
          decideDelegatedAccess(
            'write',
            routePermission(r.method, r.paths, r.policy.scope),
            accessForMethod(r.method, r.policy),
            r.paths,
          ).allowed,
      )
      .map(key)
      .sort();
    expect(reachable).toEqual([
      'GET /admin/auth/me',
      'GET /admin/auth/permissions',
      'GET /admin/realms',
    ]);
  });

  it('maps sensitive routes to the expected permission', () => {
    const permissionOf = (method: string, path: string) => {
      const r = routes.find(
        (e) => e.method === method && e.paths.includes(path),
      );
      if (!r) return `missing ${method} ${path}`;
      const p = routePermission(r.method, r.paths, r.policy.scope);
      return p.kind === 'permission'
        ? `${p.resource}:${accessForMethod(r.method, r.policy)}`
        : p.kind;
    };
    const expected: [string, string, string][] = [
      ['GET', '/admin/realms/:realmName/users', 'users:read'],
      ['POST', '/admin/realms/:realmName/users', 'users:write'],
      [
        'POST',
        '/admin/realms/:realmName/users/:userId/role-mappings/realm',
        'users:write',
      ],
      [
        'POST',
        '/admin/realms/:realmName/users/:userId/impersonate',
        'impersonation:write',
      ],
      [
        'GET',
        '/admin/realms/:realmName/users/:userId/sessions',
        'sessions:read',
      ],
      ['GET', '/admin/realms/:realmName/clients', 'clients:read'],
      [
        'POST',
        '/admin/realms/:realmName/clients/:clientId/regenerate-secret',
        'clients:write',
      ],
      ['GET', '/admin/realms/:realmName/clients/:clientId/roles', 'roles:read'],
      ['GET', '/admin/realms/:realmName/roles', 'roles:read'],
      ['GET', '/admin/realms/:realmName/roles/:roleName/users', 'roles:read'],
      ['GET', '/admin/realms/:realmName/groups', 'groups:read'],
      [
        'DELETE',
        '/admin/realms/:realmName/sessions/:sessionId',
        'sessions:write',
      ],
      ['GET', '/admin/realms/:realmName/events', 'events:read'],
      ['GET', '/admin/realms/:realmName/admin-events', 'events:read'],
      ['GET', '/admin/realms/:realmName', 'realms:read'],
      ['PUT', '/admin/realms/:realmName', 'realms:write'],
      // A secret read is a write.
      ['GET', '/admin/realms/:realmName/export', 'realms:write'],
      ['POST', '/admin/realms', 'realms:write'],
      ['GET', '/admin/realms/:realm/auth-flows', 'authentication:read'],
      ['GET', '/admin/realms/:realmName/policies', 'authorization:read'],
      ['GET', '/admin/realms/:realmName/organizations', 'organizations:read'],
      [
        'GET',
        '/admin/realms/:realmName/identity-providers',
        'identity-providers:read',
      ],
      ['GET', '/realms/:realmName/registration/pending', 'users:read'],
      ['POST', '/realms/:realmName/registration/admin/fields', 'realms:write'],
      ['GET', '/admin/admin-accounts', 'admin-accounts:read'],
      ['PUT', '/admin/admin-mfa/policy', 'admin-accounts:write'],
      // The secrets encryption keys and their re-encryption job.
      ['GET', '/admin/secrets/keys', 'admin-accounts:read'],
      ['GET', '/admin/secrets/reencrypt', 'admin-accounts:read'],
      ['POST', '/admin/secrets/reencrypt', 'admin-accounts:write'],
      // Initial access tokens for dynamic client registration.
      [
        'GET',
        '/admin/realms/:realmName/clients-initial-access',
        'clients:read',
      ],
      [
        'POST',
        '/admin/realms/:realmName/clients-initial-access',
        'clients:write',
      ],
      [
        'DELETE',
        '/admin/realms/:realmName/clients-initial-access/:id',
        'clients:write',
      ],
      ['GET', '/admin/api-keys', 'api-keys:read'],
      ['POST', '/admin/api-keys', 'api-keys:write'],
      ['POST', '/admin/upgrade', 'system:write'],
      ['GET', '/admin/plugins', 'system:read'],
      ['POST', '/setup-wizard/complete', 'system:write'],
      ['POST', '/admin/auth/mfa/totp', 'admin-user-only'],
      ['POST', '/admin/auth/step-up', 'admin-user-only'],
      ['POST', '/admin/auth/change-password', 'admin-user-only'],
      ['GET', '/admin/auth/connected-apps', 'admin-user-only'],
      ['DELETE', '/admin/auth/connected-apps/:clientId', 'admin-user-only'],
      ['GET', '/admin/mcp/connections', 'admin-accounts:read'],
      ['DELETE', '/admin/mcp/connections/:clientId', 'admin-accounts:write'],
      ['GET', '/admin/auth/me', 'self'],
    ];
    for (const [method, path, permission] of expected) {
      expect([method, path, permissionOf(method, path)]).toEqual([
        method,
        path,
        permission,
      ]);
    }
  });

  it('writes the access matrix when asked', () => {
    const out = process.env['ADMIN_RBAC_MATRIX_OUT'];
    const markdown = accessMatrixMarkdown(accessMatrix(routes));
    if (out) writeFileSync(out, `${markdown}\n`);
    expect(markdown.split('\n').length).toBe(routes.length + 2);
  });
});
