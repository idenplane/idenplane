import { Injectable } from '@nestjs/common';
import {
  HealthIndicatorResult,
  HealthIndicatorService,
} from '@nestjs/terminus';
import { RedisService } from './redis.service.js';

@Injectable()
export class RedisHealthIndicator {
  constructor(
    private readonly redis: RedisService,
    private readonly healthIndicatorService: HealthIndicatorService,
  ) {}

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicatorService.check(key);

    if (!this.redis.isConfigured()) {
      return indicator.up({ enabled: false });
    }

    if (await this.redis.ping()) {
      return indicator.up({ enabled: true });
    }

    // The server continues to serve using its PostgreSQL and local fallbacks.
    return indicator.up({
      enabled: true,
      degraded: true,
      message: 'Redis unavailable',
    });
  }
}
