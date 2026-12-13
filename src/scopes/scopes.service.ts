import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import { OIDC_SCOPES, SUPPORTED_SCOPES } from './scopes.constants.js';
import {
  InvalidScopeError,
  isBuiltInScope,
  isTokenClientScope,
  splitScopes,
} from './scope-names.js';
import {
  ORGANIZATION_SCOPE,
  baseScopeName,
  isOrganizationScope,
  requestedOrganizations,
  type OrganizationClaimSource,
} from './organization-scope.js';
import type { GroupClaimSource } from './group-membership-claim.js';

/**
 * How many parents a group path follows, at most: a deeper tree (or a
 * cycle, which the admin API does not let anyone make) stops there.
 */
const MAX_GROUP_DEPTH = 32;

/**
 * The client scopes a client may be granted, by name: its default scopes
 * (always granted, as in Keycloak) and its optional ones (granted when
 * requested). Built-in scopes that are not OIDC scopes (`web-origins`) are
 * left out: they never appear in a token's `scope`.
 */
export interface ClientScopeNames {
  defaults: string[];
  optional: string[];
}

@Injectable()
export class ScopesService {
  private readonly logger = new Logger(ScopesService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly lookups?: CachedLookupsService,
  ) {}

  /**
   * Parse a space-delimited scope string, filter to only recognized scopes,
   * and return the validated set.
   */
  parseAndValidate(scopeString?: string): string[] {
    if (!scopeString) return [];
    const requested = scopeString.split(' ').filter(Boolean);
    return requested.filter((s) => SUPPORTED_SCOPES.includes(s));
  }

  /**
   * The scopes a token of the client gets for `scopeString`:
   *
   * - the built-in OIDC scopes it names, as before 0.19.0 (one the client
   *   cannot have is dropped later by the grant, as `offline_access` is);
   * - the other scopes it names that are assigned to the client, as default
   *   or optional client scopes;
   * - the client's other default client scopes, requested or not, as
   *   Keycloak grants them.
   *
   * A requested name that is a client scope of the realm but not assigned to
   * the client is refused with {@link InvalidScopeError} when `strict` (a
   * new request: authorization, password, client credentials), and dropped
   * otherwise (a code, device code or refresh token issued before the
   * assignment was removed). A name that is no client scope of the realm is
   * dropped, as before: RFC 6749 §3.3 lets the server ignore what it does not
   * know, and the token response's `scope` says what was granted.
   *
   * `organization:<alias>` and `organization:*` are the `organization`
   * client scope with a parameter: they are granted, as named, when that
   * scope is assigned to the client, and refused like it otherwise. The
   * alias only narrows the `organization` claim.
   */
  async resolveClientScopes(
    client: { id: string; realmId: string },
    scopeString: string | undefined,
    options: { strict?: boolean } = {},
  ): Promise<string[]> {
    const requested = splitScopes(scopeString);
    const assigned = await this.clientScopeNames(client.id);
    const allowed = new Set([...assigned.defaults, ...assigned.optional]);

    const granted: string[] = [];
    const refused: string[] = [];
    for (const name of requested) {
      if (isBuiltInScope(name) || allowed.has(baseScopeName(name))) {
        granted.push(name);
      } else refused.push(name);
    }
    for (const name of assigned.defaults) {
      if (!isBuiltInScope(name) && !granted.includes(name)) granted.push(name);
    }

    if (options.strict && refused.length > 0) {
      const realmScopes = new Set(await this.realmScopeNames(client.realmId));
      const known = refused.filter((name) =>
        realmScopes.has(baseScopeName(name)),
      );
      if (known.length > 0) throw new InvalidScopeError(known);
    }
    return granted;
  }

  /** {@link ClientScopeNames} of a client, from the in-process cache. */
  async clientScopeNames(clientDbId: string): Promise<ClientScopeNames> {
    const load = async (): Promise<ClientScopeNames> => {
      const select = { clientScope: { select: { name: true, builtIn: true } } };
      const [defaults, optional] = await Promise.all([
        this.prisma.clientDefaultScope.findMany({
          where: { clientId: clientDbId },
          select,
        }),
        this.prisma.clientOptionalScope.findMany({
          where: { clientId: clientDbId },
          select,
        }),
      ]);
      const names = (rows: typeof defaults) =>
        rows
          .map((r) => r.clientScope)
          .filter(isTokenClientScope)
          .map((s) => s.name);
      return { defaults: names(defaults), optional: names(optional) };
    };
    return this.lookups ? this.lookups.clientScopes(clientDbId, load) : load();
  }

  /**
   * The scopes a realm's discovery document lists: the built-in OIDC scopes,
   * then the realm's other client scopes by name.
   */
  async realmScopeNames(realmId: string): Promise<string[]> {
    const load = async (): Promise<string[]> => {
      const scopes = await this.prisma.clientScope.findMany({
        where: { realmId },
        select: { name: true, builtIn: true },
        orderBy: { name: 'asc' },
      });
      return [
        ...SUPPORTED_SCOPES,
        ...scopes
          .filter((s) => isTokenClientScope(s) && !isBuiltInScope(s.name))
          .map((s) => s.name),
      ];
    };
    return this.lookups ? this.lookups.realmScopeNames(realmId, load) : load();
  }

  /**
   * Given a set of granted scopes, return the flat set of claim names
   * the user is entitled to receive.
   */
  getClaimsForScopes(scopes: string[]): Set<string> {
    const claims = new Set<string>();
    for (const scope of scopes) {
      const scopeClaims = OIDC_SCOPES[scope];
      if (scopeClaims) {
        for (const c of scopeClaims) claims.add(c);
      }
    }
    return claims;
  }

  /**
   * Check whether the requested scopes include 'openid',
   * which triggers ID token issuance.
   */
  hasOpenidScope(scopes: string[]): boolean {
    return scopes.includes('openid');
  }

  /**
   * Convert scopes array back to a space-delimited string.
   */
  toString(scopes: string[]): string {
    return scopes.join(' ');
  }

  /**
   * Get all effective scopes for a client (default + requested optional).
   * Returns the scope names that the client is allowed to use.
   */
  async getClientEffectiveScopes(
    clientDbId: string,
    realmId: string,
    requestedScopes: string[],
  ): Promise<string[]> {
    // Get default scopes (always included)
    const defaultScopes = await this.prisma.clientDefaultScope.findMany({
      where: { clientId: clientDbId },
      include: { clientScope: true },
    });
    const defaultNames = defaultScopes.map((ds) => ds.clientScope.name);

    // Get optional scopes (only if requested)
    const optionalScopes = await this.prisma.clientOptionalScope.findMany({
      where: { clientId: clientDbId },
      include: { clientScope: true },
    });
    const optionalNames = optionalScopes.map((os) => os.clientScope.name);

    // Combine: all defaults + any requested scopes that are in optional.
    // `organization:<alias>` is the `organization` scope with a parameter:
    // granted when that scope is assigned, as a default or an optional one.
    // Imports can omit every built-in assignment. Keep their requested
    // OIDC scopes, but respect assignments when a client has any.
    const hasBuiltInAssignments =
      defaultNames.some(isBuiltInScope) || optionalNames.some(isBuiltInScope);
    const effective = new Set(defaultNames);
    for (const s of requestedScopes) {
      if (
        optionalNames.includes(s) ||
        (!hasBuiltInAssignments && isBuiltInScope(s))
      ) {
        effective.add(s);
      } else if (
        isOrganizationScope(s) &&
        (optionalNames.includes(ORGANIZATION_SCOPE) ||
          defaultNames.includes(ORGANIZATION_SCOPE))
      ) {
        effective.add(s);
      }
    }

    return [...effective];
  }

  /**
   * Fetch protocol mappers for a set of scope names in a realm.
   */
  async getScopeMappers(scopeNames: string[], realmId: string) {
    if (scopeNames.length === 0) return [];

    const scopes = await this.prisma.clientScope.findMany({
      where: {
        realmId,
        name: { in: [...new Set(scopeNames.map(baseScopeName))] },
      },
      include: { protocolMappers: true },
    });

    return scopes.flatMap((s) => s.protocolMappers);
  }

  /**
   * The groups the user is a direct member of in the realm, for the groups
   * claim: each with its name and its path from the top group
   * (`/parent/child`). Parent groups are read level by level, one query
   * per level. Empty (the claim is left out) when the user is in no group,
   * or when they cannot be loaded (logged).
   */
  async groupsForClaim(
    realmId: string,
    userId: string,
  ): Promise<GroupClaimSource[]> {
    try {
      const memberships = await this.prisma.userGroup.findMany({
        where: { userId, group: { realmId } },
        select: {
          group: { select: { id: true, name: true, parentId: true } },
        },
      });
      const groups = new Map<
        string,
        { name: string; parentId: string | null }
      >();
      for (const { group } of memberships) groups.set(group.id, group);

      let missing = parentsToLoad(groups, [...groups.keys()]);
      for (let depth = 0; missing.length > 0; depth++) {
        if (depth >= MAX_GROUP_DEPTH) break;
        const parents = await this.prisma.group.findMany({
          where: { id: { in: missing }, realmId },
          select: { id: true, name: true, parentId: true },
        });
        for (const parent of parents) groups.set(parent.id, parent);
        missing = parentsToLoad(
          groups,
          parents.map((p) => p.id),
        );
      }

      return memberships
        .map(({ group }) => ({
          name: group.name,
          path: groupPath(groups, group.id),
        }))
        .sort((a, b) => a.path.localeCompare(b.path));
    } catch (err) {
      this.logger.warn(
        `Could not load the groups of a user in realm ${realmId}; ` +
          `the groups claim is left out ` +
          `(${err instanceof Error ? err.name : typeof err})`,
      );
      return [];
    }
  }

  /**
   * The user's organizations the `organization` claim shows for `scopes`:
   * enabled ones, in the realm, narrowed to `organization:<alias>` when
   * asked for. Empty (the claim is left out) when the user is a member of
   * none of them, or when they cannot be loaded (logged).
   */
  async organizationsForClaim(
    realmId: string,
    userId: string,
    scopes: string[],
  ): Promise<OrganizationClaimSource[]> {
    const wanted = requestedOrganizations(scopes);
    try {
      const memberships = await this.prisma.organizationMember.findMany({
        where: {
          userId,
          organization: {
            realmId,
            enabled: true,
            ...(wanted === 'all' ? {} : { slug: { in: wanted } }),
          },
        },
        select: {
          organization: { select: { id: true, slug: true, name: true } },
        },
      });
      return memberships
        .map(({ organization: o }) => ({
          id: o.id,
          alias: o.slug,
          name: o.name,
        }))
        .sort((a, b) => a.alias.localeCompare(b.alias));
    } catch (err) {
      this.logger.warn(
        `Could not load the organizations of a user in realm ${realmId}; ` +
          `the organization claim is left out ` +
          `(${err instanceof Error ? err.name : typeof err})`,
      );
      return [];
    }
  }
}

/** The parents of `ids` that are not in `groups` yet. */
function parentsToLoad(
  groups: Map<string, { parentId: string | null }>,
  ids: string[],
): string[] {
  const missing = new Set<string>();
  for (const id of ids) {
    const parentId = groups.get(id)?.parentId;
    if (parentId && !groups.has(parentId)) missing.add(parentId);
  }
  return [...missing];
}

/**
 * `/top/.../name` for the group `id`, following the parents in `groups`.
 * A parent that is not there (deeper than {@link MAX_GROUP_DEPTH}, or
 * deleted meanwhile) ends the path; a cycle is followed only once.
 */
function groupPath(
  groups: Map<string, { name: string; parentId: string | null }>,
  id: string,
): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let next: string | null = id;
  while (next && !seen.has(next) && names.length <= MAX_GROUP_DEPTH) {
    const group = groups.get(next);
    if (!group) break;
    seen.add(next);
    names.unshift(group.name);
    next = group.parentId;
  }
  return `/${names.join('/')}`;
}
