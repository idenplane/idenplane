import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import {
  MetricsController,
  MetricsScrapeController,
} from './metrics.controller.js';
import { MetricsTokenGuard } from './metrics-token.guard.js';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator.js';

describe('MetricsController', () => {
  let controller: MetricsController;
  let metricsService: { metricsText: jest.Mock };

  beforeEach(() => {
    metricsService = {
      metricsText: jest
        .fn()
        .mockResolvedValue(
          '# HELP http_requests_total\nhttp_requests_total 42',
        ),
    };
    controller = new MetricsController(metricsService as any);
  });

  describe('getMetrics', () => {
    it('serves the metrics the service reports (cluster-wide in cluster mode)', async () => {
      const result = await controller.getMetrics();

      expect(result).toContain('http_requests_total');
      expect(metricsService.metricsText).toHaveBeenCalled();
    });
  });
});

describe('MetricsScrapeController', () => {
  it('serves the same metrics as the admin endpoint', async () => {
    const metricsService = {
      metricsText: jest.fn().mockResolvedValue('process_cpu_seconds_total 1'),
    };
    const controller = new MetricsScrapeController(metricsService as any);
    await expect(controller.getMetrics()).resolves.toBe(
      'process_cpu_seconds_total 1',
    );
  });

  it('is public to admin auth and guarded by the metrics token', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, MetricsScrapeController)).toBe(
      true,
    );
    expect(
      Reflect.getMetadata(GUARDS_METADATA, MetricsScrapeController),
    ).toEqual([MetricsTokenGuard]);
    expect(Reflect.getMetadata(PATH_METADATA, MetricsScrapeController)).toBe(
      'metrics',
    );
  });
});
