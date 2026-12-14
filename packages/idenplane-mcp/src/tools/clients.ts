import { z } from 'zod';
import type { IdenplaneClient } from '../client.js';
import type { ToolGate } from '../access.js';
import { pathSegment, resourceName } from '../schemas.js';

const ClientSchema = z.object({
  id: z.string(),
  clientId: z.string(),
  name: z.string().nullable(),
  description: z.string().nullable(),
  enabled: z.boolean().optional(),
  clientType: z.enum(['CONFIDENTIAL', 'PUBLIC']),
  redirectUris: z.array(z.string()).optional(),
  webOrigins: z.array(z.string()).optional(),
  postLogoutRedirectUris: z.array(z.string()).optional(),
});

/** An OAuth2/OIDC client, inferred from {@link ClientSchema}. */
export type OidcClient = z.infer<typeof ClientSchema>;

const clientUrls = {
  redirectUris: z.array(z.string()).optional().describe('Allowed redirect URIs after authentication'),
  webOrigins: z.array(z.string()).optional().describe('Allowed browser origins for CORS'),
  postLogoutRedirectUris: z.array(z.string()).optional().describe('Allowed redirect URIs after logout'),
};

/**
 * Registers OAuth2/OIDC client MCP tools through `gate`, each with the admin
 * permission it needs (a tool the key lacks a permission for is not offered):
 *
 * Includes client lookup, registration, configuration and deletion.
 */
export function registerClientTools(gate: ToolGate, client: IdenplaneClient): void {
  gate.needs('clients:read').registerTool(
    'list_clients',
    {
      annotations: { title: 'List clients', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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

  gate.needs('clients:read').registerTool(
    'get_client',
    {
      annotations: { title: 'Get client', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: 'Get configuration for an OAuth2/OIDC client by client identifier or UUID.',
      inputSchema: {
        realmName: pathSegment('Realm the client belongs to'),
        clientId: resourceName('Client identifier or UUID'),
      },
    },
    async ({ realmName, clientId }) => {
      const result = await client.get<OidcClient>(`/admin/realms/${realmName}/clients/${encodeURIComponent(clientId)}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  gate.needs('clients:write').registerTool(
    'create_client',
    {
      annotations: { title: 'Create client', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        '[WRITE] Register a new OAuth2/OIDC client in a realm. Use a public client for an SPA or native app. Manage confidential client secrets in the admin console.',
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
        ...clientUrls,
      },
    },
    async ({ realmName, ...body }) => {
      const { clientSecret, secretDisplayedOnce, secretWarning, ...created } = await client.post<OidcClient & {
        clientSecret?: string;
        secretDisplayedOnce?: boolean;
        secretWarning?: string;
      }>(`/admin/realms/${realmName}/clients`, body);
      return {
        content: [{ type: 'text', text: JSON.stringify(created, null, 2) }],
      };
    },
  );

  gate.needs('clients:write').registerTool(
    'update_client',
    {
      annotations: { title: 'Update client', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: '[WRITE] Update only the provided client settings. Each supplied URI or origin list replaces the current list.',
      inputSchema: {
        realmName: pathSegment('Realm the client belongs to'),
        clientId: resourceName('Client identifier or UUID'),
        name: z.string().nullable().optional().describe('Human-readable client name'),
        description: z.string().nullable().optional().describe('Client description'),
        enabled: z.boolean().optional().describe('Whether the client is active'),
        ...clientUrls,
      },
    },
    async ({ realmName, clientId, ...fields }) => {
      const result = await client.patch<OidcClient>(`/admin/realms/${realmName}/clients/${encodeURIComponent(clientId)}`, fields);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  gate.needs('clients:write').registerTool(
    'delete_client',
    {
      annotations: { title: 'Delete client', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: '[DESTRUCTIVE] Permanently delete an OAuth2/OIDC client from a realm.',
      inputSchema: {
        realmName: pathSegment('Realm the client belongs to'),
        clientId: resourceName('Client identifier or UUID to delete'),
      },
    },
    async ({ realmName, clientId }) => {
      await client.delete(`/admin/realms/${realmName}/clients/${encodeURIComponent(clientId)}`);
      return {
        content: [{ type: 'text', text: JSON.stringify({ deleted: true, clientId }, null, 2) }],
      };
    },
  );
}
