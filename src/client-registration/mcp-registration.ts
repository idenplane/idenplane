import { MCP_SCOPES, MCP_SECRET_AUTH_METHODS } from '../mcp/mcp-config.js';
import { splitScopes } from '../scopes/scope-names.js';
import {
  RegistrationError,
  validateRegistration,
} from './client-registration-policy.js';

export function checkMcpCapacity(count: number) {
  if (count >= 500) {
    throw new RegistrationError(
      'access_denied',
      'The limit of 500 connected AI app registrations has been reached. Ask a server administrator to remove unused registrations.',
      403,
    );
  }
}

/** Open registration never inherits the realm's grant or built-in scope allowances. */
export function validateMcpRegistration(body: unknown) {
  const hosts = (
    process.env['MCP_REDIRECT_HOSTS'] ?? 'claude.ai,claude.com,chatgpt.com'
  )
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);
  const grants = ['authorization_code', 'refresh_token'];
  let request = body;
  let offline = false;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const metadata: Record<string, unknown> = {
      grant_types: grants,
      token_endpoint_auth_method: 'none',
      ...body,
    };
    // Do not let an explicit null select regular DCR's client_secret_basic default.
    if (typeof metadata['token_endpoint_auth_method'] !== 'string') {
      throw new RegistrationError(
        'invalid_client_metadata',
        'token_endpoint_auth_method must be a string',
      );
    }
    // Some connectors copy the realm's entire discovery list. Narrow it
    // before the general DCR policy checks scope names and assignments.
    if (typeof metadata['scope'] === 'string') {
      const requested = splitScopes(metadata['scope']);
      offline = requested.includes('offline_access');
      metadata['scope'] = requested
        .filter((s) => MCP_SCOPES.includes(s))
        .join(' ');
    }
    request = metadata;
  }
  const registration = validateRegistration(
    request,
    {
      clientRegistrationGrantTypes: grants,
      clientRegistrationAuthMethods: ['none', ...MCP_SECRET_AUTH_METHODS],
      clientRegistrationRedirectHosts: [
        ...hosts,
        'localhost',
        '127.0.0.1',
        '::1',
      ],
      clientRegistrationScopes: MCP_SCOPES,
    },
    new Set(MCP_SCOPES),
  );
  if (!grants.every((grant) => registration.grantTypes.includes(grant))) {
    throw new RegistrationError(
      'invalid_client_metadata',
      'MCP requires authorization_code and refresh_token',
    );
  }
  if (!registration.clientScopes.length) registration.clientScopes = MCP_SCOPES;
  // Remember offline_access in the registration response without assigning
  // the realm's long-lived offline session scope to a connector.
  registration.metadata.scope = [
    ...registration.clientScopes,
    ...(offline ? ['offline_access'] : []),
  ].join(' ');
  // Do not fetch keys on this anonymous endpoint or advertise a binding
  // that the remote MCP server cannot verify.
  if (
    registration.jwks ||
    registration.jwksUri ||
    registration.requireSignedRequestObject ||
    registration.dpopBoundAccessTokens
  ) {
    throw new RegistrationError(
      'invalid_client_metadata',
      'MCP connectors must use PKCE without signing keys or DPoP',
    );
  }
  return registration;
}
