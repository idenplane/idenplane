import { MCP_SCOPES } from '../mcp/mcp-config.js';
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
  const hosts = (process.env['MCP_REDIRECT_HOSTS'] ?? 'claude.ai,claude.com')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);
  const grants = ['authorization_code', 'refresh_token'];
  const request =
    body && typeof body === 'object' && !Array.isArray(body)
      ? { grant_types: grants, token_endpoint_auth_method: 'none', ...body }
      : body;
  const registration = validateRegistration(
    request,
    {
      clientRegistrationGrantTypes: grants,
      clientRegistrationAuthMethods: ['none'],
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
  // Reject unexpected scopes, including built-ins which general DCR permits.
  if (
    registration.metadata.scope?.split(' ').some((s) => !MCP_SCOPES.includes(s))
  ) {
    throw new RegistrationError(
      'invalid_client_metadata',
      'Only MCP read and write scopes are allowed',
    );
  }
  if (!registration.clientScopes.length) registration.clientScopes = MCP_SCOPES;
  registration.metadata.scope = registration.clientScopes.join(' ');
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
      'MCP registration supports public PKCE clients without signing keys or DPoP',
    );
  }
  return registration;
}
