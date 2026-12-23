/**
 * Resource indicators (RFC 8707): a client names the API it wants an access
 * token for, and the token's `aud` is that API.
 *
 * An API is a resource server: a client of the realm with a resource
 * identifier (Client.resourceIdentifier), an absolute URI such as
 * `https://api.example.com`. A `resource` value must be one of them.
 */
import type { PrismaClient } from '@prisma/client';
import { mcpKind, mcpServerActive } from '../mcp/mcp-config.js';

/** The `error` of an unknown or malformed resource (RFC 8707 §2). */
export const INVALID_TARGET = 'invalid_target';

/** A `resource` the realm has no resource server for, or not a valid one. */
export class InvalidTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTargetError';
  }
}

/**
 * The values of a `resource` parameter, which may be repeated (RFC 8707
 * §2): a form body or a query string gives a string or a list of them. The
 * authorization endpoint's hosted forms carry them space-separated (a URI
 * has no spaces), so a value is split on spaces too.
 */
export function resourceValues(param: unknown): string[] {
  const raw = Array.isArray(param) ? param : param === undefined ? [] : [param];
  const values: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new InvalidTargetError('resource must be a URI');
    }
    for (const value of item.split(' ').filter(Boolean)) {
      if (!values.includes(value)) values.push(value);
    }
  }
  return values;
}

/** RFC 8707 §2: an absolute URI, without a fragment. */
export function isResourceUri(value: string): boolean {
  if (/\s/.test(value) || value.includes('#')) return false;
  try {
    // Only an absolute URI parses without a base.
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

/** Where the realm's resource servers are looked up. */
export type ResourceServerLookup = Pick<PrismaClient, 'client'>;

/**
 * The resources a request names, each checked against the realm's enabled
 * resource servers. Throws {@link InvalidTargetError} for one that is not
 * a URI or names no resource server.
 */
export async function resolveResources(
  db: ResourceServerLookup,
  realmId: string,
  param: unknown,
): Promise<string[]> {
  const values = resourceValues(param);
  if (values.length === 0) return [];
  const malformed = values.find((v) => !isResourceUri(v));
  if (malformed !== undefined) {
    throw new InvalidTargetError(
      'resource must be an absolute URI without a fragment',
    );
  }
  const known = await registeredResources(db, realmId, values);
  const unknown = values.filter((v) => !known.has(v));
  if (unknown.length > 0) {
    throw new InvalidTargetError(`Unknown resource: ${unknown.join(' ')}`);
  }
  return values;
}

/**
 * Some APIs treat an empty or missing scope as unrestricted. Check the
 * granted scopes against the resolved resources or the exchange target.
 * Even without resource, a client ID or machine subject can itself be a
 * registered resource URI. Only look it up for an otherwise unscoped token.
 */
export async function missingResourceScope(
  db: ResourceServerLookup,
  realmId: string,
  scopes: string[],
  target: {
    clientId: string;
    resources?: string[];
    resourceIdentifier?: string | null;
  },
): Promise<boolean> {
  if (scopes.some((scope) => scope.trim())) return false;
  if (target.resources?.length || target.resourceIdentifier) return true;
  const audience = target.clientId;
  if (!isResourceUri(audience)) return false;
  return (await registeredResources(db, realmId, [audience])).has(audience);
}

async function registeredResources(
  db: ResourceServerLookup,
  realmId: string,
  values: string[],
) {
  const found = await db.client.findMany({
    where: { realmId, resourceIdentifier: { in: values }, enabled: true },
    select: {
      resourceIdentifier: true,
      registrationMetadata: true,
      clientId: true,
    },
  });
  // A disabled deployment retains its seed for the next restart, but
  // ordinary clients must not be able to name the dormant resource.
  const active = found.filter(
    (c) => mcpKind(c) !== 'server' || mcpServerActive(c),
  );
  return new Set(active.map((c) => c.resourceIdentifier));
}

/**
 * The resources a token is issued for, when an earlier step (the
 * authorization request, or the grant behind a refresh token) already named
 * some: the request may narrow them, never widen them (RFC 8707 §2.2). A
 * request that names none keeps them all.
 */
export function narrowResources(
  granted: string[],
  requested: string[],
): string[] {
  if (requested.length === 0) return granted;
  if (granted.length === 0) return requested;
  const extra = requested.filter((r) => !granted.includes(r));
  if (extra.length > 0) {
    throw new InvalidTargetError(
      `The grant does not cover the resource: ${extra.join(' ')}`,
    );
  }
  return requested;
}
