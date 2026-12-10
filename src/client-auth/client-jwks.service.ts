import { Injectable, Logger } from '@nestjs/common';
import type { Client } from '@prisma/client';
import { createLocalJWKSet, type JSONWebKeySet } from 'jose';
import { safeGet } from '../common/security/safe-http-client.js';
import {
  ClientAssertionError,
  type ClientKeyResolver,
} from './client-assertion.js';

/** How long a fetched key set is used before it is fetched again. */
export const CLIENT_JWKS_TTL_MS = 5 * 60_000;
/**
 * Least time between two fetches of one key set: an assertion naming an
 * unknown `kid` refetches at most this often, so nobody can make this server
 * hammer a client's key endpoint by sending made-up key IDs.
 */
export const CLIENT_JWKS_MIN_REFRESH_MS = 30_000;
/** Most key sets kept; the oldest is dropped first. */
const MAX_CACHED_SETS = 1000;
const MAX_JWKS_BYTES = 256 * 1024;
const FETCH_TIMEOUT_MS = 5_000;

type KeySet = ReturnType<typeof createLocalJWKSet>;

interface CachedSet {
  fetchedAt: number;
  keys: KeySet;
}

/**
 * The verification keys of a client that signs assertions or requests: its inline `jwks`, or
 * the key set at its `jwksUri`, fetched with the SSRF-safe client (DNS
 * pinned, redirects re-validated, private addresses only with
 * WEBHOOK_ALLOW_PRIVATE_TARGETS, 256 KiB at most) and cached in this
 * process for {@link CLIENT_JWKS_TTL_MS}.
 */
@Injectable()
export class ClientJwksService {
  private readonly logger = new Logger(ClientJwksService.name);
  private readonly cache = new Map<string, CachedSet>();
  private readonly inFlight = new Map<string, Promise<CachedSet>>();

  /** Milliseconds since the epoch (replaced in tests). */
  clock: () => number = Date.now;

  /** A key resolver for verifying a client's JWS. */
  resolverFor(client: Pick<Client, 'clientId' | 'jwks' | 'jwksUri'>) {
    const resolver: ClientKeyResolver = async (refresh) => {
      if (client.jwksUri) {
        const keys = await this.remote(client.jwksUri, refresh, client);
        return { getKey: keys, refreshable: true };
      }
      if (client.jwks) {
        try {
          return {
            getKey: createLocalJWKSet(client.jwks as unknown as JSONWebKeySet),
            refreshable: false,
          };
        } catch {
          throw new ClientAssertionError('no_keys');
        }
      }
      throw new ClientAssertionError('no_keys');
    };
    return resolver;
  }

  /** Drops every cached key set (for tests). */
  clear(): void {
    this.cache.clear();
  }

  private async remote(
    url: string,
    refresh: boolean,
    client: Pick<Client, 'clientId'>,
  ): Promise<KeySet> {
    const now = this.clock();
    const cached = this.cache.get(url);
    if (cached) {
      const age = now - cached.fetchedAt;
      const fresh = age < CLIENT_JWKS_TTL_MS;
      if (fresh && (!refresh || age < CLIENT_JWKS_MIN_REFRESH_MS)) {
        return cached.keys;
      }
    }
    let pending = this.inFlight.get(url);
    if (!pending) {
      pending = this.fetch(url).finally(() => this.inFlight.delete(url));
      this.inFlight.set(url, pending);
    }
    try {
      return (await pending).keys;
    } catch (err) {
      this.logger.warn(
        `Could not fetch the jwks_uri of client "${client.clientId}": ${(err as Error).message}`,
      );
      throw new ClientAssertionError('keys_unavailable');
    }
  }

  private async fetch(url: string): Promise<CachedSet> {
    const response = await safeGet(
      url,
      { Accept: 'application/json, application/jwk-set+json' },
      { timeoutMs: FETCH_TIMEOUT_MS, maxBytes: MAX_JWKS_BYTES },
    );
    if (response.statusCode !== 200) {
      throw new Error(`answered HTTP ${response.statusCode}`);
    }
    const keys = createLocalJWKSet(JSON.parse(response.body) as JSONWebKeySet);
    const entry = { fetchedAt: this.clock(), keys };
    this.cache.delete(url);
    this.cache.set(url, entry);
    if (this.cache.size > MAX_CACHED_SETS) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    return entry;
  }
}
