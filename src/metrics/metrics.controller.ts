import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
} from '@nestjs/swagger';
import { MetricsService } from './metrics.service.js';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import { AdminScope } from '../common/decorators/admin-access.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { MetricsTokenGuard } from './metrics-token.guard.js';

const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

@ApiTags('Metrics')
@Controller('admin/metrics')
@AdminScope('global')
@UseGuards(AdminApiKeyGuard)
@ApiSecurity('admin-api-key')
export class MetricsController {
  constructor(private readonly metricsService: MetricsService) {}

  @Get()
  @ApiOperation({ summary: 'Prometheus metrics endpoint' })
  @ApiResponse({
    status: 200,
    description: 'Prometheus metrics in text format',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — admin credentials required',
  })
  @Header('Content-Type', PROMETHEUS_CONTENT_TYPE)
  async getMetrics(): Promise<string> {
    return this.metricsService.metricsText();
  }
}

/**
 * The same metrics for a scraper, with a token that reads metrics only
 * (METRICS_TOKEN) instead of admin credentials.
 */
@ApiTags('Metrics')
@Controller('metrics')
@Public()
@UseGuards(MetricsTokenGuard)
@ApiBearerAuth()
export class MetricsScrapeController {
  constructor(private readonly metricsService: MetricsService) {}

  @Get()
  @ApiOperation({
    summary: 'Prometheus metrics, with the metrics token (METRICS_TOKEN)',
    description:
      'The same metrics as GET /admin/metrics, for a Prometheus scraper: `Authorization: Bearer <METRICS_TOKEN>`. Answers 404 when METRICS_TOKEN is not set.',
  })
  @ApiResponse({
    status: 200,
    description: 'Prometheus metrics in text format',
  })
  @ApiResponse({ status: 401, description: 'Missing or wrong metrics token' })
  @ApiResponse({ status: 404, description: 'METRICS_TOKEN is not set' })
  @Header('Content-Type', PROMETHEUS_CONTENT_TYPE)
  async getMetrics(): Promise<string> {
    return this.metricsService.metricsText();
  }
}
