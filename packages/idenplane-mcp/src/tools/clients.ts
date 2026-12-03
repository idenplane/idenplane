import { z } from 'zod';
import type { IdenplaneClient } from '../client.js';
import type { ToolGate } from '../access.js';
import { pathSegment } from '../schemas.js';

const ClientSchema = z.object({
  id: z.string(),
  clientId: z.string(),
  name: z.string().optional(),
  description: z.string().optional(),
  enabled: z.boolean().optional(),
  protocol: z.string().optional(),
  publicClient: z.boolean().optional(),
  redirectUris: z.array(z.string()).optional(),
});

/** An OAuth2/OIDC client, inferred from {@link ClientSchema}. */
export type OidcClient = z.infer<typeof ClientSchema>;

/**
 * Registers OAuth2/OIDC client MCP tools through `gate`, each with the admin
 * permission it needs (a tool the key lacks a permission for is not offered):
 *
 * - `list_clients` (read-only) — List all clients registered in a realm.
 * - `create_client` (`[WRITE]`) — Register a new OAuth2/OIDC client in a realm.
 */
export function registerClientTools(gate: ToolGate, client: IdenplaneClient): void {
  gate.needs('clients:read').registerTool(
    'list_clients',
    {
      description:
        'List all OAuth2/OIDC clients registered in a realm. Returns client IDs, names, and configuration.',
      inputSchema: {
        realmName: pathSegment('Realm name to list clients from'),
      },
    },
    async ({ realmName }) => {
      const clients = await client.get<OidcClient[]>(`/admin/realms/${realmName}/clients`);
      return {
        content: [{ type: 'text', text: JSON.stringify(clients, null, 2) }],
      };
    },
  );

  gate.needs('clients:write').registerTool(
    'create_client',
    {
      description:
        '[WRITE] Register a new OAuth2/OIDC client in a realm. Clients represent applications that delegate authentication to Idenplane.',
      inputSchema: {
        realmName: pathSegment('Realm to create the client in'),
        clientId: pathSegment('Unique client identifier (e.g. "my-app", "backend-service")'),
        name: z.string().optional().describe('Human-readable client name'),
        description: z.string().optional().describe('Optional description'),
        publicClient: z
          .boolean()
          .optional()
          .default(false)
          .describe('True for SPAs/native apps that cannot keep a secret (default: false)'),
        redirectUris: z
          .array(z.string())
          .optional()
          .describe('Allowed redirect URIs after authentication'),
      },
    },
    async ({ realmName, clientId, name, description, publicClient, redirectUris }) => {
      const body: Record<string, unknown> = { clientId };
      if (name !== undefined) body['name'] = name;
      if (description !== undefined) body['description'] = description;
      if (publicClient !== undefined) body['publicClient'] = publicClient;
      if (redirectUris !== undefined) body['redirectUris'] = redirectUris;
      const created = await client.post<OidcClient>(`/admin/realms/${realmName}/clients`, body);
      return {
        content: [{ type: 'text', text: JSON.stringify(created, null, 2) }],
      };
    },
  );
}
