import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpServer } from '../server.js';
import { createAuthenticator } from './auth.js';
import { httpConfig, type HttpConfig } from './config.js';
import { challenge, METADATA_PATH, resourceMetadata, sendJson } from './metadata.js';

const MAX_BODY_BYTES = 1024 * 1024;

async function readBody(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Count actual bytes, including when the client uses chunked transfer.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      res.writeHead(413, { Connection: 'close' }).end();
      return;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
  }
}

function router(config: HttpConfig) {
  const authenticate = createAuthenticator(config);
  return async (req: IncomingMessage, res: ServerResponse) => {
    const origin = req.headers.origin;
    if (origin !== undefined && !config.allowedOrigins.has(origin)) {
      res.writeHead(403).end();
      return;
    }

    const path = req.url?.split('?', 1)[0];
    if (req.method === 'GET' && path === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
      return;
    }
    if (req.method === 'GET' && (path === METADATA_PATH || path === METADATA_PATH + config.pathname)) {
      sendJson(res, 200, resourceMetadata(config));
      return;
    }
    if (path === config.pathname && (req.method === 'GET' || req.method === 'DELETE')) {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    if (path !== config.pathname || req.method !== 'POST') {
      res.writeHead(404).end();
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    let caller;
    try {
      caller = await authenticate(req.headers.authorization);
    } catch {
      // Never forward OAuth response bodies, headers or JOSE diagnostics.
      sendJson(res, 502, { error: 'server_error', error_description: 'Idenplane authentication failed.' });
      return;
    }
    if (typeof caller === 'string') {
      challenge(res, config, caller);
      return;
    }

    const body = await readBody(req, res);
    if (body === undefined || res.destroyed) return;
    const server = createMcpServer(caller.client, caller.access, config.publicUrl);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    // handleRequest can return before the tool has finished sending its response.
    res.once('close', () => { void server.close().catch(() => {}); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  };
}

export async function startHttpServer(): Promise<void> {
  const config = httpConfig();
  const handle = router(config);
  const server = createServer({ headersTimeout: 15_000, requestTimeout: 30_000 }, (req, res) => {
    handle(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else sendJson(res, 500, { error: 'server_error', error_description: 'MCP request failed.' });
    });
  });
  server.setTimeout(60_000);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
}
