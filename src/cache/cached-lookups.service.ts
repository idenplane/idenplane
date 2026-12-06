import { Injectable, Logger } from '@nestjs/common';
import type { Client, Prisma, RealmSigningKey } from '@prisma/client';
import { decodeProtectedHeader } from 'jose';
import { PrismaService } from '../prisma/prisma.service.js';
import { CacheService } from './cache.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { signingKeySecrets } from '../crypto/signing-key-secrets.js';
import {
  DEFAULT_SIGNING_ALGORITHM,
  sortedAlgorithms,
  tokenSigningAlgorithm,
  type SigningAlgorithm,
} from '../crypto/signing-algorithms.js';
import type { UserGrants } from '../auth/user-grants.js';
import { SigningKeyUnavailableError } from '../auth/signing-key-unavailable.error.js';
import {
  PUBLISHED_KEYS,
  PUBLISHED_KEY_ORDER,
} from '../realms/signing-key-schedule.js';

/** The user columns a token or an introspection response can carry. */
const USER_PROFILE_SELECT = {
  id: true,
  realmId: true,
  username: true,
  email: true,
  emailVerified: true,
  firstName: true,
  lastName: true,
  enabled: true,
  federationLink: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

export type UserProfile = Prisma.UserGetPayload<{
  select: typeof USER_PROFILE_SELECT;
}>;

/** A published signing key, public half only. */
export interface VerificationKey {
  kid: string;
  algorithm: string;
  publicKey: string;
  createdAt: Date;
  /** Signs or signed; false for a key the schedule published ahead of time. */
  active?: boolean;
}

/**
 * The lookups every token, introspection and verification request makes,
 * served from the in-process cache (CacheService) and kept current by the
 * database's own change announcements: a disabled client, a rotated secret
 * or a new signing key is seen by the next request on every process.
 *
 * In-process only, never Redis: a client row holds its secret hash and a
 * signing key its private key.
 */
@Injectable()
export class CachedLookupsService {
  private readonly logger = new Logger(CachedLookupsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly crypto: CryptoService,
  ) {}

  /** A realm's client by its client_id, or null. */
  async client(realmId: string, clientId: string): Promise<Client | null> {
    const cached = this.cache.getLocalClientRow<Client>(realmId, clientId);
    if (cached) return cached;
    const client = await this.prisma.client.findUnique({
      where: { realmId_clientId: { realmId, clientId } },
    });
    if (client) this.cache.setLocalClientRow(realmId, clientId, client);
    return client;
  }

  /**
   * The realm's current signing key, for new tokens and SAML responses: the
   * newest active one, or null if the realm has none. `privateKey` is the
   * decrypted PEM (it is encrypted at rest); it stays in this process.
   * Verifying a token takes `verificationKey`, which also accepts the keys a
   * rotation left published.
   */
  async activeSigningKey(
    realmId: string,
    /**
     * Each algorithm has its own keys and its own current key. RS256 by
     * default: SAML and the server's own internal JWTs sign with it.
     */
    algorithm: SigningAlgorithm = DEFAULT_SIGNING_ALGORITHM,
  ): Promise<RealmSigningKey | null> {
    const cached = this.cache.getLocalSigningKey<RealmSigningKey>(
      realmId,
      algorithm,
    );
    if (cached) return cached;
    const stored = await this.prisma.realmSigningKey.findFirst({
      where: { realmId, active: true, algorithm },
      orderBy: { createdAt: 'desc' },
    });
    if (!stored) return null;
    const key = {
      ...stored,
      privateKey: signingKeySecrets.privateKeyPem(this.crypto, stored),
    };
    this.cache.setLocalSigningKey(realmId, key, algorithm);
    return key;
  }

  /**
   * The key that signs a token: the current key of `chosen` (a client's
   * `idTokenSignedResponseAlg` or `accessTokenSignedResponseAlg`), else of
   * the realm's `defaultSigningAlg`, else RS256.
   *
   * Fails closed: when that algorithm has no active key, it throws
   * SigningKeyUnavailableError (`server_error`) and logs the realm, client
   * and algorithm, rather than signing with another algorithm. The admin API
   * refuses to remove the last key of an algorithm in use, so this only
   * happens when keys were removed behind its back (a database edit). Null
   * only for RS256 in a realm without any key, as before.
   */
  async tokenSigningKey(
    realm: { id: string; name?: string; defaultSigningAlg?: string | null },
    chosen?: string | null,
    clientId?: string | null,
  ): Promise<RealmSigningKey | null> {
    const algorithm = tokenSigningAlgorithm(realm, chosen);
    const key = await this.activeSigningKey(realm.id, algorithm);
    if (key || algorithm === DEFAULT_SIGNING_ALGORITHM) return key;
    this.logger.error(
      `Token not issued: realm ${realm.name ?? realm.id}, client ${clientId ?? '(none)'}, algorithm ${algorithm}: the realm has no active ${algorithm} signing key. Add one (POST /admin/realms/{realm}/keys/rotate) or change the setting that selects it.`,
    );
    throw new SigningKeyUnavailableError(algorithm);
  }

  /**
   * The algorithms the realm signs with: those of its active keys, in
   * SIGNING_ALGORITHMS order (RS256 first). For discovery and for the
   * settings that choose one.
   */
  async signingAlgorithms(realmId: string): Promise<SigningAlgorithm[]> {
    const keys = await this.verificationKeys(realmId);
    return sortedAlgorithms(
      keys.filter((k) => k.active !== false).map((k) => k.algorithm),
    );
  }

  /**
   * The realm's published keys, newest (the current signing key) first:
   * every active key, the ones a rotation left behind included, until they
   * are retired, then the key the rotation schedule published ahead of time.
   * Public halves only. These are the keys in the realm's JWKS, and the only
   * ones a token of the realm verifies with. The pending key verifies too:
   * a process that saw its activation first may already sign with it.
   */
  async verificationKeys(realmId: string): Promise<VerificationKey[]> {
    const cached =
      this.cache.getLocalVerificationKeys<VerificationKey[]>(realmId);
    if (cached) return cached;
    const keys = await this.prisma.realmSigningKey.findMany({
      where: { realmId, ...PUBLISHED_KEYS },
      orderBy: PUBLISHED_KEY_ORDER,
      select: {
        kid: true,
        algorithm: true,
        publicKey: true,
        createdAt: true,
        active: true,
      },
    });
    this.cache.setLocalVerificationKeys(realmId, keys);
    return keys;
  }

  /**
   * The published key that verifies `token`: the one its header's `kid`
   * names, or null if the realm publishes no such key (retired, from
   * another realm, or forged) or the token is not a JWT. A token without a
   * `kid` gets the current key, as before rotation existed; every token this
   * server signs carries one. Callers treat null as an invalid token.
   */
  async verificationKey(
    realmId: string,
    token: string,
  ): Promise<VerificationKey | null> {
    let kid: string | undefined;
    try {
      kid = decodeProtectedHeader(token).kid;
    } catch {
      return null;
    }
    const keys = await this.verificationKeys(realmId);
    if (kid === undefined) return keys[0] ?? null;
    return keys.find((k) => k.kid === kid) ?? null;
  }

  /**
   * A user's profile as tokens and introspection see it (no credentials),
   * or null if there is no such user. Kept current by the database: a
   * disabled or renamed user is seen by the next request on every process.
   */
  async userProfile(userId: string): Promise<UserProfile | null> {
    return this.cache.localUser(userId, () =>
      this.prisma.user.findUnique({
        where: { id: userId },
        select: USER_PROFILE_SELECT,
      }),
    );
  }

  /**
   * What a user is granted, computed by `load` on a miss: their roles,
   * direct and through groups, and their attribute claims. Dropped whenever
   * any of those rows change.
   */
  userGrants(
    userId: string,
    load: () => Promise<UserGrants>,
  ): Promise<UserGrants> {
    return this.cache.localUserGrants(userId, load);
  }

  /**
   * Whether the session `sessionId` still exists (logout, revocation and
   * the session cap delete it). Kept current by the database: an ended
   * session is seen by the next request on every process.
   */
  async sessionExists(sessionId: string): Promise<boolean> {
    const found = await this.cache.localSession(sessionId, () =>
      this.prisma.session.findUnique({
        where: { id: sessionId },
        select: { id: true },
      }),
    );
    return found !== null;
  }

  /** A realm's protocol mappers for a set of scopes, read by `load` on a miss. */
  scopeMappers<T extends object>(
    realmId: string,
    scopeNames: string[],
    load: () => Promise<T>,
  ): Promise<T> {
    return this.cache.localScopeMappers(realmId, scopeNames, load);
  }

  /**
   * The client scopes a client may be granted (its default and optional
   * ones), read by `load` on a miss. Dropped whenever a client scope or an
   * assignment changes.
   */
  clientScopes<T extends object>(
    clientDbId: string,
    load: () => Promise<T>,
  ): Promise<T> {
    return this.cache.localClientScopes(clientDbId, load);
  }

  /** The names of a realm's client scopes, read by `load` on a miss. */
  realmScopeNames<T extends object>(
    realmId: string,
    load: () => Promise<T>,
  ): Promise<T> {
    return this.cache.localRealmScopeNames(realmId, load);
  }
}
