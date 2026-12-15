import type { AdminAccess, ResolvedRealm } from './admin-access-policy.js';
import type { AdminRouteScope } from './admin-route-policy.js';

/**
 * Admin permissions: what a scoped admin API key may do
 * (docs/docs/security/scoped-admin-api-keys.md).
 *
 * The admin roles (`super-admin`, `realm-admin`, `view-only`) stay the model
 * for admin users. A scoped key is finer: it holds a set of permissions,
 * `<resource>:read` and `<resource>:write`, and is limited to some realms or
 * all. Every admin route maps to exactly one resource (below); the method
 * says read or write, as for the roles (`accessForMethod`: a GET that
 * reveals a secret is a write). `:write` includes `:read` of the same
 * resource.
 *
 * Deny by default: a route with no mapping is refused to every scoped key,
 * and the fitness test (admin-route-policy.fitness.spec.ts) fails on it.
 */
export const ADMIN_PERMISSION_RESOURCES = [
  /** Realm settings, signing keys, themes, webhooks, custom attributes, ... */
  'realms',
  /** Users, their credentials, MFA, consents, attributes, role mappings. */
  'users',
  'groups',
  /** Realm and client roles and their composites. */
  'roles',
  /** Clients, client scopes, SAML SPs, service accounts, NHI, proxy apps, SCIM. */
  'clients',
  /** Sessions, session risk and continuous verification. */
  'sessions',
  /** Login and admin events, audit streams, risk assessments, statistics. */
  'events',
  /** Identity providers and user federation. */
  'identity-providers',
  /** Authentication flows, risk policies, brute-force protection. */
  'authentication',
  /** Authorization policies and decisions. */
  'authorization',
  'organizations',
  /** Signing in as a user. API keys are refused by the handler anyway. */
  'impersonation',
  /** Server-wide: plugins, upgrades, metrics, usage, migrations, setup. */
  'system',
  /** Admin accounts and the admin MFA policy. Equivalent to full access. */
  'admin-accounts',
  /** Scoped admin API keys themselves. */
  'api-keys',
] as const;

export type AdminPermissionResource =
  (typeof ADMIN_PERMISSION_RESOURCES)[number];
export type AdminPermission = `${AdminPermissionResource}:${AdminAccess}`;

export const ADMIN_PERMISSIONS: readonly AdminPermission[] =
  ADMIN_PERMISSION_RESOURCES.flatMap((r) => [
    `${r}:read` as const,
    `${r}:write` as const,
  ]);

export function isAdminPermission(value: unknown): value is AdminPermission {
  return (
    typeof value === 'string' &&
    (ADMIN_PERMISSIONS as readonly string[]).includes(value)
  );
}

/**
 * The read-only preset: every read of realm data. Not the server-wide
 * resources, admin accounts or the keys themselves. Reads that reveal a
 * secret count as writes, so this preset never reveals one.
 */
export const READ_ONLY_PERMISSIONS: readonly AdminPermission[] =
  ADMIN_PERMISSION_RESOURCES.filter(
    (r) =>
      !['system', 'admin-accounts', 'api-keys', 'impersonation'].includes(r),
  ).map((r) => `${r}:read` as const);

/** Resources that only exist server-wide: never in one realm's scope. */
export const SERVER_WIDE_RESOURCES: readonly AdminPermissionResource[] = [
  'system',
  'admin-accounts',
  'api-keys',
];

/**
 * What the `realm-admin` role amounts to in its realms, for who am I: every
 * realm resource, read and write. (Creating or deleting a realm stays
 * super-admin only whatever this says; the role decides each request.)
 */
export const REALM_ADMIN_PERMISSIONS: readonly AdminPermission[] =
  ADMIN_PERMISSION_RESOURCES.filter(
    (r) => !SERVER_WIDE_RESOURCES.includes(r),
  ).map((r) => `${r}:write` as const);

/** `:write` includes `:read` of the same resource. */
export function holdsPermission(
  held: ReadonlySet<string>,
  resource: AdminPermissionResource,
  access: AdminAccess,
): boolean {
  if (held.has(`${resource}:write`)) return true;
  return access === 'read' && held.has(`${resource}:read`);
}

/** Every permission a set implies (`:write` adds `:read`), sorted. */
export function impliedPermissions(held: Iterable<string>): AdminPermission[] {
  const set = new Set<string>(held);
  return ADMIN_PERMISSIONS.filter((p) => {
    const [resource, access] = p.split(':') as [
      AdminPermissionResource,
      AdminAccess,
    ];
    return holdsPermission(set, resource, access);
  });
}

// ─── Route → permission ────────────────────────────────────────────────

/**
 * Own-account routes a scoped key may call without a permission: who am I,
 * and lists the handler filters to what the caller may see. Every other
 * `@AdminScope('self')` route (console MFA, step-up) is for admin users only.
 */
export const KEY_SELF_ROUTES: readonly string[] = [
  'GET /admin/auth/me',
  'GET /admin/auth/permissions',
  'GET /admin/realms',
  'GET /admin/realms/themes',
];

/**
 * The resource of each admin route, by path. `/**` matches the path and
 * everything under it; anything else matches that exact path. The longest
 * match wins. The realm parameter is written `:realmName` whatever the
 * route calls it.
 *
 * Adding a route under a new path needs an entry here, or scoped keys are
 * refused on it and the fitness test fails.
 */
export const ADMIN_ROUTE_RESOURCES: ReadonlyArray<
  readonly [string, AdminPermissionResource]
> = [
  // Server-wide.
  ['/admin/admin-accounts/**', 'admin-accounts'],
  ['/admin/admin-mfa/**', 'admin-accounts'],
  ['/admin/mcp/connections/**', 'admin-accounts'],
  // The keys that encrypt every stored secret, and the job that re-encrypts
  // them: the strongest permission, and server-wide (a key for all realms).
  ['/admin/secrets/**', 'admin-accounts'],
  ['/admin/api-keys/**', 'api-keys'],
  ['/admin/metrics/**', 'system'],
  ['/admin/migration/**', 'system'],
  ['/admin/plugins/**', 'system'],
  ['/admin/system/**', 'system'],
  ['/admin/upgrade/**', 'system'],
  ['/setup-wizard/**', 'system'],
  ['/admin/realms', 'realms'],
  ['/admin/realms/import', 'realms'],

  // A realm and its settings.
  ['/admin/realms/:realmName', 'realms'],
  ['/admin/realms/:realmName/export', 'realms'],
  ['/admin/realms/:realmName/email/test', 'realms'],
  ['/admin/realms/:realmName/smtp/test', 'realms'],
  ['/admin/realms/:realmName/keys/**', 'realms'],
  ['/admin/realms/:realmName/themes/**', 'realms'],
  ['/admin/realms/:realmName/custom-attributes/**', 'realms'],
  ['/admin/realms/:realmName/consent-categories/**', 'realms'],
  ['/admin/realms/:realmName/webhooks/**', 'realms'],
  ['/admin/realms/:realmName/tls-trust-anchors/**', 'realms'],
  ['/admin/realms/:realmName/tls-revoked-certificates/**', 'realms'],
  ['/realms/:realmName/registration/admin/**', 'realms'],

  // Users.
  ['/admin/realms/:realmName/users/**', 'users'],
  ['/admin/realms/:realmName/users/:userId/sessions/**', 'sessions'],
  ['/admin/realms/:realmName/users/:userId/offline-sessions/**', 'sessions'],
  ['/admin/realms/:realmName/users/:userId/impersonate', 'impersonation'],
  ['/admin/realms/:realmName/impersonation/**', 'impersonation'],
  ['/realms/:realmName/registration/pending', 'users'],
  ['/realms/:realmName/registration/approve/**', 'users'],
  ['/realms/:realmName/registration/reject/**', 'users'],

  ['/admin/realms/:realmName/groups/**', 'groups'],
  // Includes listing users who hold a realm role.
  ['/admin/realms/:realmName/roles/**', 'roles'],
  ['/admin/realms/:realmName/clients/:clientId/roles/**', 'roles'],

  // Clients and other machine access.
  ['/admin/realms/:realmName/clients/**', 'clients'],
  ['/admin/realms/:realmName/client-scopes/**', 'clients'],
  // Initial access tokens for dynamic client registration: creating one
  // lets its holder register clients, so it is a clients write.
  ['/admin/realms/:realmName/clients-initial-access/**', 'clients'],
  ['/admin/realms/:realmName/saml-service-providers/**', 'clients'],
  ['/admin/realms/:realmName/service-accounts/**', 'clients'],
  ['/admin/realms/:realmName/nhi/**', 'clients'],
  ['/admin/realms/:realmName/proxy-applications/**', 'clients'],
  ['/admin/realms/:realmName/scim/**', 'clients'],

  ['/admin/realms/:realmName/sessions/**', 'sessions'],
  ['/admin/realms/:realmName/session-risk/**', 'sessions'],
  ['/admin/realms/:realmName/continuous-verification/**', 'sessions'],

  ['/admin/realms/:realmName/events/**', 'events'],
  ['/admin/realms/:realmName/admin-events/**', 'events'],
  ['/admin/realms/:realmName/audit-streams/**', 'events'],
  ['/admin/realms/:realmName/risk-assessments/**', 'events'],
  ['/admin/realms/:realmName/stats/**', 'events'],

  ['/admin/realms/:realmName/identity-providers/**', 'identity-providers'],
  ['/admin/realms/:realmName/user-federation/**', 'identity-providers'],

  ['/admin/realms/:realmName/auth-flows/**', 'authentication'],
  ['/admin/realms/:realmName/risk-policies/**', 'authentication'],
  ['/admin/realms/:realmName/brute-force/**', 'authentication'],
  ['/admin/realms/:realmName/attack-detection/**', 'authentication'],

  ['/admin/realms/:realmName/policies/**', 'authorization'],

  ['/admin/realms/:realmName/organizations/**', 'organizations'],
];

/**
 * Resources whose server-wide routes a key limited to some realms may still
 * call: the keys API checks itself that a key never creates or revokes a key
 * with more power than it has.
 */
const REALM_INDEPENDENT: ReadonlySet<AdminPermissionResource> = new Set([
  'api-keys',
]);

function segments(path: string): string[] {
  return path.split('/').filter(Boolean);
}

/** The route path with its realm parameter written `:realmName`. */
function normalizeRealmParam(path: string, scope: AdminRouteScope): string {
  if (scope.kind !== 'realm') return path;
  return segments(path)
    .map((s) => (s === `:${scope.param}` ? ':realmName' : s))
    .join('/');
}

/** The resource of one path, or null when no entry matches. */
export function resourceOfPath(path: string): AdminPermissionResource | null {
  const route = segments(path);
  let best: { length: number; resource: AdminPermissionResource } | null = null;
  for (const [pattern, resource] of ADMIN_ROUTE_RESOURCES) {
    const prefix = pattern.endsWith('/**');
    const parts = segments(prefix ? pattern.slice(0, -3) : pattern);
    if (prefix ? route.length < parts.length : route.length !== parts.length) {
      continue;
    }
    if (!parts.every((p, i) => p === route[i])) continue;
    if (!best || parts.length > best.length) {
      best = { length: parts.length, resource };
    }
  }
  return best?.resource ?? null;
}

export type RoutePermission =
  /** Any authenticated admin, a scoped key included (KEY_SELF_ROUTES). */
  | { kind: 'self' }
  /** Admin users only: console MFA and step-up. */
  | { kind: 'admin-user-only' }
  | { kind: 'permission'; resource: AdminPermissionResource }
  /** No mapping: refused to every scoped key. */
  | { kind: 'unmapped'; reason: string };

/**
 * The permission an admin route needs from a scoped key. `access` (read or
 * write) comes from the method, as for the roles.
 */
export function routePermission(
  method: string,
  paths: readonly string[],
  scope: AdminRouteScope,
): RoutePermission {
  if (scope.kind === 'self') {
    const own = paths.every((p) =>
      KEY_SELF_ROUTES.includes(`${method.toUpperCase()} ${p}`),
    );
    return own ? { kind: 'self' } : { kind: 'admin-user-only' };
  }
  const found = new Set<AdminPermissionResource | null>(
    paths.map((p) => resourceOfPath(normalizeRealmParam(p, scope))),
  );
  if (found.size !== 1 || found.has(null)) {
    return {
      kind: 'unmapped',
      reason:
        found.size === 1
          ? `no permission mapped to ${paths.join(', ')}: add it to ADMIN_ROUTE_RESOURCES`
          : `paths ${paths.join(', ')} map to different permissions`,
    };
  }
  const [resource] = [...found] as AdminPermissionResource[];
  return { kind: 'permission', resource };
}

// ─── The decision ──────────────────────────────────────────────────────

/** What a scoped key may do, as the guard sees it on each request. */
export interface ApiKeyScope {
  id: string;
  name: string;
  permissions: ReadonlySet<string>;
  /** Every realm (the master realm and server-wide routes included). */
  allRealms: boolean;
  /** The realms it is limited to when `allRealms` is false. */
  realmIds: ReadonlySet<string>;
  allowedIps: readonly string[];
  expiresAt: Date | null;
}

export type KeyDecision =
  | { allowed: true }
  | { allowed: false; reason: string; permission?: AdminPermission };

const MASTER_REALM = 'master';

/** Whether a key reaches a realm at all (for lists the handler filters). */
export function keyCoversRealm(key: ApiKeyScope, realm: ResolvedRealm) {
  if (key.allRealms) return true;
  if (realm.id === null || realm.name === MASTER_REALM) return false;
  return key.realmIds.has(realm.id);
}

/**
 * The decision for a scoped key. Pure: the guard resolves the route's
 * permission and realm, this decides.
 *
 * - The key must hold the route's permission (`:write` includes `:read`).
 * - A realm route needs the realm in the key's realms. The master realm
 *   holds the admin accounts: it needs a key for all realms, and changing
 *   anything in it also needs `admin-accounts:write`.
 * - A server-wide route needs a key for all realms (except the keys API,
 *   which checks the caller's power itself).
 */
export function decideKeyAccess(
  key: ApiKeyScope,
  route: RoutePermission,
  access: AdminAccess,
  scope: AdminRouteScope,
  realm: ResolvedRealm | null,
): KeyDecision {
  switch (route.kind) {
    case 'self':
      return { allowed: true };
    case 'admin-user-only':
      return { allowed: false, reason: 'admin users only' };
    case 'unmapped':
      return { allowed: false, reason: route.reason };
  }
  const permission: AdminPermission = `${route.resource}:${access}`;
  if (!holdsPermission(key.permissions, route.resource, access)) {
    return { allowed: false, reason: `requires ${permission}`, permission };
  }
  if (scope.kind === 'global') {
    if (key.allRealms || REALM_INDEPENDENT.has(route.resource)) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: 'server-wide route: the key must cover all realms',
      permission,
    };
  }
  if (!realm) return { allowed: false, reason: 'realm not resolved' };
  if (key.allRealms && realm.name === MASTER_REALM && access === 'write') {
    return holdsPermission(key.permissions, 'admin-accounts', 'write')
      ? { allowed: true }
      : {
          allowed: false,
          reason: 'changes in the master realm require admin-accounts:write',
          permission: 'admin-accounts:write',
        };
  }
  return keyCoversRealm(key, realm)
    ? { allowed: true }
    : { allowed: false, reason: 'realm not in the key scope', permission };
}

/**
 * What an MCP scope can cover, even for a super-admin. Keep this a positive
 * list: adding a resource to the admin API never delegates it by accident.
 * Use the same set for the guard and for the permissions the caller sees.
 */
const MCP_RESOURCES: readonly AdminPermissionResource[] = [
  'realms',
  'users',
  'groups',
  'roles',
  'clients',
  'sessions',
  'events',
];

const MCP_PERMISSIONS: Record<AdminAccess, readonly AdminPermission[]> = {
  read: MCP_RESOURCES.map((r) => `${r}:read` as const),
  write: impliedPermissions(MCP_RESOURCES.map((r) => `${r}:write`)),
};

export function delegatedPermissions(
  scope: AdminAccess,
): readonly AdminPermission[] {
  return MCP_PERMISSIONS[scope];
}

/**
 * An additional limit on a user's access. The usual role, realm and MFA
 * checks still apply. The caller supplies accessForMethod's answer, so a
 * GET that reveals a secret needs the write scope too.
 *
 * A scoped key can reach more self routes than a connector can. Look at
 * every declared path of a self handler, never the URL the caller sent.
 * routePermission only returns 'self' for the reviewed GETs above.
 */
export function decideDelegatedAccess(
  scope: AdminAccess,
  route: RoutePermission,
  access: AdminAccess,
  paths: readonly string[] = [],
  realmName?: string | null,
): KeyDecision {
  // Master holds the admin accounts. Even a users read there would
  // disclose those accounts, whatever the caller's role and MCP scope.
  if (realmName === MASTER_REALM) {
    return {
      allowed: false,
      reason: 'master realm unavailable to a connector',
    };
  }
  if (
    route.kind === 'self' &&
    access === 'read' &&
    paths.length > 0 &&
    paths.every(
      (p) => p === '/admin/auth/me' || p === '/admin/auth/permissions',
    )
  ) {
    return { allowed: true };
  }
  // The realm list is marked self because the handler filters it through
  // canReadRealm. For a connector charge it as the mapped realms read.
  // The other list a key can call (themes) has no such permission.
  if (
    route.kind === 'self' &&
    access === 'read' &&
    paths.length === 1 &&
    paths[0] === '/admin/realms'
  ) {
    route = routePermission('GET', paths, { kind: 'global' });
  }
  if (route.kind !== 'permission') {
    return { allowed: false, reason: 'route unavailable to a connector' };
  }
  const permission: AdminPermission = `${route.resource}:${access}`;
  return delegatedPermissions(scope).includes(permission)
    ? { allowed: true }
    : {
        allowed: false,
        reason: `scope does not cover ${permission}`,
        permission,
      };
}
