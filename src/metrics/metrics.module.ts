import { Global, Module } from '@nestjs/common';
import { MetricsService } from './metrics.service.js';
import {
  MetricsController,
  MetricsScrapeController,
} from './metrics.controller.js';
import { MetricsInterceptor } from './metrics.interceptor.js';
import { MetricsTokenGuard } from './metrics-token.guard.js';

@Global()
@Module({
  controllers: [MetricsController, MetricsScrapeController],
  providers: [MetricsService, MetricsInterceptor, MetricsTokenGuard],
  exports: [MetricsService],
})
export class MetricsModule {}
