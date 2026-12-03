import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { getConfig, IdenplaneClient, toToolError } from './client.js';
import { registerRealmTools } from './tools/realms.js';
import { registerClientTools } from './tools/clients.js';
import { registerUserTools } from './tools/users.js';
import { registerRoleTools } from './tools/roles.js';
import { registerGroupTools } from './tools/groups.js';
import { registerSessionTools } from './tools/sessions.js';
import { registerAuditTools } from './tools/audit.js';
import { envFlag, loadKeyAccess, ToolGate } from './access.js';

// Report the published version; package.json is always in the tarball.
const { version } = createRequire(import.meta.url)('../package.json') as { version: string };

async function main(): Promise<void> {
  const config = getConfig();
  const apiClient = new IdenplaneClient(config);

  // Offer only the tools the admin key allows: read its own permissions
  // once (GET /admin/auth/permissions). IDENPLANE_MCP_READ_ONLY=true keeps
  // to the read tools whatever the key holds.
  const access = await loadKeyAccess(apiClient, envFlag(process.env['IDENPLANE_MCP_READ_ONLY']));
  if (access.source === 'legacy-server') {
    process.stderr.write(
      'idenplane-mcp: this Idenplane server predates scoped admin API keys (0.24.0); offering every tool.\n',
    );
  }

  const server = new McpServer({
    name: 'idenplane-mcp',
    version,
  });

  const gate = new ToolGate(server, access);
  registerRealmTools(gate, apiClient);
  registerClientTools(gate, apiClient);
  registerUserTools(gate, apiClient);
  registerRoleTools(gate, apiClient);
  registerGroupTools(gate, apiClient);
  registerSessionTools(gate, apiClient);
  registerAuditTools(gate, apiClient);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  const message = toToolError(err);
  process.stderr.write(`Fatal: ${message}\n`);
  process.exit(1);
});
