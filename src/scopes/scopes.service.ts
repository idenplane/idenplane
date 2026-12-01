import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { OIDC_SCOPES, SUPPORTED_SCOPES } from './scopes.constants.js';
import {
  ORGANIZATION_SCOPE,
  baseScopeName,
  isOrganizationScope,
  requestedOrganizations,
  type OrganizationClaimSource,
} from './organization-scope.js';

@Injectable()
export class ScopesService {
  private readonly logger = new Logger(ScopesService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Parse a space-delimited scope string, filter to only recognized scopes,
   * and return the validated set.
   */
  parseAndValidate(scopeString?: string): string[] {
    if (!scopeString) return [];
    const requested = scopeString.split(' ').filter(Boolean);
    return requested.filter(
      (s) => SUPPORTED_SCOPES.includes(s) || isOrganizationScope(s),
    );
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
    const effective = new Set(defaultNames);
    for (const s of requestedScopes) {
      if (optionalNames.includes(s)) {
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
   * `scopes` without its organization scopes unless the client has the
   * `organization` client scope assigned (default or optional): the claim
   * is opt-in per client, on every grant, not only where /authorize
   * merges the client's scopes. Queries only when an organization scope
   * is there.
   */
  async withoutUnassignedOrganizationScopes(
    realmId: string,
    clientId: string,
    scopes: string[],
  ): Promise<string[]> {
    if (!scopes.some(isOrganizationScope)) return scopes;
    const where = {
      client: { realmId, clientId },
      clientScope: { name: ORGANIZATION_SCOPE },
    };
    const [asDefault, asOptional] = await Promise.all([
      this.prisma.clientDefaultScope.count({ where }),
      this.prisma.clientOptionalScope.count({ where }),
    ]);
    return asDefault + asOptional > 0
      ? scopes
      : scopes.filter((s) => !isOrganizationScope(s));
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
