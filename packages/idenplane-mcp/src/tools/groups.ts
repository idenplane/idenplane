import { z } from 'zod';
import type { IdenplaneClient } from '../client.js';
import type { ToolGate } from '../access.js';
import { memberPage, pathSegment } from '../schemas.js';
import type { User } from './users.js';

const GroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  parentId: z.string().nullable(),
});

/** A group, inferred from {@link GroupSchema}. */
export type Group = z.infer<typeof GroupSchema>;

/**
 * Registers group MCP tools through `gate`, each with the admin
 * permission it needs (a tool the key lacks a permission for is not offered):
 *
 * - `list_groups` (read-only) — List all groups defined in a realm.
 * - `get_group` (read-only) — Get full details for a specific group by ID.
 * - `list_group_members` (read-only) — List direct members of a group with pagination.
 * - `create_group` (`[WRITE]`) — Create a new group, optionally nested under a parent group.
 * - `update_group` (`[WRITE]`) — Update a group's mutable fields; omitted fields are left as-is.
 * - `delete_group` (`[DESTRUCTIVE]`) — Delete a group. Cannot be undone.
 * - `add_group_member` (`[WRITE]`) — Add a user to a group.
 * - `remove_group_member` (`[DESTRUCTIVE]`) — Remove a user from a group.
 */
export function registerGroupTools(gate: ToolGate, client: IdenplaneClient): void {
  gate.needs('groups:read').registerTool(
    'list_groups',
    {
      annotations: { title: 'List groups', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: 'List all groups defined in a realm.',
      inputSchema: {
        realmName: pathSegment('Realm to list groups from'),
      },
    },
    async ({ realmName }) => {
      const groups = await client.get<Group[]>(`/admin/realms/${realmName}/groups`);
      return {
        content: [{ type: 'text', text: JSON.stringify(groups, null, 2) }],
      };
    },
  );

  gate.needs('groups:read').registerTool(
    'get_group',
    {
      annotations: { title: 'Get group', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: 'Get full details for a specific group by its ID.',
      inputSchema: {
        realmName: pathSegment('Realm the group belongs to'),
        groupId: pathSegment('Group ID (UUID)'),
      },
    },
    async ({ realmName, groupId }) => {
      const group = await client.get<Group>(`/admin/realms/${realmName}/groups/${groupId}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(group, null, 2) }],
      };
    },
  );

  gate.needs('groups:read').registerTool(
    'list_group_members',
    {
      annotations: { title: 'List group members', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: 'List direct members of a group, with pagination.',
      inputSchema: {
        realmName: pathSegment('Realm the group belongs to'),
        groupId: pathSegment('Group ID (UUID)'),
        ...memberPage,
      },
    },
    async ({ realmName, groupId, first, max }) => {
      const members = await client.get<User[]>(
        `/admin/realms/${realmName}/groups/${groupId}/members`,
        { first: String(first), max: String(max) },
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(members, null, 2) }],
      };
    },
  );

  gate.needs('groups:write').registerTool(
    'create_group',
    {
      annotations: { title: 'Create group', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        '[WRITE] Create a new group in a realm. Name is required. Pass parentId to nest the group under an existing group.',
      inputSchema: {
        realmName: pathSegment('Realm to create the group in'),
        name: z.string().describe('Unique group name within the realm'),
        description: z.string().optional().describe('Group description'),
        parentId: z.string().optional().describe('Parent group ID (UUID) to nest this group under'),
      },
    },
    async ({ realmName, name, description, parentId }) => {
      const body: Record<string, unknown> = { name };
      if (description !== undefined) body['description'] = description;
      if (parentId !== undefined) body['parentId'] = parentId;
      const group = await client.post<Group>(`/admin/realms/${realmName}/groups`, body);
      return {
        content: [{ type: 'text', text: JSON.stringify(group, null, 2) }],
      };
    },
  );

  gate.needs('groups:write').registerTool(
    'update_group',
    {
      annotations: { title: 'Update group', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        '[WRITE] Update a group. Only the provided fields are changed; omitted fields are left as-is.',
      inputSchema: {
        realmName: pathSegment('Realm the group belongs to'),
        groupId: pathSegment('Group ID (UUID)'),
        name: z.string().optional().describe('New group name'),
        description: z.string().optional().describe('New group description'),
        parentId: z.string().optional().describe('New parent group ID (UUID)'),
      },
    },
    async ({ realmName, groupId, name, description, parentId }) => {
      const body: Record<string, unknown> = {};
      if (name !== undefined) body['name'] = name;
      if (description !== undefined) body['description'] = description;
      if (parentId !== undefined) body['parentId'] = parentId;
      const group = await client.put<Group>(
        `/admin/realms/${realmName}/groups/${groupId}`,
        body,
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(group, null, 2) }],
      };
    },
  );

  gate.needs('groups:write').registerTool(
    'delete_group',
    {
      annotations: { title: 'Delete group', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: '[DESTRUCTIVE] Delete a group from a realm. This cannot be undone.',
      inputSchema: {
        realmName: pathSegment('Realm the group belongs to'),
        groupId: pathSegment('Group ID (UUID) to delete'),
      },
    },
    async ({ realmName, groupId }) => {
      await client.delete(`/admin/realms/${realmName}/groups/${groupId}`);
      return {
        content: [{ type: 'text', text: JSON.stringify({ deleted: true, groupId }, null, 2) }],
      };
    },
  );

  gate.needs('users:write').registerTool(
    'add_group_member',
    {
      annotations: { title: 'Add group member', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: '[WRITE] Add a user to a group.',
      inputSchema: {
        realmName: pathSegment('Realm the user and group belong to'),
        userId: pathSegment('User ID (UUID) to add'),
        groupId: pathSegment('Group ID (UUID) to add the user to'),
      },
    },
    async ({ realmName, userId, groupId }) => {
      await client.post(`/admin/realms/${realmName}/users/${userId}/groups/${groupId}`);
      return {
        content: [{ type: 'text', text: JSON.stringify({ added: true, userId, groupId }, null, 2) }],
      };
    },
  );

  gate.needs('users:write').registerTool(
    'remove_group_member',
    {
      annotations: { title: 'Remove group member', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: '[DESTRUCTIVE] Remove a user from a group.',
      inputSchema: {
        realmName: pathSegment('Realm the user and group belong to'),
        userId: pathSegment('User ID (UUID) to remove'),
        groupId: pathSegment('Group ID (UUID) to remove the user from'),
      },
    },
    async ({ realmName, userId, groupId }) => {
      await client.delete(`/admin/realms/${realmName}/users/${userId}/groups/${groupId}`);
      return {
        content: [
          { type: 'text', text: JSON.stringify({ removed: true, userId, groupId }, null, 2) },
        ],
      };
    },
  );
}
