import type { ProxyApplication, User } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { CachedLookupsService } from '../cache/cached-lookups.service.js';
import type { CustomAttributesService } from '../custom-attributes/custom-attributes.service.js';
import { loadUserGrants, type UserGrants } from '../auth/user-grants.js';

/** How deep a group's parents are followed, against a cycle written to the database. */
const MAX_GROUP_DEPTH = 32;

/**
 * Whether the user's roles include one of `allowed`: a realm role by name, or
 * a client role as `<clientId>:<role>`. `grants` are the user's effective
 * roles, direct and through groups, as tokens carry them.
 *
 * A client role is matched by checking each of the user's clients as a
 * prefix rather than splitting the entry at a colon, so a client id or role
 * name that itself contains a colon (`urn:app:admin`) still matches.
 */
export function matchesAllowedRoles(
  allowed: readonly string[],
  grants: Pick<UserGrants, 'realmRoles' | 'resourceAccess'>,
): boolean {
  const realmRoles = new Set(grants.realmRoles);
  const clients = Object.entries(grants.resourceAccess);
  return allowed.some(
    (entry) =>
      realmRoles.has(entry) ||
      clients.some(
        ([clientId, { roles }]) =>
          entry.startsWith(`${clientId}:`) &&
          roles.includes(entry.slice(clientId.length + 1)),
      ),
  );
}

/**
 * Whether the user is in one of the `allowed` groups. `chains` holds, for
 * each group the user is directly in, the names from the top-level group down
 * to it. An entry starting with `/` is a path (`/engineering/backend`), any
 * other entry a group name; either way a member of a subgroup is a member of
 * every group above it, as it inherits their roles.
 */
export function matchesAllowedGroups(
  allowed: readonly string[],
  chains: readonly string[][],
): boolean {
  return allowed.some((entry) =>
    chains.some((chain) =>
      entry.startsWith('/')
        ? chain.some((_, i) => `/${chain.slice(0, i + 1).join('/')}` === entry)
        : chain.includes(entry),
    ),
  );
}

/** What the access check reads: the database, the cached grants, attributes. */
export interface ProxyAccessDeps {
  prisma: PrismaService;
  lookups: CachedLookupsService;
  customAttributes: CustomAttributesService;
}

/** For each group the user is directly in, its names from the top down. */
async function groupChains(
  prisma: PrismaService,
  user: Pick<User, 'id' | 'realmId'>,
): Promise<string[][]> {
  const memberships = await prisma.userGroup.findMany({
    where: { userId: user.id, group: { realmId: user.realmId } },
    select: { group: { select: { name: true, parentId: true } } },
  });

  const parents = new Map<
    string,
    { name: string; parentId: string | null } | null
  >();
  const chains: string[][] = [];
  for (const { group } of memberships) {
    const chain = [group.name];
    let next = group.parentId;
    for (let depth = 0; next && depth < MAX_GROUP_DEPTH; depth++) {
      let parent = parents.get(next);
      if (parent === undefined) {
        parent = await prisma.group.findUnique({
          where: { id: next },
          select: { name: true, parentId: true },
        });
        parents.set(next, parent);
      }
      if (!parent) break;
      chain.unshift(parent.name);
      next = parent.parentId;
    }
    chains.push(chain);
  }
  return chains;
}

/**
 * Whether `user` may use `app`: always, when the application names no
 * roles and no groups; otherwise when the user has one of its roles or is
 * in one of its groups.
 *
 * Roles come from the same cached effective-role lookup tokens and
 * userinfo use (`loadUserGrants`), so group-inherited roles count and a
 * change to a user's roles or groups applies on the next request, not
 * only at the next sign-in.
 */
export async function userMayUseProxyApplication(
  deps: ProxyAccessDeps,
  app: Pick<ProxyApplication, 'allowedRoles' | 'allowedGroups'>,
  user: Pick<User, 'id' | 'realmId'>,
): Promise<boolean> {
  const { allowedRoles, allowedGroups } = app;
  if (allowedRoles.length === 0 && allowedGroups.length === 0) return true;

  if (allowedRoles.length > 0) {
    const grants = await deps.lookups.userGrants(user.id, () =>
      loadUserGrants(deps.prisma, deps.customAttributes, user.id),
    );
    if (matchesAllowedRoles(allowedRoles, grants)) return true;
  }

  if (allowedGroups.length > 0) {
    const chains = await groupChains(deps.prisma, user);
    if (matchesAllowedGroups(allowedGroups, chains)) return true;
  }

  return false;
}

/**
 * Where a launcher sends a browser to open a proxy application: its first
 * allowed return URL that is an absolute http(s) URL, with a trailing `/*`
 * reduced to the page above it (`https://grafana.example.com/*` opens
 * `https://grafana.example.com/`). Null when it has none.
 */
export function proxyLaunchUrl(
  allowedRedirectUris: readonly string[],
): string | null {
  for (const pattern of allowedRedirectUris) {
    const candidate = pattern.endsWith('/*') ? pattern.slice(0, -1) : pattern;
    if (candidate.includes('*')) continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        return url.toString();
      }
    } catch {
      // not a URL: try the next one
    }
  }
  return null;
}
