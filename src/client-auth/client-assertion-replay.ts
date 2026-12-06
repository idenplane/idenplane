import { createHash } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';
import { LeaderService } from '../cache/leader.service.js';

const REDIS_PREFIX = 'client_assertion:jti:';
const NHI_REDIS_PREFIX = 'nhi_assertion:jti:';
const DPOP_REDIS_PREFIX = 'dpop_proof:jti:';

/** The database side of one replay scope: insert a claim, take over an expired one. */
interface ClaimStore {
  create(): Promise<unknown>;
  takeOver(now: Date): Promise<{ count: number }>;
}

/**
 * The single-use check of private_key_jwt client assertions (RFC 7523 §3
 * item 7): a `jti` is accepted once per client until the assertion
 * expires. The JWT assertions NHI identities exchange at the token endpoint
 * (RFC 7523 §2.1) use the same check, per identity ({@link claimForNhiIdentity}),
 * and so do DPoP proofs (RFC 9449 §11.1), per key ({@link claimDpopProof}).
 *
 * With Redis available the claim is an atomic SET NX with the assertion's
 * remaining lifetime, shared by every replica. Without it, the claim is an
 * insert on the unique (client, jti) index of `client_assertion_jtis` (for
 * an identity, (identity, jti) of `nhi_assertion_jtis`), as the SAML replay
 * checks do: two copies arriving at once on any process cannot both pass,
 * and a row whose time has passed is taken over. Expired rows are deleted
 * every five minutes by the cluster leader.
 */
@Injectable()
export class ClientAssertionReplayCache {
  private readonly logger = new Logger(ClientAssertionReplayCache.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() private readonly leader?: LeaderService,
  ) {}

  /**
   * Records the `jti` for the client (its database id) until `until`.
   * True when it had not been used, false for a replay.
   */
  claim(clientId: string, jti: string, until: Date): Promise<boolean> {
    return this.claimIn(REDIS_PREFIX, clientId, jti, until, {
      create: () =>
        this.prisma.clientAssertionJti.create({
          data: { clientId, jti, expiresAt: until },
        }),
      takeOver: (now) =>
        this.prisma.clientAssertionJti.updateMany({
          where: { clientId, jti, expiresAt: { lte: now } },
          data: { expiresAt: until, createdAt: now },
        }),
    });
  }

  /**
   * Records the `jti` of an NHI identity's assertion until `until`. True
   * when the identity had not used it, false for a replay.
   */
  claimForNhiIdentity(
    nhiIdentityId: string,
    jti: string,
    until: Date,
  ): Promise<boolean> {
    return this.claimIn(NHI_REDIS_PREFIX, nhiIdentityId, jti, until, {
      create: () =>
        this.prisma.nhiAssertionJti.create({
          data: { nhiIdentityId, jti, expiresAt: until },
        }),
      takeOver: (now) =>
        this.prisma.nhiAssertionJti.updateMany({
          where: { nhiIdentityId, jti, expiresAt: { lte: now } },
          data: { expiresAt: until, createdAt: now },
        }),
    });
  }

  /**
   * Records the `jti` of a DPoP proof signed by the key with thumbprint
   * `jkt` until `until` (the end of the proof's acceptance window). True
   * when the key had not used it, false for a replay.
   */
  claimDpopProof(jkt: string, jti: string, until: Date): Promise<boolean> {
    return this.claimIn(DPOP_REDIS_PREFIX, jkt, jti, until, {
      create: () =>
        this.prisma.dpopProofJti.create({
          data: { jkt, jti, expiresAt: until },
        }),
      takeOver: (now) =>
        this.prisma.dpopProofJti.updateMany({
          where: { jkt, jti, expiresAt: { lte: now } },
          data: { expiresAt: until, createdAt: now },
        }),
    });
  }

  private async claimIn(
    prefix: string,
    scopeId: string,
    jti: string,
    until: Date,
    store: ClaimStore,
  ): Promise<boolean> {
    const ttlSeconds = Math.max(
      1,
      Math.ceil((until.getTime() - Date.now()) / 1000),
    );
    const key =
      prefix +
      createHash('sha256').update(`${scopeId}\0${jti}`).digest('base64url');
    try {
      const set = await this.redis.setIfAbsent(key, '1', ttlSeconds);
      if (set !== null) return set;
    } catch (err) {
      this.logger.warn(
        `Redis replay check failed, using the database: ${(err as Error).message}`,
      );
    }
    try {
      await store.create();
      return true;
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err;
    }
    const { count } = await store.takeOver(new Date());
    return count === 1;
  }

  /** Deletes the `jti`s whose assertions have expired. */
  @Interval(300_000) // every 5 minutes
  async cleanupExpired(): Promise<void> {
    if (this.leader && !this.leader.isLeader()) return;
    const where = { expiresAt: { lt: new Date() } };
    const [clients, identities, proofs] = await Promise.all([
      this.prisma.clientAssertionJti.deleteMany({ where }),
      this.prisma.nhiAssertionJti.deleteMany({ where }),
      this.prisma.dpopProofJti.deleteMany({ where }),
    ]);
    const count = clients.count + identities.count + proofs.count;
    if (count > 0) {
      this.logger.debug(`Cleaned up ${count} expired client assertion jti(s)`);
    }
  }
}
