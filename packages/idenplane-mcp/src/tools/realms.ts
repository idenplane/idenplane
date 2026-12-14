import { z } from 'zod';
import type { IdenplaneClient } from '../client.js';
import type { ToolGate } from '../access.js';
import { pathSegment } from '../schemas.js';

const RealmSchema = z.object({
  id: z.string(),
  name: z.string(),
  displayName: z.string().nullable(),
  enabled: z.boolean().optional(),
  createdAt: z.string().optional(),
});

/** A realm, inferred from {@link RealmSchema}. */
export type Realm = z.infer<typeof RealmSchema>;

/**
 * Registers realm MCP tools through `gate`, each with the admin
 * permission it needs (a tool the key lacks a permission for is not offered):
 *
 * - `list_realms` (read-only) — List summaries of the realms the key may access.
 * - `get_realm` (read-only) — Get the full configuration for a specific realm by name.
 * - `create_realm` (`[WRITE]`) — Create a new realm (an isolated tenant namespace
 *   for users, clients, and roles).
 */
export function registerRealmTools(gate: ToolGate, client: IdenplaneClient): void {
  gate.needs().registerTool(
    'list_realms',
    {
      annotations: { title: 'List realms', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        'List realms the key may access. Returns only the id, name, displayName, and enabled status of each realm.',
      inputSchema: {},
    },
    async () => {
      const realms = await client.get<Realm[]>('/admin/realms');
      const summaries = realms.map(({ id, name, displayName, enabled }) => ({ id, name, displayName, enabled }));
      return {
        content: [{ type: 'text', text: JSON.stringify(summaries, null, 2) }],
      };
    },
  );

  gate.needs('realms:read').registerTool(
    'get_realm',
    {
      annotations: { title: 'Get realm', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        'Get details for a specific realm by name. Returns the full realm configuration.',
      inputSchema: {
        realmName: pathSegment('The realm name (slug, not display name)'),
      },
    },
    async ({ realmName }) => {
      const realm = await client.get<Realm>(`/admin/realms/${realmName}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(realm, null, 2) }],
      };
    },
  );

  gate.needsAllRealms('realms:write').registerTool(
    'create_realm',
    {
      annotations: { title: 'Create realm', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        '[WRITE] Create a new realm. A realm is an isolated tenant namespace for users, clients, and roles.',
      inputSchema: {
        name: z.string().describe('Unique realm name (lowercase, no spaces)'),
        displayName: z.string().optional().describe('Human-readable display name'),
        enabled: z
          .boolean()
          .optional()
          .default(true)
          .describe('Whether the realm is enabled (default: true)'),
      },
    },
    async ({ name, displayName, enabled }) => {
      const body: Record<string, unknown> = { name };
      if (displayName !== undefined) body['displayName'] = displayName;
      if (enabled !== undefined) body['enabled'] = enabled;
      const realm = await client.post<Realm>('/admin/realms', body);
      return {
        content: [{ type: 'text', text: JSON.stringify(realm, null, 2) }],
      };
    },
  );
}
