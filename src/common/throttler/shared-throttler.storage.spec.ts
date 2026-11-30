import { Logger } from '@nestjs/common';
import Redis from 'ioredis';
import type { RedisService } from '../../redis/redis.service.js';
import {
  INCREMENT_SCRIPT,
  SharedThrottlerStorage,
  THROTTLE_KEY_PREFIX,
} from './shared-throttler.storage.js';

const TTL = 60_000;

/** RedisService as the storage sees it: the client, or null while down. */
const redisService = (client: () => Redis | null) =>
  ({ getClient: client }) as unknown as RedisService;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('SharedThrottlerStorage', () => {
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;
  let storages: SharedThrottlerStorage[];

  const storage = (redis: RedisService, workers = 1) => {
    const s = new SharedThrottlerStorage(redis, workers);
    storages.push(s);
    return s;
  };
  const hit = (s: SharedThrottlerStorage, limit = 3, key = 'ip') =>
    s.increment(key, TTL, limit, TTL, 'default');

  beforeEach(() => {
    storages = [];
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    storages.forEach((s) => s.shutdown());
    warn.mockRestore();
    log.mockRestore();
  });

  describe('while Redis is down', () => {
    it('counts in memory with the limit split between workers, and warns once', async () => {
      const s = storage(
        redisService(() => null),
        2,
      );

      // A limit of 4 for the container is 2 for this worker.
      expect(await hit(s, 4)).toMatchObject({ isBlocked: false });
      expect(await hit(s, 4)).toMatchObject({ isBlocked: false });
      expect(await hit(s, 4)).toMatchObject({ isBlocked: true });

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/not connected.*in memory/);
    });
  });

  describe('with a Redis client (no server needed)', () => {
    let client: Redis;
    let evalSpy: jest.SpyInstance;

    beforeEach(() => {
      // A real client that never connects: its commands are mocked.
      client = new Redis({ lazyConnect: true, enableOfflineQueue: false });
      evalSpy = jest.spyOn(client, 'eval');
    });

    afterEach(() => {
      client.disconnect();
    });

    it('counts in Redis under its own key prefix, on the given client', async () => {
      evalSpy.mockResolvedValue([2, 59_500, -2]);
      const s = storage(redisService(() => client));

      expect(await hit(s)).toEqual({
        totalHits: 2,
        timeToExpire: 60,
        isBlocked: false,
        timeToBlockExpire: 0,
      });
      expect(evalSpy).toHaveBeenCalledWith(
        INCREMENT_SCRIPT,
        2,
        `{${THROTTLE_KEY_PREFIX}ip:default}:hits`,
        `{${THROTTLE_KEY_PREFIX}ip:default}:blocked`,
        TTL,
        3,
        TTL,
      );
      expect(warn).not.toHaveBeenCalled();
    });

    it('reports a block from Redis', async () => {
      evalSpy.mockResolvedValue([4, 60_000, 60_000]);
      const s = storage(redisService(() => client));

      expect(await hit(s)).toEqual({
        totalHits: 4,
        timeToExpire: 60,
        isBlocked: true,
        timeToBlockExpire: 60,
      });
    });

    it('fails open to memory when a command fails, warns once, and says when Redis is back', async () => {
      evalSpy.mockRejectedValue(new Error('Connection is closed.'));
      const s = storage(redisService(() => client));

      for (let i = 1; i <= 3; i++) {
        expect(await hit(s)).toMatchObject({ totalHits: i, isBlocked: false });
      }
      expect(await hit(s)).toMatchObject({ isBlocked: true });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/Connection is closed.*in memory/);

      evalSpy.mockResolvedValue([1, TTL, -2]);
      expect(await hit(s)).toMatchObject({ totalHits: 1, isBlocked: false });
      expect(log).toHaveBeenCalledWith(
        'Redis is back: request throttle shared again',
      );
    });
  });

  // Against a real Redis server: set REDIS_TEST_URL (e.g. redis://localhost:6379).
  const describeRedis = process.env['REDIS_TEST_URL']
    ? describe
    : describe.skip;

  describeRedis('against a real Redis', () => {
    let clients: Redis[];

    const connect = async () => {
      const c = new Redis(process.env['REDIS_TEST_URL']!, {
        enableOfflineQueue: false,
        lazyConnect: true,
      });
      await c.connect();
      clients.push(c);
      return c;
    };
    const connections = async (c: Redis) =>
      String(await c.call('client', 'list'))
        .trim()
        .split('\n').length;

    beforeEach(async () => {
      clients = [];
      await (await connect()).flushdb();
    });

    afterEach(async () => {
      await Promise.all(clients.map((c) => c.quit()));
    });

    it('shares the count between two instances, each on its own connection', async () => {
      const a = await connect();
      const b = await connect();
      const before = await connections(a);
      const replicaA = storage(redisService(() => a));
      const replicaB = storage(redisService(() => b));

      expect(await hit(replicaA)).toMatchObject({ totalHits: 1 });
      expect(await hit(replicaB)).toMatchObject({ totalHits: 2 });
      expect(await hit(replicaA)).toMatchObject({
        totalHits: 3,
        isBlocked: false,
      });
      expect(await hit(replicaB)).toMatchObject({ isBlocked: true });
      expect(await hit(replicaA)).toMatchObject({ isBlocked: true });

      // Other clients are counted apart.
      expect(await hit(replicaB, 3, 'other-ip')).toMatchObject({
        totalHits: 1,
      });
      // No connection was opened besides the ones handed in.
      expect(await connections(a)).toBe(before);
      expect(warn).not.toHaveBeenCalled();
    });

    it('blocks for the block duration, then starts afresh', async () => {
      const s = storage(redisService(() => clients[0]));
      const quick = () => s.increment('ip', TTL, 1, 300, 'default');

      expect(await quick()).toMatchObject({ totalHits: 1, isBlocked: false });
      expect(await quick()).toMatchObject({
        isBlocked: true,
        timeToBlockExpire: 1,
      });
      await sleep(400);
      expect(await quick()).toMatchObject({ totalHits: 1, isBlocked: false });
    });

    it('without a block duration, refuses until the window ends', async () => {
      const s = storage(redisService(() => clients[0]));
      const noBlock = () => s.increment('ip', 300, 1, 0, 'default');

      expect(await noBlock()).toMatchObject({ isBlocked: false });
      expect(await noBlock()).toMatchObject({
        isBlocked: true,
        timeToBlockExpire: 1,
      });
      await sleep(400);
      expect(await noBlock()).toMatchObject({
        totalHits: 1,
        isBlocked: false,
      });
    });

    it('keeps the count across a restart', async () => {
      const c = clients[0];
      await hit(storage(redisService(() => c)));
      await hit(storage(redisService(() => c)));

      const restarted = storage(redisService(() => c));
      expect(await hit(restarted)).toMatchObject({ totalHits: 3 });
    });
  });
});
