import { z } from 'zod';
import type { IdenplaneClient } from '../client.js';
import type { ToolGate } from '../access.js';
import { pathSegment } from '../schemas.js';
import type { Group } from './groups.js';

const UserSchema = z.object({
  id: z.string(),
  username: z.string(),
  email: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  enabled: z.boolean().optional(),
  passwordChangeRequired: z.boolean().optional(),
  createdAt: z.string(),
});

const UserListResponseSchema = z.object({
  users: z.array(UserSchema),
  total: z.number(),
});

/** A user, inferred from {@link UserSchema}. */
export type User = z.infer<typeof UserSchema>;
/** A paginated user list response, inferred from {@link UserListResponseSchema}. */
export type UserListResponse = z.infer<typeof UserListResponseSchema>;

/**
 * Registers user MCP tools through `gate`, each with the admin
 * permission it needs (a tool the key lacks a permission for is not offered):
 *
 * Includes user profiles, passwords, group memberships and role replacement.
 */
export function registerUserTools(gate: ToolGate, client: IdenplaneClient): void {
  gate.needs('users:read').registerTool(
    'list_users',
    {
      annotations: { title: 'List users', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        'List users in a realm with optional search and pagination. Returns users and the total matching count.',
      inputSchema: {
        realmName: pathSegment('Realm to list users from'),
        search: z.string().optional().describe('Search by username or email (partial match)'),
        limit: z
          .number()
          .int()
          .positive()
          .max(1000)
          .optional()
          .default(50)
          .describe('Max users to return (default: 50, up to 1000)'),
        skip: z.number().int().nonnegative().optional().default(0).describe('Records to skip for pagination (default: 0)'),
      },
    },
    async ({ realmName, search, limit, skip }) => {
      // The admin API pages with first/max.
      const query: Record<string, string | undefined> = {
        max: String(limit ?? 50),
        first: String(skip ?? 0),
        search,
      };
      const result = await client.get<UserListResponse>(
        `/admin/realms/${realmName}/users`,
        query,
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  gate.needs('users:read').registerTool(
    'get_user',
    {
      annotations: { title: 'Get user', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: 'Get full details for a specific user by their ID.',
      inputSchema: {
        realmName: pathSegment('Realm the user belongs to'),
        userId: pathSegment('User ID (UUID)'),
      },
    },
    async ({ realmName, userId }) => {
      const user = await client.get<User>(`/admin/realms/${realmName}/users/${userId}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(user, null, 2) }],
      };
    },
  );

  gate.needs('users:write').registerTool(
    'create_user',
    {
      annotations: { title: 'Create user', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        '[WRITE] Create a user. If an initial password is needed, prefer a temporary password and share it only as needed through a secure channel.',
      inputSchema: {
        realmName: pathSegment('Realm to create the user in'),
        username: z.string().describe('Unique username within the realm'),
        email: z.string().email().optional().describe('User email address'),
        firstName: z.string().optional().describe("User's first name"),
        lastName: z.string().optional().describe("User's last name"),
        password: z.string().optional().describe('Initial password'),
        temporary: z.boolean().optional().describe('Require a password change on next sign-in (default: true if a password is given)'),
        enabled: z
          .boolean()
          .optional()
          .default(true)
          .describe('Whether the account is active (default: true)'),
      },
    },
    async ({ realmName, password, temporary, ...fields }) => {
      const body = password === undefined ? fields : { ...fields, password, temporary: temporary ?? true };
      const user = await client.post<User>(`/admin/realms/${realmName}/users`, body);
      return {
        content: [{ type: 'text', text: JSON.stringify(user, null, 2) }],
      };
    },
  );

  gate.needs('users:write').registerTool(
    'update_user',
    {
      annotations: { title: 'Update user', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        '[DESTRUCTIVE] Update only the provided user fields. Disabling the account also revokes its sessions.',
      inputSchema: {
        realmName: pathSegment('Realm the user belongs to'),
        userId: pathSegment('User ID (UUID)'),
        enabled: z.boolean().optional().describe('Whether the account is active'),
        email: z.union([z.string().email(), z.literal('')]).nullable().optional().describe('Email address, or null to clear it'),
        emailVerified: z.boolean().optional().describe('Whether the email address is verified'),
        firstName: z.string().nullable().optional().describe('First name, or null to clear it'),
        lastName: z.string().nullable().optional().describe('Last name, or null to clear it'),
      },
    },
    async ({ realmName, userId, ...fields }) => {
      const user = await client.patch<User>(`/admin/realms/${realmName}/users/${userId}`, fields);
      return {
        content: [{ type: 'text', text: JSON.stringify(user, null, 2) }],
      };
    },
  );

  gate.needs('users:write').registerTool(
    'delete_user',
    {
      annotations: { title: 'Delete user', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: '[DESTRUCTIVE] Permanently delete a user from a realm.',
      inputSchema: {
        realmName: pathSegment('Realm the user belongs to'),
        userId: pathSegment('User ID (UUID) to delete'),
      },
    },
    async ({ realmName, userId }) => {
      await client.delete(`/admin/realms/${realmName}/users/${userId}`);
      return {
        content: [{ type: 'text', text: JSON.stringify({ deleted: true, userId }, null, 2) }],
      };
    },
  );

  gate.needs('users:write').registerTool(
    'set_user_password',
    {
      annotations: { title: 'Set user password', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      description:
        '[DESTRUCTIVE] Reset a user’s password and revoke their sessions. Prefer a temporary password and avoid repeating it. Share it only as needed through a secure channel.',
      inputSchema: {
        realmName: pathSegment('Realm the user belongs to'),
        userId: pathSegment('User ID (UUID)'),
        password: z.string().min(8).describe('New password'),
        temporary: z.boolean().default(true).describe('Require a password change on next sign-in (default: true)'),
      },
    },
    async ({ realmName, userId, password, temporary }) => {
      await client.put(`/admin/realms/${realmName}/users/${userId}/reset-password`, { password, temporary });
      return {
        content: [{ type: 'text', text: JSON.stringify({ userId, passwordUpdated: true, temporary }, null, 2) }],
      };
    },
  );

  gate.needs('users:read').registerTool(
    'list_user_groups',
    {
      annotations: { title: 'List user groups', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: 'List the groups a user belongs to directly.',
      inputSchema: {
        realmName: pathSegment('Realm the user belongs to'),
        userId: pathSegment('User ID (UUID)'),
      },
    },
    async ({ realmName, userId }) => {
      const groups = await client.get<Group[]>(`/admin/realms/${realmName}/users/${userId}/groups`);
      return {
        content: [{ type: 'text', text: JSON.stringify(groups, null, 2) }],
      };
    },
  );

  gate.needs('users:write').registerTool(
    'set_user_roles',
    {
      annotations: { title: 'Replace user roles', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      description:
        '[DESTRUCTIVE] Replace the complete set of realm roles for a user. Removes all existing role assignments and adds the specified roles. Pass an empty array to strip all roles.',
      inputSchema: {
        realmName: pathSegment('Realm the user belongs to'),
        userId: pathSegment('User ID (UUID)'),
        roleNames: z
          .array(z.string())
          .describe('Complete list of role names to assign (replaces existing assignments)'),
      },
    },
    async ({ realmName, userId, roleNames }) => {
      const existingRoles = await client.get<Array<{ name: string }>>(
        `/admin/realms/${realmName}/users/${userId}/role-mappings/realm`,
      );
      if (existingRoles.length > 0) {
        await client.delete(
          `/admin/realms/${realmName}/users/${userId}/role-mappings/realm`,
          { roleNames: existingRoles.map((r) => r.name) },
        );
      }
      if (roleNames.length > 0) {
        await client.post(`/admin/realms/${realmName}/users/${userId}/role-mappings/realm`, {
          roleNames,
        });
      }
      const updated = await client.get<Array<{ name: string }>>(
        `/admin/realms/${realmName}/users/${userId}/role-mappings/realm`,
      );
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { userId, assignedRoles: updated.map((r) => r.name) },
              null,
              2,
            ),
          },
        ],
      };
    },
  );
}
