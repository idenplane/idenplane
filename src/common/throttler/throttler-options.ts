import { Logger } from '@nestjs/common';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import type { RedisService } from '../../redis/redis.service.js';
import { workerCount } from '../utils/cpu-count.util.js';
import { BucketedThrottlerStorage } from './bucketed-throttler.storage.js';
import { SharedThrottlerStorage } from './shared-throttler.storage.js';

/**
 * The global request throttle: THROTTLE_LIMIT requests per THROTTLE_TTL ms
 * per client.
 *
 * With REDIS_URL set, the counts are kept in Redis and shared by every
 * instance and worker, so the limit is for the whole deployment. Without it
 * they are kept in each process's memory, where the limit is per container:
 * split between the container's workers, since each counts only the requests
 * it serves.
 */
export function throttlerOptions(
  redis: RedisService,
  env: NodeJS.ProcessEnv = process.env,
  workers: number = workerCount(),
): ThrottlerModuleOptions {
  const ttl = parseInt(env['THROTTLE_TTL'] ?? '60000', 10);
  const limit = parseInt(env['THROTTLE_LIMIT'] ?? '100', 10);
  const logger = new Logger('Throttler');

  if (env['REDIS_URL']) {
    logger.log('Request throttle counted in Redis, shared by all instances');
    return {
      throttlers: [{ ttl, limit }],
      storage: new SharedThrottlerStorage(redis, workers),
    };
  }

  logger.log(
    'Request throttle counted in memory, per container (REDIS_URL not set)',
  );
  return {
    throttlers: [{ ttl, limit: Math.max(1, Math.ceil(limit / workers)) }],
    // Constant cost per request however busy a client is; see the class.
    storage: new BucketedThrottlerStorage(),
  };
}
