import { isIP } from 'node:net';
import { envFlag } from '../access.js';

function setting(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value?.trim()) throw new Error(`${name} is required in HTTP mode`);
  return value;
}

function parseUrl(name: string, value: string, publicUrl = false): URL {
  let url: URL;
  try {
    url = new URL(value);
    if (!/^https?:\/\/[^/]/i.test(value) || /[\s?#\\]/.test(value) || url.username || url.password) {
      throw new Error();
    }
  } catch {
    throw new Error(`${name} must be an absolute HTTP(S) URL without credentials, query or fragment`);
  }
  if (publicUrl && url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error(`${name} requires HTTPS except on localhost or 127.0.0.1`);
  }
  return url;
}

/** The public base advertised to clients by either transport. */
export function publicBaseUrl(value: string): string {
  parseUrl('IDENPLANE_PUBLIC_URL', value, true);
  return value.replace(/\/+$/, '');
}

function allowedOrigins(): Set<string> {
  const name = 'IDENPLANE_MCP_ALLOWED_ORIGINS';
  const origins = new Set<string>();
  for (const item of (process.env[name] ?? '').split(',')) {
    const value = item.trim();
    if (!value) continue;
    const url = parseUrl(name, value);
    if (url.pathname !== '/') throw new Error(`${name} must contain only origins without paths`);
    origins.add(url.origin);
  }
  return origins;
}

export function httpConfig() {
  if (process.env['IDENPLANE_ADMIN_TOKEN'] !== undefined) {
    throw new Error('Unset IDENPLANE_ADMIN_TOKEN in HTTP mode. Only delegated OAuth access is supported.');
  }
  const serverUrl = setting('IDENPLANE_URL');
  parseUrl('IDENPLANE_URL', serverUrl);
  const publicUrl = publicBaseUrl(setting('IDENPLANE_PUBLIC_URL', serverUrl));
  // Keep the configured spelling for the JWT audience and metadata resource.
  const resource = setting('IDENPLANE_MCP_PUBLIC_URL');
  const { origin, pathname } = parseUrl('IDENPLANE_MCP_PUBLIC_URL', resource, true);
  if (pathname === '/healthz' || pathname === '/.well-known/oauth-protected-resource') {
    throw new Error('IDENPLANE_MCP_PUBLIC_URL conflicts with a reserved HTTP endpoint');
  }

  const clientId = setting('IDENPLANE_MCP_CLIENT_ID', 'idenplane-mcp-server');
  const clientSecret = setting('IDENPLANE_MCP_CLIENT_SECRET');
  const audience = setting('IDENPLANE_MCP_ADMIN_AUDIENCE', 'idenplane-admin-api');
  if (clientId === audience) {
    throw new Error('IDENPLANE_MCP_CLIENT_ID and IDENPLANE_MCP_ADMIN_AUDIENCE must be distinct');
  }
  const port = setting('PORT', '8080');
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('PORT must be an integer from 1 to 65535');
  }
  const host = setting('HOST', '0.0.0.0');
  if (!isIP(host) && !/^[a-z0-9.-]+$/i.test(host)) {
    throw new Error('HOST must be an IP address or hostname');
  }
  return {
    serverUrl: serverUrl.replace(/\/+$/, ''),
    publicUrl,
    issuer: `${publicUrl}/realms/master`,
    resource, origin, pathname, clientId, clientSecret, audience,
    port: Number(port), host,
    allowedOrigins: allowedOrigins(),
    readOnly: envFlag(process.env['IDENPLANE_MCP_READ_ONLY']),
  };
}

export type HttpConfig = ReturnType<typeof httpConfig>;
