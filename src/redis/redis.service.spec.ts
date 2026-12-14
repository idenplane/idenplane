import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { RedisService, redisRetryDelay } from './redis.service.js';

describe('RedisService', () => {
  let service: RedisService;
  const originalEnv = process.env;

  beforeEach(async () => {
    process.env = { ...originalEnv };
    delete process.env['REDIS_URL'];
    delete process.env['REDIS_SENTINEL_HOSTS'];

    const module: TestingModule = await Test.createTestingModule({
      providers: [RedisService],
    }).compile();

    service = module.get<RedisService>(RedisService);
  });

  afterEach(async () => {
    process.env = originalEnv;
    // Trigger onModuleDestroy to clean up any open handles
    service.onModuleDestroy();
    jest.restoreAllMocks();
  });

  function captureClient() {
    let client: Redis;
    jest.spyOn(Redis.prototype, 'connect').mockImplementation(function (
      this: Redis,
    ) {
      client = this;
      return Promise.resolve();
    });
    service.onModuleInit();
    return client!;
  }

  it('backs off without stopping, even after a long outage', () => {
    expect(redisRetryDelay(1)).toBe(100);
    expect(redisRetryDelay(11)).toBe(1100);
    expect(redisRetryDelay(50)).toBe(5000);
    expect(redisRetryDelay(10_000)).toBe(5000);

    process.env['REDIS_URL'] = 'redis://redis:6379';
    const client = captureClient();
    expect(client.options.retryStrategy?.(10_000)).toBe(5000);
  });

  it('uses the same client when Redis becomes ready after an outage', () => {
    process.env['REDIS_URL'] = 'redis://redis:6379';
    const client = captureClient();
    expect(service.isConfigured()).toBe(true);
    expect(service.getClient()).toBeNull();

    client.status = 'ready';
    expect(service.getClient()).toBe(client);
    client.status = 'reconnecting';
    expect(service.getClient()).toBeNull();
    client.status = 'ready';
    expect(service.getClient()).toBe(client);
  });

  it.each(['rediss', 'REDISS'])(
    'uses the URL credentials, TLS and database with authenticated Sentinel (%s)',
    (scheme) => {
      const log = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => {});
      process.env['REDIS_URL'] = `${scheme}://app:p%40ss@unused:6380/4`;
      process.env['REDIS_SENTINEL_HOSTS'] = 'first:26380,second';
      process.env['REDIS_SENTINEL_NAME'] = 'primary';
      process.env['REDIS_SENTINEL_USERNAME'] = 'monitor';
      process.env['REDIS_SENTINEL_PASSWORD'] = 'sentinel-secret';
      process.env['REDIS_SENTINEL_TLS'] = 'true';

      const { options } = captureClient();
      expect(options).toMatchObject({
        username: 'app',
        password: 'p@ss',
        db: 4,
        enableTLSForSentinelMode: true,
        sentinelTLS: {},
        sentinelUsername: 'monitor',
        sentinelPassword: 'sentinel-secret',
        sentinels: [
          { host: 'first', port: 26380 },
          { host: 'second', port: 26379 },
        ],
        name: 'primary',
      });
      expect(options.tls).toBeDefined();
      expect(options.sentinelRetryStrategy?.(10_000)).toBe(5000);
      expect(log).toHaveBeenCalledWith(
        'Connecting to Redis via Sentinel (2 hosts)',
      );
      expect(JSON.stringify(log.mock.calls)).not.toMatch(
        /p%40ss|sentinel-secret/,
      );
    },
  );

  it('logs the endpoint without credentials and bounds outage warnings', () => {
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => {});
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    process.env['REDIS_URL'] =
      'redis://app:p%40ss@redis:6380/4?sentinelPassword=secret';

    const client = captureClient();
    expect(log).toHaveBeenCalledWith(
      'Connecting to Redis at redis://redis:6380/4',
    );
    client.emit('error', new Error('app:p%40ss'));
    client.emit('error', new Error('app:p%40ss'));
    expect(warn).toHaveBeenCalledTimes(1);
    now.mockReturnValue(32_000);
    client.emit('error', new Error('app:p%40ss'));
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify([log.mock.calls, warn.mock.calls])).not.toMatch(
      /p%40ss|secret/,
    );
  });

  it('reports invalid settings without including the malformed URL in the error', () => {
    process.env['REDIS_URL'] = 'redis://app:secret@[';
    expect(() => service.onModuleInit()).toThrow(
      'Invalid Redis connection settings',
    );
  });

  describe('when REDIS_URL is not set', () => {
    it('should be defined', () => {
      expect(service).toBeDefined();
    });

    it('isAvailable() should return false', () => {
      service.onModuleInit();
      expect(service.isAvailable()).toBe(false);
    });

    it('get() should return null', async () => {
      service.onModuleInit();
      expect(await service.get('any-key')).toBeNull();
    });

    it('set() should not throw', async () => {
      service.onModuleInit();
      await expect(service.set('key', 'val', 60)).resolves.not.toThrow();
    });

    it('del() should not throw', async () => {
      service.onModuleInit();
      await expect(service.del('key')).resolves.not.toThrow();
    });

    it('exists() should return false', async () => {
      service.onModuleInit();
      expect(await service.exists('key')).toBe(false);
    });

    it('ping() should return false', async () => {
      service.onModuleInit();
      expect(await service.ping()).toBe(false);
    });

    it('delPattern() should not throw', async () => {
      service.onModuleInit();
      await expect(service.delPattern('realm:*')).resolves.not.toThrow();
    });
  });
});
