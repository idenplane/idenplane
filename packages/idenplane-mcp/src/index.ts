import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { envFlag, loadKeyAccess } from './access.js';
import { getConfig, IdenplaneClient, toToolError } from './client.js';
import { publicBaseUrl } from './http/config.js';
import { createMcpServer } from './server.js';

async function main(): Promise<void> {
  const mode = process.env['IDENPLANE_MCP_TRANSPORT'] ?? 'stdio';
  if (mode === 'http') {
    const { startHttpServer } = await import('./http/server.js');
    return startHttpServer();
  }
  if (mode !== 'stdio') {
    throw new Error('IDENPLANE_MCP_TRANSPORT must be stdio or http');
  }

  const config = getConfig();
  const publicUrl = process.env['IDENPLANE_PUBLIC_URL'];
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

  const server = createMcpServer(apiClient, access, publicUrl ? publicBaseUrl(publicUrl) : undefined);
  await server.connect(new StdioServerTransport());
}

main().catch((err: unknown) => {
  const message = toToolError(err);
  process.stderr.write(`Fatal: ${message}\n`);
  process.exit(1);
});
