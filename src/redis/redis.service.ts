import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import Redis, { type RedisOptions } from 'ioredis';

/** Used for both Redis sockets and Sentinel discovery. */
export function redisRetryDelay(attempt: number): number {
  return Math.min(attempt * 100, 5_000);
}

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis | null = null;

  onModuleInit() {
    // ioredis uses a case-sensitive scheme check to turn on data-node TLS.
    const redisUrl = process.env['REDIS_URL']?.replace(
      /^rediss?:\/\//i,
      (scheme) => scheme.toLowerCase(),
    );
    if (!redisUrl) {
      this.logger.log('REDIS_URL not set — Redis cache disabled');
      return;
    }

    const options: RedisOptions = {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 3,
      retryStrategy: redisRetryDelay,
    };
    const sentinelHosts = process.env['REDIS_SENTINEL_HOSTS'];
    if (sentinelHosts) {
      options.sentinels = sentinelHosts.split(',').map((h) => {
        const [host, portStr] = h.trim().split(':');
        return { host, port: parseInt(portStr ?? '26379', 10) };
      });
      options.name = process.env['REDIS_SENTINEL_NAME'] ?? 'mymaster';
      options.sentinelUsername = process.env['REDIS_SENTINEL_USERNAME'];
      options.sentinelPassword = process.env['REDIS_SENTINEL_PASSWORD'];
      options.sentinelTLS =
        process.env['REDIS_SENTINEL_TLS'] === 'true' ? {} : undefined;
      options.sentinelRetryStrategy = redisRetryDelay;
      // In ioredis, this flag enables TLS on the Sentinel-discovered data
      // socket. TLS to the Sentinel endpoints themselves is set separately.
      options.enableTLSForSentinelMode = redisUrl.startsWith('rediss://');
      this.logger.log(
        `Connecting to Redis via Sentinel (${options.sentinels.length} hosts)`,
      );
    } else {
      // Query parameters may also contain credentials. Only log the endpoint
      // and database index, even when the URL cannot be parsed.
      let endpoint = 'the configured endpoint';
      try {
        const url = new URL(redisUrl);
        if (url.protocol === 'redis:' || url.protocol === 'rediss:') {
          const db = url.pathname.slice(1) || url.searchParams.get('db');
          endpoint = `${url.protocol}//${url.host}${db && /^\d+$/.test(db) ? `/${db}` : ''}`;
        }
      } catch {
        // Never echo the raw configuration.
      }
      this.logger.log(`Connecting to Redis at ${endpoint}`);
    }

    // ioredis parses credentials, TLS and database from the URL in both
    // modes. The Sentinel connector discovers the data node host and port.
    try {
      this.client = new Redis(redisUrl, options);
    } catch {
      throw new Error(
        'Invalid Redis connection settings. Check REDIS_URL and the Sentinel options.',
      );
    }
    let nextWarningAt = 0;
    this.client.on('error', (err: NodeJS.ErrnoException) => {
      if (Date.now() < nextWarningAt) return;
      nextWarningAt = Date.now() + 30_000;
      this.logger.warn(
        `Redis connection error (${err.code ?? err.name}); retrying when disconnected`,
      );
    });
    this.client.on('ready', () => this.logger.log('Redis ready'));

    // The retry strategies keep the client alive after the initial rejection.
    void this.client.connect().catch(() => {});
  }

  onModuleDestroy() {
    this.client?.disconnect();
    this.client = null;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  isAvailable(): boolean {
    return this.client?.status === 'ready';
  }

  async get(key: string): Promise<string | null> {
    if (!this.isAvailable()) return null;
    return this.client!.get(key);
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    if (!this.isAvailable()) return;
    await this.client!.set(key, value, 'EX', ttlSeconds);
  }

  /**
   * Sets the key only if it does not exist (SET NX EX), atomically: true
   * when this call set it, false when it was already there, null when Redis
   * is not available.
   */
  async setIfAbsent(
    key: string,
    value: string,
    ttlSeconds: number,
  ): Promise<boolean | null> {
    if (!this.isAvailable()) return null;
    const result = await this.client!.set(key, value, 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  async del(key: string): Promise<void> {
    if (!this.isAvailable()) return;
    await this.client!.del(key);
  }

  async exists(key: string): Promise<boolean> {
    if (!this.isAvailable()) return false;
    const count = await this.client!.exists(key);
    return count > 0;
  }

  /**
   * Atomically increment a key by 1 and set TTL if the key is new.
   * Uses native Redis INCR (atomic, no race condition).
   * Returns the new count after increment.
   */
  async incr(key: string, ttlSeconds: number): Promise<number> {
    if (!this.isAvailable()) return 0;
    const count = await this.client!.incr(key);
    // Set TTL only on the first increment (when count becomes 1)
    if (count === 1) {
      await this.client!.expire(key, ttlSeconds);
    }
    return count;
  }

  /**
   * Atomically decrement a key by 1. Used to undo a rejected request's INCR so
   * throttled retries do not keep inflating the rate-limit counter.
   */
  async decr(key: string): Promise<number> {
    if (!this.isAvailable()) return 0;
    return this.client!.decr(key);
  }

  /** Delete all keys matching a glob pattern (uses SCAN to avoid blocking). */
  async delPattern(pattern: string): Promise<void> {
    if (!this.isAvailable()) return;
    let cursor = '0';
    do {
      const [nextCursor, keys] = await this.client!.scan(
        cursor,
        'MATCH',
        pattern,
        'COUNT',
        100,
      );
      cursor = nextCursor;
      if (keys.length > 0) {
        await this.client!.del(...keys);
      }
    } while (cursor !== '0');
  }

  /** Ping Redis. Returns true on success. */
  async ping(): Promise<boolean> {
    if (!this.isAvailable()) return false;
    try {
      const result = await this.client!.ping();
      return result === 'PONG';
    } catch {
      return false;
    }
  }

  /**
   * Get the raw Redis client for advanced operations.
   * Returns null if Redis is unavailable.
   */
  getClient(): Redis | null {
    return this.isAvailable() ? this.client : null;
  }

  // ─── Atomic Set (SADD / SREM / SMEMBERS / EXPIRE) ───────────

  /**
   * Atomically add one or more members to a Redis Set.
   * Safe for concurrent callers — no read-modify-write needed.
   */
  async sadd(key: string, ...members: string[]): Promise<void> {
    if (!this.isAvailable()) return;
    await this.client!.sadd(key, ...members);
  }

  /**
   * Remove one or more members from a Redis Set.
   * No-ops silently if the member is not present.
   */
  async srem(key: string, ...members: string[]): Promise<void> {
    if (!this.isAvailable()) return;
    await this.client!.srem(key, ...members);
  }

  /**
   * Return all members of a Redis Set, or an empty array if the key
   * does not exist or Redis is unavailable.
   */
  async smembers(key: string): Promise<string[]> {
    if (!this.isAvailable()) return [];
    return this.client!.smembers(key);
  }

  /**
   * Set the TTL (in seconds) on an existing key.
   * Used to refresh expiry after a SADD without overwriting the value.
   */
  async expire(key: string, ttlSeconds: number): Promise<void> {
    if (!this.isAvailable()) return;
    await this.client!.expire(key, ttlSeconds);
  }
}
