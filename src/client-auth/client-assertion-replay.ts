import { createHash } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';
import { LeaderService } from '../cache/leader.service.js';

const REDIS_PREFIX = 'client_assertion:jti:';

/**
 * The single-use check of private_key_jwt client assertions (RFC 7523 §3
 * item 7): a `jti` is accepted once per client until the assertion
 * expires.
 *
 * With Redis available the claim is an atomic SET NX with the assertion's
 * remaining lifetime, shared by every replica. Without it, the claim is an
 * insert on the unique (client, jti) index of `client_assertion_jtis`, as
 * the SAML replay checks do: two copies arriving at once on any process
 * cannot both pass, and a row whose time has passed is taken over. Expired
 * rows are deleted every five minutes by the cluster leader.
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
  async claim(clientDbId: string, jti: string, until: Date): Promise<boolean> {
    const ttlSeconds = Math.max(
      1,
      Math.ceil((until.getTime() - Date.now()) / 1000),
    );
    const key =
      REDIS_PREFIX +
      createHash('sha256').update(`${clientDbId}\0${jti}`).digest('base64url');
    try {
      const set = await this.redis.setIfAbsent(key, '1', ttlSeconds);
      if (set !== null) return set;
    } catch (err) {
      this.logger.warn(
        `Redis replay check failed, using the database: ${(err as Error).message}`,
      );
    }
    return this.claimInDatabase(clientDbId, jti, until);
  }

  private async claimInDatabase(
    clientId: string,
    jti: string,
    until: Date,
  ): Promise<boolean> {
    try {
      await this.prisma.clientAssertionJti.create({
        data: { clientId, jti, expiresAt: until },
      });
      return true;
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err;
    }
    const now = new Date();
    const { count } = await this.prisma.clientAssertionJti.updateMany({
      where: { clientId, jti, expiresAt: { lte: now } },
      data: { expiresAt: until, createdAt: now },
    });
    return count === 1;
  }

  /** Deletes the `jti`s whose assertions have expired. */
  @Interval(300_000) // every 5 minutes
  async cleanupExpired(): Promise<void> {
    if (this.leader && !this.leader.isLeader()) return;
    const { count } = await this.prisma.clientAssertionJti.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    if (count > 0) {
      this.logger.debug(`Cleaned up ${count} expired client assertion jti(s)`);
    }
  }
}
