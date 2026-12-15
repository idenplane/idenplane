import { createHash, webcrypto } from 'node:crypto';
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from 'jose';
import { loadAccess, type KeyAccess } from '../access.js';
import { ApiError, IdenplaneClient } from '../client.js';
import type { HttpConfig } from './config.js';
import { exchange } from './exchange.js';
import { type ChallengeReason, READ_SCOPE, WRITE_SCOPE } from './metadata.js';

const CLOCK_TOLERANCE = 30;
const MAX_ENTRIES = 1000;

interface Delegation {
  client: IdenplaneClient;
  access: KeyAccess;
  expiresAt: number;
}

async function delegate(
  config: HttpConfig, token: string, exp: number, readOnly: boolean,
): Promise<Delegation | undefined> {
  const exchanged = await exchange(config, token);
  if (!exchanged) return undefined;
  const client = new IdenplaneClient({ serverUrl: config.serverUrl, bearerToken: exchanged.token });
  try {
    const access = await loadAccess(client, readOnly);
    return { client, access, expiresAt: (Math.min(exp, exchanged.exp) - CLOCK_TOLERANCE) * 1000 };
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return undefined;
    throw err;
  }
}

/** One JWKS resolver and bounded FIFO cache per HTTP listener. */
export function createAuthenticator(config: HttpConfig) {
  // Node 18 provides Web Crypto through node:crypto but may lack the global used by jose.
  if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
  const jwks = createRemoteJWKSet(new URL(`${config.serverUrl}/realms/master/protocol/openid-connect/certs`));
  const cache = new Map<string, {
    pending: Promise<Delegation | undefined>;
    expiresAt: number;
  }>();

  return async function authenticate(header: string | undefined): Promise<Delegation | ChallengeReason> {
    if (header === undefined) return 'missing';
    const token = /^Bearer +([^\s,]+)$/i.exec(header)?.[1];
    if (!token) return 'invalid_token';
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, jwks, {
        algorithms: ['RS256', 'ES256', 'PS256', 'EdDSA'],
        issuer: config.issuer,
        audience: config.resource,
        requiredClaims: ['exp'],
        clockTolerance: CLOCK_TOLERANCE,
      }));
    } catch (err) {
      // A failed JWKS fetch is not evidence that a user's grant is invalid.
      if (
        !(err instanceof errors.JOSEError) ||
        err instanceof errors.JWKSTimeout ||
        err instanceof errors.JWKSInvalid ||
        err.code === 'ERR_JOSE_GENERIC'
      ) throw err;
      return 'invalid_token';
    }
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return 'invalid_token';
    const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
    const write = scopes.includes(WRITE_SCOPE);
    if (!write && !scopes.includes(READ_SCOPE)) return 'insufficient_scope';

    const key = createHash('sha256').update(token).digest('hex');
    const previous = cache.get(key);
    if (previous && previous.expiresAt > Date.now()) {
      return (await previous.pending) ?? 'invalid_token';
    }

    // Share in-flight lookups, but never retain a refusal or an upstream failure.
    cache.delete(key);
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    const entry = {
      pending: delegate(config, token, payload.exp, config.readOnly || !write),
      expiresAt: Infinity,
    };
    cache.set(key, entry);
    let result: Delegation | undefined;
    try {
      result = await entry.pending;
      return result ?? 'invalid_token';
    } finally {
      entry.expiresAt = result?.expiresAt ?? 0;
      if (entry.expiresAt <= Date.now() && cache.get(key) === entry) cache.delete(key);
    }
  };
}
