/**
 * The groups claim, as Keycloak's group membership mapper
 * (`oidc-group-membership-mapper`) writes it: the groups the user is a
 * direct member of, under `claim.name`, as a list of group names or, with
 * `full.path`, of paths (`/parent/child`).
 *
 * As in Keycloak, only direct memberships are listed: a member of
 * `/engineering/backend` gets `/engineering/backend` (or `backend`), not
 * `/engineering` too. The roles of parent groups still reach the user's
 * role claims; only this list is direct.
 */

/** Keycloak's mapper type for the groups claim. */
export const GROUP_MEMBERSHIP_MAPPER_TYPE = 'oidc-group-membership-mapper';

/** The optional built-in client scope for direct group memberships. */
export const GROUPS_SCOPE = 'groups';

/** The claim the mapper writes when its config names none. */
export const GROUPS_CLAIM = 'groups';

/** What the mapper is given about each group the user is a member of. */
export interface GroupClaimSource {
  /** The group's name. */
  name: string;
  /** Its path from the top group: `/parent/child`. */
  path: string;
}

/** A switch as stored: Keycloak exports strings, the admin API may get booleans. */
function on(value: unknown): boolean {
  return value === true || value === 'true';
}

/**
 * The claim's name: `claim.name`, or {@link GROUPS_CLAIM} when the config
 * names none.
 */
export function groupsClaimName(config: Record<string, unknown>): string {
  const name = config['claim.name'];
  return typeof name === 'string' && name.trim() ? name.trim() : GROUPS_CLAIM;
}

/**
 * The claim's value: the groups' paths with `full.path` on, their names
 * otherwise (Keycloak reads a missing `full.path` as off), sorted and
 * without repeats. `undefined` when the user is in no group, so the claim
 * is left out, as Keycloak leaves out an empty list.
 */
export function groupsClaimValue(
  groups: GroupClaimSource[],
  config: Record<string, unknown>,
): string[] | undefined {
  if (groups.length === 0) return undefined;
  const fullPath = on(config['full.path']);
  return [...new Set(groups.map((g) => (fullPath ? g.path : g.name)))].sort();
}
