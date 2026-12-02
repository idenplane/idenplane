import type { Prisma, PrismaClient } from '@prisma/client';
import {
  ADMIN_ROLES,
  MASTER_REALM,
} from '../admin-rbac/admin-access-policy.js';
import {
  expandCompositeRoles,
  type EffectiveRole,
} from '../roles/effective-roles.js';
import { isProfileField, type IdpMapperSettings } from './idp-mappers.js';

type Db = PrismaClient | Prisma.TransactionClient;

/** What a mapper's target names in the realm. */
export type MapperTarget =
  | {
      kind: 'role';
      roleId: string;
      roleName: string;
      /** The client's clientId, for a client role. */
      clientId: string | null;
    }
  | { kind: 'group'; groupId: string }
  | { kind: 'profile'; field: 'firstName' | 'lastName' }
  | { kind: 'attribute'; attributeId: string; name: string };

const isAdminRoleName = (name: string) =>
  (ADMIN_ROLES as readonly string[]).includes(name);

/** A role as composite expansion reads it. */
const ROLE_SELECT = {
  id: true,
  name: true,
  clientId: true,
  client: { select: { clientId: true } },
} as const;

/**
 * The role, group or attribute a mapper names, or why it cannot be used:
 * it does not exist in the realm, or (in the master realm) it would give
 * admin console access. Mappers never grant that: an admin role, a role
 * that contains one (a composite role, at any depth), or a group that
 * carries either (directly or through a parent group), is refused when the
 * mapper is saved and skipped at sign-in.
 */
export async function resolveMapperTarget(
  db: Db,
  realm: { id: string; name: string },
  mapper: Pick<IdpMapperSettings, 'mapperType' | 'target' | 'targetClientId'>,
): Promise<{ ok: true; target: MapperTarget } | { ok: false; error: string }> {
  const master = realm.name === MASTER_REALM;
  switch (mapper.mapperType) {
    case 'role': {
      let clientUuid: string | null = null;
      if (mapper.targetClientId) {
        const client = await db.client.findUnique({
          where: {
            realmId_clientId: {
              realmId: realm.id,
              clientId: mapper.targetClientId,
            },
          },
          select: { id: true },
        });
        if (!client) {
          return {
            ok: false,
            error: `client '${mapper.targetClientId}' not found`,
          };
        }
        clientUuid = client.id;
      }
      const role = await db.role.findFirst({
        where: { realmId: realm.id, clientId: clientUuid, name: mapper.target },
        select: { id: true, name: true },
      });
      if (!role) {
        return {
          ok: false,
          error: mapper.targetClientId
            ? `role '${mapper.target}' not found on client '${mapper.targetClientId}'`
            : `realm role '${mapper.target}' not found`,
        };
      }
      const adminRole = master
        ? await containedAdminRole(db, [
            { ...role, clientId: clientUuid, client: null },
          ])
        : null;
      if (adminRole) {
        return {
          ok: false,
          error:
            adminRole === role.name && !clientUuid
              ? `role '${role.name}' gives admin console access; identity provider mappers never grant it`
              : `role '${role.name}' contains '${adminRole}', which gives admin console access; identity provider mappers never grant it`,
        };
      }
      return {
        ok: true,
        target: {
          kind: 'role',
          roleId: role.id,
          roleName: role.name,
          clientId: mapper.targetClientId ?? null,
        },
      };
    }
    case 'group': {
      const group = await db.group.findFirst({
        where: { realmId: realm.id, name: mapper.target },
        select: { id: true },
      });
      if (!group) {
        return { ok: false, error: `group '${mapper.target}' not found` };
      }
      if (master && (await groupGrantsAdminRole(db, group.id))) {
        return {
          ok: false,
          error: `group '${mapper.target}' gives admin console access; identity provider mappers never grant it`,
        };
      }
      return { ok: true, target: { kind: 'group', groupId: group.id } };
    }
    case 'attribute': {
      if (isProfileField(mapper.target)) {
        return { ok: true, target: { kind: 'profile', field: mapper.target } };
      }
      const attribute = await db.customAttribute.findFirst({
        where: { realmId: realm.id, name: mapper.target },
        select: { id: true, name: true },
      });
      if (!attribute) {
        return {
          ok: false,
          error: `'${mapper.target}' is neither firstName, lastName nor a custom attribute of the realm`,
        };
      }
      return {
        ok: true,
        target: {
          kind: 'attribute',
          attributeId: attribute.id,
          name: attribute.name,
        },
      };
    }
  }
}

/**
 * The master realm admin role among `roles` and the roles they contain
 * (composite roles, expanded as tokens expand them), or null. A composite
 * role contains roles of its own realm only, so in the master realm a realm
 * role named like an admin role is the admin role.
 */
async function containedAdminRole(
  db: Db,
  roles: EffectiveRole[],
): Promise<string | null> {
  if (roles.length === 0) return null;
  const all = await expandCompositeRoles(db, roles);
  return (
    all.find((r) => r.clientId === null && isAdminRoleName(r.name))?.name ??
    null
  );
}

/**
 * Whether the group, or one of its parents, carries an admin role, or a
 * role that contains one.
 */
async function groupGrantsAdminRole(db: Db, groupId: string): Promise<boolean> {
  const roles: EffectiveRole[] = [];
  const seen = new Set<string>();
  let current: string | null = groupId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const group: {
      parentId: string | null;
      groupRoles: { role: EffectiveRole }[];
    } | null = await db.group.findUnique({
      where: { id: current },
      select: {
        parentId: true,
        groupRoles: { select: { role: { select: ROLE_SELECT } } },
      },
    });
    if (!group) break;
    for (const gr of group.groupRoles) roles.push(gr.role);
    current = group.parentId;
  }
  return (await containedAdminRole(db, roles)) !== null;
}

/** The id a grant row records for a target. */
export function grantTargetId(target: MapperTarget): string {
  switch (target.kind) {
    case 'role':
      return target.roleId;
    case 'group':
      return target.groupId;
    case 'profile':
      return target.field;
    case 'attribute':
      return target.attributeId;
  }
}
