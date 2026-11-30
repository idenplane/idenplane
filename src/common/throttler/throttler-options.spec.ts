import { Controller, Get, INestApplication, Logger } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { RedisModule } from '../../redis/redis.module.js';
import { RedisService } from '../../redis/redis.service.js';
import { BucketedThrottlerStorage } from './bucketed-throttler.storage.js';
import { SharedThrottlerStorage } from './shared-throttler.storage.js';
import { throttlerOptions } from './throttler-options.js';

describe('throttlerOptions', () => {
  const redis = { getClient: () => null } as unknown as RedisService;
  let log: jest.SpyInstance;

  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    log.mockRestore();
  });

  it('counts in memory without REDIS_URL, with the limit split between workers', () => {
    const options = throttlerOptions(redis, { THROTTLE_LIMIT: '100' }, 4);

    expect(options).toMatchObject({
      throttlers: [{ ttl: 60_000, limit: 25 }],
    });
    expect(
      (options as { storage: unknown }).storage instanceof
        BucketedThrottlerStorage,
    ).toBe(true);
    (options as { storage: BucketedThrottlerStorage }).storage.shutdown();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/in memory, per container/);
  });

  it('counts in Redis with REDIS_URL, with the whole limit for the deployment', () => {
    const options = throttlerOptions(
      redis,
      {
        REDIS_URL: 'redis://redis:6379',
        THROTTLE_TTL: '1000',
        THROTTLE_LIMIT: '100',
      },
      4,
    );

    expect(options).toMatchObject({ throttlers: [{ ttl: 1000, limit: 100 }] });
    expect(
      (options as { storage: unknown }).storage instanceof
        SharedThrottlerStorage,
    ).toBe(true);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/in Redis, shared/);
  });

  it('never splits the limit below one request', () => {
    const options = throttlerOptions(redis, { THROTTLE_LIMIT: '2' }, 8);
    expect(options).toMatchObject({ throttlers: [{ limit: 1 }] });
    (options as { storage: BucketedThrottlerStorage }).storage.shutdown();
  });

  // Against a real Redis server: set REDIS_TEST_URL (e.g. redis://localhost:6379).
  const describeRedis = process.env['REDIS_TEST_URL']
    ? describe
    : describe.skip;

  describeRedis('two app instances on one Redis', () => {
    @Controller()
    class PingController {
      @Get('ping')
      ping() {
        return 'pong';
      }
    }

    const originalEnv = process.env;
    let apps: INestApplication[];

    const start = async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          RedisModule,
          ThrottlerModule.forRootAsync({
            inject: [RedisService],
            useFactory: throttlerOptions,
          }),
        ],
        controllers: [PingController],
        providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
      }).compile();
      const app = moduleRef.createNestApplication({ logger: false });
      await app.init();
      apps.push(app);
      const redisService = app.get(RedisService);
      // Connected is not ready yet: wait until commands are accepted.
      while (redisService.getClient()?.status !== 'ready') {
        await new Promise((r) => setTimeout(r, 10));
      }
      return app;
    };

    beforeEach(async () => {
      process.env = {
        ...originalEnv,
        REDIS_URL: process.env['REDIS_TEST_URL'],
        THROTTLE_LIMIT: '3',
        THROTTLE_TTL: '60000',
      };
      apps = [];
      await (await start()).get(RedisService).delPattern('*throttle:*');
    });

    afterEach(async () => {
      await Promise.all(apps.map((app) => app.close()));
      process.env = originalEnv;
    });

    it('refuses the request over the limit, whichever instance serves it', async () => {
      const [a, b] = [apps[0], await start()];
      const get = (app: INestApplication) =>
        request(app.getHttpServer()).get('/ping');

      expect((await get(a)).status).toBe(200);
      expect((await get(b)).status).toBe(200);
      expect((await get(a)).status).toBe(200);
      expect((await get(b)).status).toBe(429);
      expect((await get(a)).status).toBe(429);
    });
  });
});
