import { HealthIndicatorService } from '@nestjs/terminus';
import { RedisHealthIndicator } from './redis.health.js';
import { RedisService } from './redis.service.js';

describe('RedisHealthIndicator', () => {
  function build(redis: Partial<RedisService>) {
    return new RedisHealthIndicator(
      redis as RedisService,
      new HealthIndicatorService(),
    );
  }

  it('reports up (and disabled) when Redis is not configured, so readiness still passes', async () => {
    const indicator = build({ isConfigured: () => false });

    await expect(indicator.isHealthy('redis')).resolves.toEqual({
      redis: { status: 'up', enabled: false },
    });
  });

  it('reports up when Redis answers the ping', async () => {
    const indicator = build({
      isConfigured: () => true,
      ping: jest.fn().mockResolvedValue(true),
    });

    await expect(indicator.isHealthy('redis')).resolves.toEqual({
      redis: { status: 'up', enabled: true },
    });
  });

  it('reports degraded without failing readiness when configured Redis is unavailable', async () => {
    const indicator = build({
      isConfigured: () => true,
      ping: jest.fn().mockResolvedValue(false),
    });

    await expect(indicator.isHealthy('redis')).resolves.toEqual({
      redis: {
        status: 'up',
        enabled: true,
        degraded: true,
        message: 'Redis unavailable',
      },
    });
  });
});
