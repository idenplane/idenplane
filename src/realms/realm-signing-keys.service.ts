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
  PUBLISHED_KEYS,
  PUBLISHED_KEY_ORDER,
  rotationStatus,
  type RotationStatus,
} from './signing-key-schedule.js';

/** A realm's published signing key, as the admin API shows it (no key material). */
export interface SigningKeyView {
  kid: string;
  algorithm: string;
  createdAt: string;
  /** The key new tokens and SAML responses are signed with: the newest active one. */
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

  /** The realm's rotation settings and what its schedule does next. */
  async schedule(realmName: string): Promise<RotationStatus> {
    const realm = await this.prisma.realm.findUnique({
      where: { name: realmName },
      select: SCHEDULE_REALM_SELECT,
    });
    if (!realm) throw new NotFoundException(`Realm '${realmName}' not found`);
    return rotationStatus(
      await this.publishedKeys(realm.id),
      realm,
      realm,
      new Date(),
    );
  }

  /**
   * Adds a new key, which becomes the current signing key at once. A key the
   * schedule had published ahead of time is dropped (it never signed): the
   * schedule counts its next period from this key. With `retirePrevious`,
   * every other key of the realm is deleted in the same transaction.
   */
  async rotate(
    realmName: string,
    opts: { retirePrevious?: boolean } = {},
  ): Promise<{ current: string; retired: string[]; keys: SigningKeyView[] }> {
    const realmId = await this.realmId(realmName);
    const keyPair = await this.jwk.generateRsaKeyPair();
    const retired = await this.prisma.$transaction(async (tx) => {
      await tx.realmSigningKey.create({
        data: {
          realmId,
          ...signingKeySecrets.createData(this.crypto, keyPair),
        },
      });
      await tx.realmSigningKey.deleteMany({
        where: { realmId, active: false, activatesAt: { not: null } },
      });
      if (!opts.retirePrevious) return [];
      const others = await tx.realmSigningKey.findMany({
        where: { realmId, kid: { not: keyPair.kid } },
        select: { kid: true },
      });
      await tx.realmSigningKey.deleteMany({
        where: { realmId, kid: { not: keyPair.kid } },
      });
      return others.map((k) => k.kid);
    });
    if (retired.length) {
      this.logger.warn(
        `Realm ${realmName}: signing key rotated to ${keyPair.kid}; retired at once: ${retired.join(', ')}. Tokens they signed no longer verify.`,
      );
    } else {
      this.logger.log(
        `Realm ${realmName}: signing key rotated to ${keyPair.kid}; the previous keys stay published until retired.`,
      );
    }
    return { current: keyPair.kid, retired, keys: await this.view(realmId) };
  }

  /**
   * Deletes a key that no longer signs: nothing it signed verifies from now
   * on. The current key cannot be retired; rotate first. Retiring the key
   * the schedule published ahead of time cancels it (the schedule publishes
   * another while rotation is on).
   */
  async retire(
    realmName: string,
    kid: string,
  ): Promise<{ retired: string; keys: SigningKeyView[] }> {
    const realmId = await this.realmId(realmName);
    const current = await this.prisma.realmSigningKey.findFirst({
      where: { realmId, active: true },
      orderBy: { createdAt: 'desc' },
      select: { kid: true },
    });
    if (current?.kid === kid) {
      throw new ConflictException(
        `Key ${kid} is the realm's current signing key. Rotate first (POST .../keys/rotate), then retire it; or rotate with retirePrevious to replace it at once.`,
      );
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
      ? rotationStatus(keys, realm, realm, new Date()).retiresAt
      : {};
    let currentSeen = false;
    return keys.map((k) => {
      const status = !k.active
        ? ('next' as const)
        : currentSeen
          ? ('previous' as const)
          : ('current' as const);
      if (k.active) currentSeen = true;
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
