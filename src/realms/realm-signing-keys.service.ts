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

/** A realm's published signing key, as the admin API shows it (no key material). */
export interface SigningKeyView {
  kid: string;
  algorithm: string;
  createdAt: string;
  /** The key new tokens and SAML responses are signed with: the newest one. */
  current: boolean;
}

/**
 * Rotation of a realm's signing keys (JWT and SAML).
 *
 * A realm publishes every active key in its JWKS (and its SAML metadata),
 * signs with the newest, and verifies a token with the published key its
 * `kid` names. Rotating adds a new key, which signs from then on; the
 * previous key stays published, so what it signed keeps verifying until an
 * admin retires it. Retiring deletes the key, private half included: from
 * then on nothing it signed verifies. For a key that leaked, a rotation can
 * retire every other key at once.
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
   * Adds a new key, which becomes the current signing key. With
   * `retirePrevious`, every other key of the realm is deleted in the same
   * transaction.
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
   * on. The current key cannot be retired; rotate first.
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

  private async view(realmId: string): Promise<SigningKeyView[]> {
    const keys = await this.prisma.realmSigningKey.findMany({
      where: { realmId, active: true },
      orderBy: { createdAt: 'desc' },
      select: { kid: true, algorithm: true, createdAt: true },
    });
    return keys.map((k, i) => ({
      kid: k.kid,
      algorithm: k.algorithm,
      createdAt: k.createdAt.toISOString(),
      current: i === 0,
    }));
  }
}
