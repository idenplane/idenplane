import type { PrismaService } from '../prisma/prisma.service.js';
import { loadEffectiveRoles } from '../roles/effective-roles.js';

/**
 * What a token or a userinfo response says about a user's grants: realm and
 * client roles, direct, inherited through groups and contained in composite
 * roles (deduplicated), and custom-attribute claims.
 *
 * Cached per user by CachedLookupsService.userGrants, which drops it when any
 * of those rows change. Every caller loads it with `loadUserGrants`, so the
 * cached value always has this one shape.
 */
export interface UserGrants {
  attributeClaims: Record<string, string>;
  realmRoles: string[];
  resourceAccess: Record<string, { roles: string[] }>;
}

interface AttributeClaimsSource {
  getOidcClaimsForUser(userId: string): Promise<Record<string, string>>;
}

/** Reads a user's grants from the database. */
export async function loadUserGrants(
  prisma: PrismaService,
  attributes: AttributeClaimsSource,
  userId: string,
): Promise<UserGrants> {
  const [attributeClaims, roles] = await Promise.all([
    attributes.getOidcClaimsForUser(userId),
    loadEffectiveRoles(prisma, userId),
  ]);

  const realmRoles = roles.filter((r) => !r.clientId).map((r) => r.name);
  const resourceAccess: Record<string, { roles: string[] }> = {};
  for (const role of roles) {
    if (role.client) {
      (resourceAccess[role.client.clientId] ??= { roles: [] }).roles.push(
        role.name,
      );
    }
  }
  return { attributeClaims, realmRoles, resourceAccess };
}
