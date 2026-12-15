import type { Client } from '@prisma/client';
import { MASTER_REALM } from '../realms/realm.constants.js';
import {
  INSECURE_ADMIN_API_KEY_VALUES,
  MIN_ADMIN_API_KEY_LENGTH,
} from '../common/security/secret-requirements.js';

export const MCP_READ = 'idenplane-mcp:read';
export const MCP_WRITE = 'idenplane-mcp:write';
export const MCP_SCOPES = [MCP_READ, MCP_WRITE];
export const MCP_SECRET_AUTH_METHODS = [
  'client_secret_post',
  'client_secret_basic',
];
export const MCP_DESCRIPTIONS: Record<string, string> = {
  [MCP_READ]:
    'See users, groups, roles, applications, sessions and events in your realms',
  [MCP_WRITE]:
    'See and change users, groups, roles, applications, sessions and events in your realms',
};

export const remoteEnabled = () => process.env['MCP_REMOTE_ENABLED'] === 'true';
export const mcpRealm = (realm: { name?: string }) =>
  remoteEnabled() && realm.name === MASTER_REALM;
export const mcpAudience = () =>
  process.env['MCP_ADMIN_API_AUDIENCE'] ?? 'idenplane-admin-api';
export const mcpServerId = () =>
  process.env['MCP_SERVER_CLIENT_ID'] ?? 'idenplane-mcp-server';
export const mcpLifetime = () =>
  Number(process.env['MCP_ACCESS_TOKEN_TTL'] ?? 600);

export const MCP_REGISTRATIONS = {
  dynamicallyRegistered: true,
  registrationMetadata: { path: ['idenplaneMcp'], equals: 'connector' },
};

// Only the server writes these markers. RFC 7591 ignores unrecognised input.
export function mcpKind(
  client: Partial<Pick<Client, 'registrationMetadata'>>,
): string | undefined {
  const data = client.registrationMetadata;
  return data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    typeof data['idenplaneMcp'] === 'string'
    ? data['idenplaneMcp']
    : undefined;
}

export function mcpServerActive(
  client: Pick<Client, 'clientId' | 'resourceIdentifier'>,
): boolean {
  return (
    remoteEnabled() &&
    client.clientId === mcpServerId() &&
    !!client.resourceIdentifier &&
    client.resourceIdentifier === process.env['MCP_PUBLIC_URL']
  );
}

export function mcpClientActive(
  realm: { name?: string },
  client: Client,
): boolean {
  const kind = mcpKind(client);
  if (!kind) return true;
  if (!mcpRealm(realm)) return false;
  if (kind === 'server') return mcpServerActive(client);
  if (kind === 'audience') return client.clientId === mcpAudience();
  return (
    kind === 'connector' &&
    (client.clientType === 'PUBLIC' ||
      MCP_SECRET_AUTH_METHODS.includes(client.tokenEndpointAuthMethod ?? ''))
  );
}

/** Validate before first-boot seeding writes anything. */
export function mcpSettings() {
  if (!remoteEnabled()) return null;
  const resource = process.env['MCP_PUBLIC_URL'] ?? '';
  const url = URL.parse(resource);
  if (
    !url ||
    !/^https?:\/\//i.test(resource) ||
    /[\s#\\]/.test(resource) ||
    url.username ||
    url.password ||
    !(
      url.protocol === 'https:' ||
      (process.env['NODE_ENV'] === 'development' && url.protocol === 'http:')
    )
  ) {
    throw new Error(
      'MCP_PUBLIC_URL must be an absolute HTTPS URL without credentials or a fragment (HTTP only in development)',
    );
  }
  const secret = process.env['MCP_SERVER_CLIENT_SECRET'] ?? '';
  if (
    secret.trim().length < MIN_ADMIN_API_KEY_LENGTH ||
    [...INSECURE_ADMIN_API_KEY_VALUES].some(
      (value) => value.toLowerCase() === secret.trim().toLowerCase(),
    )
  ) {
    throw new Error(
      'MCP_SERVER_CLIENT_SECRET must be a non-placeholder secret of at least 32 characters',
    );
  }
  if (!Number.isSafeInteger(mcpLifetime()) || mcpLifetime() <= 0) {
    throw new Error(
      'MCP_ACCESS_TOKEN_TTL must be a positive integer in seconds',
    );
  }
  const server = mcpServerId();
  const audience = mcpAudience();
  if (!server.trim() || !audience.trim() || server === audience) {
    throw new Error(
      'MCP_SERVER_CLIENT_ID and MCP_ADMIN_API_AUDIENCE must be distinct, non-empty client IDs',
    );
  }
  return { resource, secret, server, audience };
}
