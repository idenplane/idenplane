/**
 * The `organization` client scope and its claim, as Keycloak has them
 * (Keycloak 26 organizations):
 *
 * - `organization`: the user's organizations;
 * - `organization:*`: the same, said explicitly;
 * - `organization:<alias>`: that one organization, when the user is a
 *   member of it (the claim is left out otherwise).
 *
 * An organization's alias is its `slug`. Unlike Keycloak, a plain
 * `organization` never stops the sign-in to ask which organization to use:
 * it is answered with all of them, as `organization:*` is.
 */

/** The name of the client scope, and the stem of its parameterised forms. */
export const ORGANIZATION_SCOPE = 'organization';

/** Keycloak's mapper type for the `organization` claim. */
export const ORGANIZATION_MAPPER_TYPE = 'oidc-organization-membership-mapper';

/** The claim the mapper writes when its config names none. */
export const ORGANIZATION_CLAIM = 'organization';

/** An organization alias as `CreateOrganizationDto` accepts a slug, or `*`. */
const ORGANIZATION_SCOPE_PATTERN =
  /^organization:(\*|[a-z0-9][a-z0-9-]{0,62}[a-z0-9])$/;

/** Whether `scope` is `organization` or one of its parameterised forms. */
export function isOrganizationScope(scope: string): boolean {
  return scope === ORGANIZATION_SCOPE || ORGANIZATION_SCOPE_PATTERN.test(scope);
}

/**
 * The client scope a requested scope value belongs to: `organization` for
 * `organization:<alias>`, the value itself for any other.
 */
export function baseScopeName(scope: string): string {
  return isOrganizationScope(scope) ? ORGANIZATION_SCOPE : scope;
}

/**
 * Which of the user's organizations the granted scopes ask for: every one
 * (`'all'`), or those whose alias is listed. `organization:<alias>` narrows
 * to the aliases named, even beside a plain `organization` (which a client
 * with the scope as a default always has); `organization:*` asks for every
 * one. A plain `organization` alone, or no organization scope at all (a
 * mapper an admin put on another scope), means every one.
 */
export function requestedOrganizations(scopes: string[]): 'all' | string[] {
  const aliases: string[] = [];
  for (const scope of scopes) {
    if (!isOrganizationScope(scope) || scope === ORGANIZATION_SCOPE) continue;
    const alias = scope.slice(ORGANIZATION_SCOPE.length + 1);
    if (alias === '*') return 'all';
    aliases.push(alias);
  }
  return aliases.length === 0 ? 'all' : [...new Set(aliases)];
}

/** What the mapper is given about each organization of the user. */
export interface OrganizationClaimSource {
  id: string;
  /** The organization's slug. */
  alias: string;
  name: string;
}

/** A switch as stored: Keycloak exports strings, the admin API may get booleans. */
function on(value: unknown): boolean {
  return value === true || value === 'true';
}

/**
 * The `organization` claim, in Keycloak's format: a list of aliases; or,
 * with `addOrganizationId` (or `addOrganizationAttributes`) on, an object
 * keyed by alias whose values carry the `id` (and the `name`: Idenplane
 * organizations have no custom attributes). `undefined` when the user has
 * no organization to show, so the claim is left out.
 */
export function organizationClaimValue(
  organizations: OrganizationClaimSource[],
  config: Record<string, unknown>,
): string[] | Record<string, Record<string, unknown>> | undefined {
  if (organizations.length === 0) return undefined;
  const addId = on(config['addOrganizationId']);
  const addAttributes = on(config['addOrganizationAttributes']);
  if (!addId && !addAttributes) return organizations.map((o) => o.alias);
  return Object.fromEntries(
    organizations.map((o) => [
      o.alias,
      {
        ...(addId ? { id: o.id } : {}),
        ...(addAttributes ? { name: o.name } : {}),
      },
    ]),
  );
}

/**
 * The built-in `organization` client scope a realm gets: assigned to no
 * client, so no token changes until an admin assigns it to a client (as a
 * default scope, always; as an optional one, when the client asks for it).
 */
export const ORGANIZATION_SCOPE_DEFINITION = {
  name: ORGANIZATION_SCOPE,
  description: 'Organization membership (the organization claim)',
  mappers: [
    {
      name: 'organization',
      mapperType: ORGANIZATION_MAPPER_TYPE,
      config: {
        'claim.name': ORGANIZATION_CLAIM,
        'access.token.claim': 'true',
        'id.token.claim': 'true',
        'userinfo.token.claim': 'true',
        addOrganizationId: 'false',
        addOrganizationAttributes: 'false',
      },
    },
  ],
};
