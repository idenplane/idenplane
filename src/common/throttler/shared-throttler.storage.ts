import { Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { RedisService } from '../../redis/redis.service.js';
import { BucketedThrottlerStorage } from './bucketed-throttler.storage.js';

type ThrottlerStorageRecord = Awaited<
  ReturnType<ThrottlerStorage['increment']>
>;

/** Keeps the throttle counters apart from the app's other Redis keys. */
export const THROTTLE_KEY_PREFIX = 'throttle:';

/**
 * Counts one request, atomically. KEYS: the hit counter, the block marker.
 * ARGV: ttl, limit, block duration (all ms). Returns the hits, the counter's
 * remaining ms and the block's remaining ms (<= 0: not blocked).
 *
 * The window is fixed: it starts with the first hit and lasts ttl. Over the
 * limit, the key is blocked for the block duration, and the counter is made
 * to end with the block, so the first request after it starts afresh, as
 * with @nestjs/throttler's own storage.
 */
export const INCREMENT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  ttl = tonumber(ARGV[1])
  redis.call('PEXPIRE', KEYS[1], ttl)
end
local block = redis.call('PTTL', KEYS[2])
local duration = tonumber(ARGV[3])
if block < 0 and hits > tonumber(ARGV[2]) and duration > 0 then
  block = duration
  redis.call('SET', KEYS[2], '1', 'PX', duration)
  ttl = duration
  redis.call('PEXPIRE', KEYS[1], duration)
end
return {hits, ttl, block}
`;

/**
 * The throttler storage when Redis is configured: every instance, and every
 * worker of each, counts in the same Redis keys, so THROTTLE_LIMIT holds for
 * the whole deployment and the counts survive restarts. One round trip to
 * Redis per request.
 *
 * It uses the app's one Redis connection (RedisService), which RedisService
 * opens and closes: no connection of its own.
 *
 * While Redis is down or a command fails, requests are counted in this
 * process's memory instead, with the limit split between the container's
 * workers as without Redis. This fails open, like the realm rate limits,
 * the revoked-token list and TOTP replay, which also carry on without Redis:
 * the throttle is a coarse flood guard, and refusing every request because
 * its counter is unreachable would turn a Redis outage into a full outage.
 * During the outage the limit is per container again, as it is without Redis.
 *
 * (@nest-lab/throttler-storage-redis does the same with a similar script,
 * but does not support NestJS 12.)
 */
export class SharedThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger('Throttler');
  private readonly memory = new BucketedThrottlerStorage();
  private inFallback = false;

  /**
   * @param workers the container's worker processes, which split the limit
   *   between them while counting in memory.
   */
  constructor(
    private readonly redis: RedisService,
    private readonly workers: number,
  ) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const client = this.redis.getClient();
    if (client) {
      try {
        // One hash tag, so both keys are in the same slot on a cluster.
        const base = `{${THROTTLE_KEY_PREFIX}${key}:${throttlerName}}`;
        const [hits, ttlMs, blockMs] = (await client.eval(
          INCREMENT_SCRIPT,
          2,
          `${base}:hits`,
          `${base}:blocked`,
          ttl,
          limit,
          blockDuration,
        )) as [number, number, number];
        if (this.inFallback) {
          this.inFallback = false;
          this.logger.log('Redis is back: request throttle shared again');
        }
        const timeToExpire = Math.ceil(ttlMs / 1000);
        // Without a block duration, a request over the limit is refused
        // until the window ends.
        const isBlocked = blockMs > 0 || hits > limit;
        return {
          totalHits: hits,
          timeToExpire,
          isBlocked,
          timeToBlockExpire:
            blockMs > 0
              ? Math.ceil(blockMs / 1000)
              : isBlocked
                ? timeToExpire
                : 0,
        };
      } catch (err) {
        this.fallBack((err as Error).message);
      }
    } else {
      this.fallBack('Redis is not connected');
    }
    return this.memory.increment(
      key,
      ttl,
      Math.max(1, Math.ceil(limit / this.workers)),
      blockDuration,
      throttlerName,
    );
  }

  /** Stops the in-memory fallback's sweep. The Redis connection is not ours. */
  shutdown(): void {
    this.memory.shutdown();
  }

  /** Warns once per outage, not on every request. */
  private fallBack(reason: string): void {
    if (this.inFallback) return;
    this.inFallback = true;
    this.logger.warn(
      `${reason}: counting the request throttle in memory, per container, until it is back`,
    );
  }
}
