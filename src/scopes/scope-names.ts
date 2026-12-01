import { SUPPORTED_SCOPES } from './scopes.constants.js';
import { ORGANIZATION_SCOPE } from './organization-scope.js';

/**
 * A request named a client scope of the realm that is not assigned to the
 * client (RFC 6749 §5.2 `invalid_scope`).
 */
export class InvalidScopeError extends Error {
  constructor(readonly scopes: string[]) {
    super(`The client may not request the scope: ${scopes.join(' ')}`);
    this.name = 'InvalidScopeError';
  }
}

/** One of the OIDC scopes the server itself knows (openid, profile, ...). */
export function isBuiltInScope(name: string): boolean {
  return SUPPORTED_SCOPES.includes(name);
}

/** A space-delimited scope string as a list, without empty or repeated names. */
export function splitScopes(scopeString?: string): string[] {
  if (!scopeString) return [];
  return [...new Set(scopeString.split(' ').filter(Boolean))];
}

/**
 * Whether a client scope of the realm can be granted in a token's `scope`:
 * every scope an admin created, the built-in OIDC scopes, and the built-in
 * `organization` scope. Not the other built-in ones (`web-origins`).
 */
export function isTokenClientScope(scope: {
  name: string;
  builtIn: boolean;
}): boolean {
  return (
    !scope.builtIn ||
    isBuiltInScope(scope.name) ||
    scope.name === ORGANIZATION_SCOPE
  );
}
