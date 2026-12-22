import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * How many levels of composite roles are followed: a role inside a role
 * inside a role … stops being expanded past this depth. Keycloak has no
 * limit; this one only bounds the work a pathological realm can cause, and
 * no realm built by hand comes close to it.
 */
export const MAX_COMPOSITE_DEPTH = 16;

/** A role as tokens and policies see it: a realm role, or a client's. */
export interface EffectiveRole {
  id: string;
  name: string;
  /** The client's database id, null for a realm role. */
  clientId: string | null;
  /** The client's OAuth client_id, null for a realm role. */
  client: { clientId: string } | null;
}

const ROLE_SELECT = {
  id: true,
  name: true,
  clientId: true,
  client: { select: { clientId: true } },
} as const;

type Db = Pick<PrismaService, 'roleComposite'>;

/**
 * `roles` and every role they contain, transitively: each composite role
 * adds its children, theirs, and so on. Cycle-safe (a role is visited once)
 * and limited to {@link MAX_COMPOSITE_DEPTH} levels. One query per level,
 * and none when `roles` is empty: a realm without composites costs a single
 * query that finds nothing.
 */
export async function expandCompositeRoles(
  prisma: Db,
  roles: EffectiveRole[],
): Promise<EffectiveRole[]> {
  const byId = new Map<string, EffectiveRole>();
  for (const role of roles) if (!byId.has(role.id)) byId.set(role.id, role);
  let frontier = [...byId.keys()];
  for (
    let depth = 0;
    depth < MAX_COMPOSITE_DEPTH && frontier.length > 0;
    depth++
  ) {
    const links =
      (await prisma.roleComposite.findMany({
        where: { parentRoleId: { in: frontier } },
        select: { childRole: { select: ROLE_SELECT } },
      })) ?? [];
    frontier = [];
    for (const { childRole } of links) {
      if (byId.has(childRole.id)) continue;
      byId.set(childRole.id, childRole);
      frontier.push(childRole.id);
    }
  }
  return [...byId.values()];
}

/**
 * The ids of every role one of `roleIds` contains, transitively, `roleIds`
 * included: {@link expandCompositeRoles} by id only.
 */
export async function compositeDescendantIds(
  prisma: Db,
  roleIds: string[],
): Promise<Set<string>> {
  const seen = new Set(roleIds);
  let frontier = [...seen];
  for (
    let depth = 0;
    depth < MAX_COMPOSITE_DEPTH && frontier.length > 0;
    depth++
  ) {
    const links =
      (await prisma.roleComposite.findMany({
        where: { parentRoleId: { in: frontier } },
        select: { childRoleId: true },
      })) ?? [];
    frontier = [];
    for (const { childRoleId } of links) {
      if (seen.has(childRoleId)) continue;
      seen.add(childRoleId);
      frontier.push(childRoleId);
    }
  }
  return seen;
}

/**
 * The ids of every role that contains one of `roleIds`, transitively (the
 * reverse of {@link compositeDescendantIds}), `roleIds` included. Holding
 * any of them means holding one of `roleIds`.
 */
export async function compositeAncestorIds(
  prisma: Db,
  roleIds: string[],
): Promise<Set<string>> {
  const seen = new Set(roleIds);
  let frontier = [...seen];
  for (
    let depth = 0;
    depth < MAX_COMPOSITE_DEPTH && frontier.length > 0;
    depth++
  ) {
    const links =
      (await prisma.roleComposite.findMany({
        where: { childRoleId: { in: frontier } },
        select: { parentRoleId: true },
      })) ?? [];
    frontier = [];
    for (const { parentRoleId } of links) {
      if (seen.has(parentRoleId)) continue;
      seen.add(parentRoleId);
      frontier.push(parentRoleId);
    }
  }
  return seen;
}

/**
 * Whether making `parentId` contain `childId` would close a cycle: the
 * child is the parent, or already contains it (directly or through other
 * roles).
 */
export async function wouldCreateCycle(
  prisma: Db,
  parentId: string,
  childIds: string[],
): Promise<boolean> {
  if (childIds.includes(parentId)) return true;
  return (await compositeDescendantIds(prisma, childIds)).has(parentId);
}

type MembershipDb = Pick<
  PrismaService,
  'roleComposite' | 'userRole' | 'userGroup' | 'group'
>;

/**
 * Every role user `userId` holds: assigned directly, through each group
 * they are in and that group's ancestors, and through composite roles, each
 * once. The one place a user's roles are resolved: tokens, userinfo,
 * introspection, authorization policies and flow conditions all read it
 * (most through `loadUserGrants`).
 *
 * Queries: the direct roles and the memberships together, then one per
 * level of the group tree and one per level of composites.
 */
export async function loadEffectiveRoles(
  prisma: MembershipDb,
  userId: string,
): Promise<EffectiveRole[]> {
  return (await loadEffectiveMemberships(prisma, userId)).roles;
}

/** Also expose the ancestor groups visited during role resolution. */
export async function loadEffectiveMemberships(
  prisma: MembershipDb,
  userId: string,
): Promise<{ roles: EffectiveRole[]; groupIds: Set<string> }> {
  const [userRoles, memberships] = await Promise.all([
    prisma.userRole.findMany({
      where: { userId },
      select: { role: { select: ROLE_SELECT } },
    }),
    prisma.userGroup.findMany({
      where: { userId },
      select: { groupId: true },
    }),
  ]);
  const roles: EffectiveRole[] = userRoles.map((ur) => ur.role);

  // Walk up the group tree a level at a time: a member of a group holds the
  // roles of its ancestors too.
  const visited = new Set<string>();
  let frontier = [...new Set(memberships.map((m) => m.groupId))];
  while (frontier.length > 0) {
    for (const id of frontier) visited.add(id);
    const groups = await prisma.group.findMany({
      where: { id: { in: frontier } },
      select: {
        parentId: true,
        groupRoles: { select: { role: { select: ROLE_SELECT } } },
      },
    });
    frontier = [];
    for (const group of groups) {
      for (const gr of group.groupRoles) roles.push(gr.role);
      if (group.parentId && !visited.has(group.parentId)) {
        frontier.push(group.parentId);
      }
    }
    frontier = [...new Set(frontier)];
  }

  return {
    roles: await expandCompositeRoles(prisma, roles),
    groupIds: visited,
  };
}
