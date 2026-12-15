import type { ServerResponse } from 'node:http';
import type { HttpConfig } from './config.js';

export const METADATA_PATH = '/.well-known/oauth-protected-resource';
export const READ_SCOPE = 'idenplane-mcp:read';
export const WRITE_SCOPE = 'idenplane-mcp:write';

export function resourceMetadata(config: HttpConfig) {
  return {
    resource: config.resource,
    authorization_servers: [config.issuer],
    scopes_supported: [READ_SCOPE, WRITE_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Idenplane',
  };
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

export type ChallengeReason = 'missing' | 'invalid_token' | 'insufficient_scope';

export function challenge(
  res: ServerResponse,
  config: HttpConfig,
  reason: ChallengeReason,
): void {
  const metadata = `resource_metadata="${config.origin}${METADATA_PATH}${config.pathname}"`;
  if (reason === 'insufficient_scope') {
    res.setHeader('WWW-Authenticate', `Bearer error="insufficient_scope", scope="${READ_SCOPE}", ${metadata}`);
    sendJson(res, 403, { error: reason, error_description: 'An Idenplane MCP scope is required.' });
    return;
  }
  const error = reason === 'missing' ? '' : ', error="invalid_token"';
  res.setHeader('WWW-Authenticate', `Bearer ${metadata}${error}`);
  sendJson(res, 401, {
    error: 'invalid_token',
    error_description: reason === 'missing' ? 'A bearer token is required.' : 'The bearer token is invalid or expired.',
  });
}
