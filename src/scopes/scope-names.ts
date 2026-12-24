import { SUPPORTED_SCOPES } from './scopes.constants.js';
import { ORGANIZATION_SCOPE } from './organization-scope.js';
import { GROUPS_SCOPE } from './group-membership-claim.js';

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

/**
 * What a client scope name may be made of: letters, digits and `: . _ - / *`,
 * 1 to 255 characters. Enough for every built-in name (`offline_access`,
 * `web-origins`, Keycloak's `role_list`) and for API permissions such as
 * `orders:read`, `api://orders/read` or `orders.*`; never for markup, quotes
 * or spaces. A scope name is public: discovery lists it in
 * `scopes_supported`.
 */
export const CLIENT_SCOPE_NAME_PATTERN = /^[A-Za-z0-9:._\-/*]{1,255}$/;

/** The rule above, in words, for error messages and import warnings. */
export const CLIENT_SCOPE_NAME_RULE =
  'may contain only letters, digits and : . _ - / * (1 to 255 characters)';

/** Whether `name` is an acceptable client scope name. */
export function isValidClientScopeName(name: unknown): name is string {
  return typeof name === 'string' && CLIENT_SCOPE_NAME_PATTERN.test(name);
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

/** Client credentials have no end user, even when a permission names openid. */
export function clientCredentialsScopes(granted: string[]): string[] {
  // An NHI's stored permission strings can themselves contain spaces.
  return splitScopes(granted.join(' ')).filter((name) => name !== 'openid');
}

/** RFC 6749 §3.3 has no empty scope. Omit it on the wire, including for older tokens. */
export function scopeClaim(scope: unknown): { scope?: string } {
  return typeof scope === 'string' && scope.trim() ? { scope } : {};
}

/**
 * Whether a client scope of the realm can be granted in a token's `scope`:
 * every scope an admin created, the built-in OIDC scopes and the two
 * membership scopes. Membership scopes always require a client assignment.
 */
export function isTokenClientScope(scope: {
  name: string;
  builtIn: boolean;
}): boolean {
  return (
    !scope.builtIn ||
    isBuiltInScope(scope.name) ||
    scope.name === GROUPS_SCOPE ||
    scope.name === ORGANIZATION_SCOPE
  );
}
