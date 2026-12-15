/**
 * The parts of token exchange (RFC 8693) that need no database: what a
 * request may ask for, and what the exchanged token carries.
 */
import type { JWTPayload } from 'jose';
import { InvalidScopeError, splitScopes } from '../scopes/scope-names.js';

/** RFC 8693 §3: the only token type this server exchanges and issues. */
export const ACCESS_TOKEN_TYPE =
  'urn:ietf:params:oauth:token-type:access_token';

/** The realm and client roles of a token or of a user. */
export interface TokenRoles {
  realmRoles: string[];
  resourceAccess: Record<string, { roles: string[] }>;
}

/**
 * The scopes of the exchanged token: the requested ones, each of which the
 * subject token must already have (downscoping only), or, when the request
 * names none, the subject token's own. Throws InvalidScopeError for a scope
 * the subject token does not have.
 */
export function exchangedScopes(
  subjectScope: unknown,
  requestedScope: string | undefined,
): string[] {
  const subject = splitScopes(
    typeof subjectScope === 'string' ? subjectScope : undefined,
  );
  const requested = splitScopes(requestedScope);
  if (requested.length === 0) return subject;
  const extra = requested.filter((s) => !subject.includes(s));
  if (extra.length > 0) throw new InvalidScopeError(extra);
  return requested;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string')
    : [];
}

/** The roles a token's `realm_access` and `resource_access` claims carry. */
export function rolesOfToken(payload: JWTPayload): TokenRoles {
  const realmAccess = payload['realm_access'] as
    { roles?: unknown } | undefined;
  const resourceAccess: Record<string, { roles: string[] }> = {};
  const claimed = payload['resource_access'];
  if (claimed && typeof claimed === 'object' && !Array.isArray(claimed)) {
    for (const [client, entry] of Object.entries(claimed)) {
      const roles = stringList((entry as { roles?: unknown } | null)?.roles);
      if (roles.length > 0) resourceAccess[client] = { roles };
    }
  }
  return { realmRoles: stringList(realmAccess?.roles), resourceAccess };
}

/** Whether a token carries role claims at all. */
export function hasRoleClaims(payload: JWTPayload): boolean {
  return (
    payload['realm_access'] !== undefined ||
    payload['resource_access'] !== undefined
  );
}

/**
 * The roles of the exchanged token: those the subject token carried that
 * the user still has. Never a role the subject token did not carry, and none
 * the user lost since it was issued.
 */
export function intersectRoles(
  subject: TokenRoles,
  current: TokenRoles,
): TokenRoles {
  const realmRoles = subject.realmRoles.filter((r) =>
    current.realmRoles.includes(r),
  );
  const resourceAccess: Record<string, { roles: string[] }> = {};
  for (const [client, { roles }] of Object.entries(subject.resourceAccess)) {
    const still = current.resourceAccess[client]?.roles ?? [];
    const kept = roles.filter((r) => still.includes(r));
    if (kept.length > 0) resourceAccess[client] = { roles: kept };
  }
  return { realmRoles, resourceAccess };
}

/**
 * A token issued to the client (azp) or for it (aud). As for introspection,
 * RFC 8707 can name the resource server by URI instead of by client_id.
 */
export function tokenIsForClient(
  payload: JWTPayload,
  clientId: string,
  resourceIdentifier?: string | null,
) {
  if (payload['azp'] === clientId) return true;
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  return (
    aud.includes(clientId) ||
    (!!resourceIdentifier && aud.includes(resourceIdentifier))
  );
}

/** RFC 8693 §4.1: who acts, and the actors before it (nested `act`). */
export interface ActClaim {
  sub: string;
  client_id?: string;
  act?: unknown;
}

/**
 * The `act` claim of the exchanged token (RFC 8693 §4.1). With an actor
 * token, the actor is the current actor, and the subject token's own `act`
 * (an earlier delegation) is nested in it. Without one, the subject token's
 * `act` is kept as it was, so a delegation never disappears in an exchange.
 */
export function actClaim(
  subject: JWTPayload,
  actor: JWTPayload | null,
): ActClaim | undefined {
  const prior = subject['act'];
  if (!actor) {
    return prior && typeof prior === 'object' ? (prior as ActClaim) : undefined;
  }
  return {
    sub: String(actor.sub),
    ...(typeof actor['azp'] === 'string' ? { client_id: actor['azp'] } : {}),
    ...(prior && typeof prior === 'object' ? { act: prior } : {}),
  };
}

/**
 * The lifetime of the exchanged token in seconds: the realm's access token
 * lifespan, cut short so it never outlives the subject token.
 */
export function exchangedLifetime(
  accessTokenLifespan: number,
  subjectExp: number | undefined,
  nowSeconds: number,
): number {
  if (subjectExp === undefined) return accessTokenLifespan;
  return Math.max(0, Math.min(accessTokenLifespan, subjectExp - nowSeconds));
}
