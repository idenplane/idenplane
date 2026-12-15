import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { IdenplaneClient } from './client.js';
import { registerRealmTools } from './tools/realms.js';
import { registerClientTools } from './tools/clients.js';
import { registerUserTools } from './tools/users.js';
import { registerRoleTools } from './tools/roles.js';
import { registerGroupTools } from './tools/groups.js';
import { registerSessionTools } from './tools/sessions.js';
import { registerAuditTools } from './tools/audit.js';
import { type KeyAccess, ToolGate } from './access.js';

// Report the published version; package.json is always in the tarball.
const { version } = createRequire(import.meta.url)('../package.json') as { version: string };

/** Both transports expose exactly the tools this caller may use. */
export function createMcpServer(
  apiClient: IdenplaneClient, access: KeyAccess, publicUrl?: string,
): McpServer {
  const server = new McpServer({
    name: 'idenplane-mcp',
    version,
    title: 'Idenplane',
    websiteUrl: 'https://idenplane.com',
    icons: publicUrl ? [
      { src: `${publicUrl}/favicon.svg`, mimeType: 'image/svg+xml' },
      { src: `${publicUrl}/apple-touch-icon.png`, mimeType: 'image/png', sizes: ['180x180'] },
    ] : undefined,
  });

  const gate = new ToolGate(server, access);
  registerRealmTools(gate, apiClient);
  registerClientTools(gate, apiClient);
  registerUserTools(gate, apiClient);
  registerRoleTools(gate, apiClient);
  registerGroupTools(gate, apiClient);
  registerSessionTools(gate, apiClient);
  registerAuditTools(gate, apiClient);

  return server;
}
