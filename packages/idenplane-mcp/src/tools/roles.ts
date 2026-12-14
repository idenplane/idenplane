import { z } from 'zod';
import type { IdenplaneClient } from '../client.js';
import type { ToolGate } from '../access.js';
import { memberPage, pathSegment, resourceName } from '../schemas.js';
import type { UserListResponse } from './users.js';

const RoleSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  composite: z.boolean().optional(),
});

/** A realm role, inferred from {@link RoleSchema}. */
export type Role = z.infer<typeof RoleSchema>;

interface EffectiveRoles {
  realmRoles: string[];
  clientRoles: Record<string, string[]>;
}

/**
 * Registers role MCP tools through `gate`, each with the admin
 * permission it needs (a tool the key lacks a permission for is not offered):
 *
 * Includes role lookup, role holders and user role mappings.
 */
export function registerRoleTools(gate: ToolGate, client: IdenplaneClient): void {
  gate.needs('roles:read').registerTool(
    'list_roles',
    {
      annotations: { title: 'List roles', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: 'List all realm roles defined in a realm.',
      inputSchema: {
        realmName: pathSegment('Realm to list roles from'),
      },
    },
    async ({ realmName }) => {
      const roles = await client.get<Role[]>(`/admin/realms/${realmName}/roles`);
      return {
        content: [{ type: 'text', text: JSON.stringify(roles, null, 2) }],
      };
    },
  );

  gate.needs('roles:read').registerTool(
    'list_role_members',
    {
      annotations: { title: 'List role members', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: 'List users holding a realm role, with pagination. Returns users and the total matching count.',
      inputSchema: {
        realmName: pathSegment('Realm the role belongs to'),
        roleName: resourceName('Realm role name'),
        ...memberPage,
      },
    },
    async ({ realmName, roleName, first, max }) => {
      const page = await client.get<UserListResponse>(
        `/admin/realms/${realmName}/roles/${encodeURIComponent(roleName)}/users`,
        { first: String(first), max: String(max) },
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(page, null, 2) }],
      };
    },
  );

  gate.needs('users:read').registerTool(
    'get_user_roles',
    {
      annotations: { title: 'Get user roles', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: 'Get directly assigned realm roles and effective realm and client roles, including roles inherited through groups and composite roles.',
      inputSchema: {
        realmName: pathSegment('Realm the user belongs to'),
        userId: pathSegment('User ID (UUID)'),
      },
    },
    async ({ realmName, userId }) => {
      const path = `/admin/realms/${realmName}/users/${userId}/role-mappings`;
      const directRoles = await client.get<Role[]>(`${path}/realm`);
      const effectiveRoles = await client.get<EffectiveRoles>(`${path}/effective`);
      return {
        content: [{ type: 'text', text: JSON.stringify({ directRoles, effectiveRoles }, null, 2) }],
      };
    },
  );

  gate.needs('users:write').registerTool(
    'assign_role',
    {
      annotations: { title: 'Assign roles', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        '[WRITE] Assign one or more realm roles to a user. Roles are additive — existing assignments are preserved.',
      inputSchema: {
        realmName: pathSegment('Realm the user and roles belong to'),
        userId: pathSegment('User ID (UUID)'),
        roleNames: z.array(z.string()).min(1).describe('One or more role names to assign'),
      },
    },
    async ({ realmName, userId, roleNames }) => {
      await client.post(`/admin/realms/${realmName}/users/${userId}/role-mappings/realm`, {
        roleNames,
      });
      const assigned = await client.get<Role[]>(
        `/admin/realms/${realmName}/users/${userId}/role-mappings/realm`,
      );
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { userId, allAssignedRoles: assigned.map((r) => r.name) },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  gate.needs('users:write').registerTool(
    'remove_user_roles',
    {
      annotations: { title: 'Remove user roles', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: '[DESTRUCTIVE] Remove one or more directly assigned realm roles from a user. Other assignments are preserved.',
      inputSchema: {
        realmName: pathSegment('Realm the user and roles belong to'),
        userId: pathSegment('User ID (UUID)'),
        roleNames: z.array(z.string()).min(1).describe('One or more role names to remove'),
      },
    },
    async ({ realmName, userId, roleNames }) => {
      const path = `/admin/realms/${realmName}/users/${userId}/role-mappings/realm`;
      await client.delete(path, { roleNames });
      const assigned = await client.get<Role[]>(path);
      return {
        content: [{ type: 'text', text: JSON.stringify({ userId, allAssignedRoles: assigned.map((role) => role.name) }, null, 2) }],
      };
    },
  );
}
