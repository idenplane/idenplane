import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { JwkService } from '../crypto/jwk.service.js';
import { signingKeySecrets } from '../crypto/signing-key-secrets.js';
import {
  DEFAULT_SIGNING_ALGORITHM,
  type SigningAlgorithm,
} from '../crypto/signing-algorithms.js';
import {
  PUBLISHED_KEYS,
  PUBLISHED_KEY_ORDER,
  rotationStatus,
  type RealmLifetimes,
  type RotationSettings,
  type RotationStatus,
  type ScheduledKey,
} from './signing-key-schedule.js';

/** A realm's published signing key, as the admin API shows it (no key material). */
export interface SigningKeyView {
  kid: string;
  algorithm: string;
  createdAt: string;
  /**
   * The key that signs with this algorithm: the newest active key of the
   * algorithm. Each algorithm has one; SAML signs with the RS256 one.
   */
  current: boolean;
  /**
   * `current`: signs. `previous`: replaced, still verifies what it signed.
   * `next`: published by the rotation schedule, signs from `activatesAt`.
   */
  status: 'current' | 'previous' | 'next';
  /** When the key starts (or started) signing; null if it did from its creation. */
  activatesAt: string | null;
  /** When the schedule retires a previous key; null if nothing will. */
  retiresAt: string | null;
}

/** The realm columns the key schedule reads. */
export const SCHEDULE_REALM_SELECT = {
  id: true,
  name: true,
  signingKeyRotationDays: true,
  signingKeyPrePublishHours: true,
  signingKeyRetainDays: true,
  accessTokenLifespan: true,
  refreshTokenLifespan: true,
  ssoSessionMaxLifespanRememberMe: true,
  impersonationMaxDuration: true,
} as const;

/**
 * When the schedule retires each replaced key: each algorithm's keys are a
 * schedule of their own (signing-key-schedule.ts).
 */
export function retiresAtByAlgorithm(
  keys: ReadonlyArray<ScheduledKey & { algorithm: string }>,
  realm: RotationSettings & RealmLifetimes,
  now: Date,
): Record<string, string | null> {
  const retiresAt: Record<string, string | null> = {};
  const algorithms = new Set(keys.map((k) => k.algorithm));
  for (const algorithm of algorithms) {
    Object.assign(
      retiresAt,
      rotationStatus(
        keys.filter((k) => k.algorithm === algorithm),
        realm,
        realm,
        now,
      ).retiresAt,
    );
  }
  return retiresAt;
}

/**
 * Rotation of a realm's signing keys (JWT and SAML).
 *
 * A realm publishes every active key in its JWKS (and its SAML metadata),
 * signs with the newest, and verifies a token with the published key its
 * `kid` names. Rotating adds a new key, which signs from then on; the
 * previous key stays published, so what it signed keeps verifying until an
 * admin (or the rotation schedule, SigningKeyRotationScheduler) retires it.
 * Retiring deletes the key, private half included: from then on nothing it
 * signed verifies. For a key that leaked, a rotation can retire every other
 * key at once.
 *
 * The schedule also publishes the next key ahead of time: it is in the JWKS
 * but not active, and signs nothing until the scheduler activates it.
 *
 * Every change is a write to realm_signing_keys, which the database
 * announces (cache_invalidation_triggers): each process drops its cached
 * signing key, verification keys and JWKS with the next request.
 */
@Injectable()
export class RealmSigningKeysService {
  private readonly logger = new Logger(RealmSigningKeysService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly jwk: JwkService,
  ) {}

  /** The realm's published keys, the current one first. */
  async list(realmName: string): Promise<SigningKeyView[]> {
    return this.view(await this.realmId(realmName));
  }

  /**
   * The realm's rotation settings and what its schedule does next. The
   * schedule runs for each algorithm's keys on its own; the next publication
   * and activation shown are those of the RS256 keys, and `retiresAt` covers
   * every algorithm.
   */
  async schedule(realmName: string): Promise<RotationStatus> {
    const realm = await this.prisma.realm.findUnique({
      where: { name: realmName },
      select: SCHEDULE_REALM_SELECT,
    });
    if (!realm) throw new NotFoundException(`Realm '${realmName}' not found`);
    const keys = await this.publishedKeys(realm.id);
    const now = new Date();
    const status = rotationStatus(
      keys.filter((k) => k.algorithm === DEFAULT_SIGNING_ALGORITHM),
      realm,
      realm,
      now,
    );
    return { ...status, retiresAt: retiresAtByAlgorithm(keys, realm, now) };
  }

  /**
   * Adds a new key of `algorithm` (RS256 by default), which becomes that
   * algorithm's current signing key at once; for an algorithm the realm has
   * no key of yet, this adds its first. A key of the algorithm the schedule
   * had published ahead of time is dropped (it never signed): the schedule
   * counts its next period from this key. With `retirePrevious`, every other
   * key of the algorithm is deleted in the same transaction; the keys of
   * other algorithms are left alone.
   */
  async rotate(
    realmName: string,
    opts: { retirePrevious?: boolean; algorithm?: SigningAlgorithm } = {},
  ): Promise<{ current: string; retired: string[]; keys: SigningKeyView[] }> {
    const realmId = await this.realmId(realmName);
    const algorithm = opts.algorithm ?? DEFAULT_SIGNING_ALGORITHM;
    const keyPair = await this.jwk.generateKeyPair(algorithm);
    const retired = await this.prisma.$transaction(async (tx) => {
      await tx.realmSigningKey.create({
        data: {
          realmId,
          ...signingKeySecrets.createData(this.crypto, keyPair),
        },
      });
      await tx.realmSigningKey.deleteMany({
        where: {
          realmId,
          algorithm,
          active: false,
          activatesAt: { not: null },
        },
      });
      if (!opts.retirePrevious) return [];
      const others = await tx.realmSigningKey.findMany({
        where: { realmId, algorithm, kid: { not: keyPair.kid } },
        select: { kid: true },
      });
      await tx.realmSigningKey.deleteMany({
        where: { realmId, algorithm, kid: { not: keyPair.kid } },
      });
      return others.map((k) => k.kid);
    });
    if (retired.length) {
      this.logger.warn(
        `Realm ${realmName}: ${algorithm} signing key rotated to ${keyPair.kid}; retired at once: ${retired.join(', ')}. Tokens they signed no longer verify.`,
      );
    } else {
      this.logger.log(
        `Realm ${realmName}: ${algorithm} signing key rotated to ${keyPair.kid}; the previous keys stay published until retired.`,
      );
    }
    return { current: keyPair.kid, retired, keys: await this.view(realmId) };
  }

  /**
   * Deletes a key that no longer signs: nothing it signed verifies from now
   * on. The current RS256 key cannot be retired; rotate first. The current
   * key of ES256 or EdDSA can, which stops the realm signing with that
   * algorithm: only when it is the algorithm's last key and neither the
   * realm's default nor any client's setting chooses the algorithm.
   * Retiring the key the schedule published ahead of time cancels it (the
   * schedule publishes another while rotation is on).
   */
  async retire(
    realmName: string,
    kid: string,
  ): Promise<{ retired: string; keys: SigningKeyView[] }> {
    const realmId = await this.realmId(realmName);
    const key = await this.prisma.realmSigningKey.findFirst({
      where: { realmId, kid },
      select: { kid: true, algorithm: true },
    });
    if (!key) {
      throw new NotFoundException(`Realm '${realmName}' has no key ${kid}`);
    }
    const current = await this.prisma.realmSigningKey.findFirst({
      where: { realmId, active: true, algorithm: key.algorithm },
      orderBy: { createdAt: 'desc' },
      select: { kid: true },
    });
    if (current?.kid === kid) {
      await this.assertAlgorithmUnused(realmId, key.algorithm, kid);
    }
    const { count } = await this.prisma.realmSigningKey.deleteMany({
      where: { realmId, kid },
    });
    if (count === 0) {
      throw new NotFoundException(`Realm '${realmName}' has no key ${kid}`);
    }
    this.logger.log(
      `Realm ${realmName}: signing key ${kid} retired. Tokens it signed no longer verify.`,
    );
    return { retired: kid, keys: await this.view(realmId) };
  }

  /**
   * Refuses to retire the current key of `algorithm` while anything still
   * signs with it: RS256 always (SAML, and every client that chose nothing),
   * another algorithm while a setting chooses it or older keys of it remain.
   */
  private async assertAlgorithmUnused(
    realmId: string,
    algorithm: string,
    kid: string,
  ): Promise<void> {
    if (algorithm === DEFAULT_SIGNING_ALGORITHM) {
      throw new ConflictException(
        `Key ${kid} is the realm's current RS256 signing key. Rotate first (POST .../keys/rotate), then retire it; or rotate with retirePrevious to replace it at once.`,
      );
    }
    const others = await this.prisma.realmSigningKey.findMany({
      where: { realmId, algorithm, kid: { not: kid } },
      select: { kid: true },
    });
    if (others.length > 0) {
      throw new ConflictException(
        `Key ${kid} is the realm's current ${algorithm} signing key. Retire the algorithm's other keys (${others.map((k) => k.kid).join(', ')}) first, or rotate it.`,
      );
    }
    const realm = await this.prisma.realm.findUnique({
      where: { id: realmId },
      select: { defaultSigningAlg: true },
    });
    const clients = await this.prisma.client.findMany({
      where: {
        realmId,
        OR: [
          { idTokenSignedResponseAlg: algorithm },
          { accessTokenSignedResponseAlg: algorithm },
        ],
      },
      select: { clientId: true },
      take: 5,
    });
    if (realm?.defaultSigningAlg === algorithm || clients.length > 0) {
      const users = [
        ...(realm?.defaultSigningAlg === algorithm
          ? ['the realm default (defaultSigningAlg)']
          : []),
        ...clients.map((c) => `client ${c.clientId}`),
      ];
      throw new ConflictException(
        `Key ${kid} is the realm's only ${algorithm} key, and ${users.join(', ')} still sign with ${algorithm}. Choose another algorithm there first.`,
      );
    }
  }

  private async realmId(realmName: string): Promise<string> {
    const realm = await this.prisma.realm.findUnique({
      where: { name: realmName },
      select: { id: true },
    });
    if (!realm) throw new NotFoundException(`Realm '${realmName}' not found`);
    return realm.id;
  }

  private publishedKeys(realmId: string) {
    return this.prisma.realmSigningKey.findMany({
      where: { realmId, ...PUBLISHED_KEYS },
      orderBy: PUBLISHED_KEY_ORDER,
      select: {
        id: true,
        kid: true,
        algorithm: true,
        active: true,
        createdAt: true,
        activatesAt: true,
      },
    });
  }

  private async view(realmId: string): Promise<SigningKeyView[]> {
    const [keys, realm] = await Promise.all([
      this.publishedKeys(realmId),
      this.prisma.realm.findUnique({
        where: { id: realmId },
        select: SCHEDULE_REALM_SELECT,
      }),
    ]);
    const retiresAt = realm
      ? retiresAtByAlgorithm(keys, realm, new Date())
      : {};
    // Each algorithm has its own current key: its newest active one.
    const currentSeen = new Set<string>();
    return keys.map((k) => {
      const status = !k.active
        ? ('next' as const)
        : currentSeen.has(k.algorithm)
          ? ('previous' as const)
          : ('current' as const);
      if (k.active) currentSeen.add(k.algorithm);
      return {
        kid: k.kid,
        algorithm: k.algorithm,
        createdAt: k.createdAt.toISOString(),
        current: status === 'current',
        status,
        activatesAt: k.activatesAt?.toISOString() ?? null,
        retiresAt: retiresAt[k.kid] ?? null,
      };
    });
  }
}
