import {
  initTracing,
  reportTracingStartup,
  shutdownTracing,
  tracingStartup,
} from './tracing-startup.js';
import { TracingUnavailableError } from './tracing.js';
import { TracingShutdown } from './tracing.module.js';

describe('tracing startup', () => {
  const ON = { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318' };
  const logger = () => ({ log: jest.fn(), warn: jest.fn() });

  afterEach(async () => {
    await shutdownTracing();
    initTracing({});
  });

  it('stays off without configuration and logs nothing', () => {
    const start = jest.fn();
    expect(initTracing({}, start)).toEqual({ state: 'off' });
    expect(start).not.toHaveBeenCalled();
    const log = logger();
    reportTracingStartup(log);
    expect(log.log).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('starts tracing and logs where spans go', () => {
    const handle = { shutdown: jest.fn().mockResolvedValue(undefined) };
    const start = jest.fn().mockReturnValue(handle);
    expect(initTracing(ON, start).state).toBe('on');
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ serviceName: 'idenplane' }),
    );
    const log = logger();
    reportTracingStartup(log);
    expect(log.log).toHaveBeenCalledWith(
      'OpenTelemetry tracing on: service "idenplane", spans to http://collector:4318/v1/traces, sampler parentbased_always_on',
      'Tracing',
    );
  });

  it('logs the ratio of a ratio sampler', () => {
    initTracing(
      {
        ...ON,
        OTEL_TRACES_SAMPLER: 'traceidratio',
        OTEL_TRACES_SAMPLER_ARG: '0.5',
      },
      () => ({ shutdown: async () => {} }),
    );
    const log = logger();
    reportTracingStartup(log);
    expect(log.log.mock.calls[0][0]).toContain('sampler traceidratio 0.5');
  });

  it('flushes on shutdown, once', async () => {
    const handle = { shutdown: jest.fn().mockResolvedValue(undefined) };
    initTracing(ON, () => handle);
    await new TracingShutdown().onApplicationShutdown();
    await shutdownTracing();
    expect(handle.shutdown).toHaveBeenCalledTimes(1);
    expect(tracingStartup()).toEqual({ state: 'off' });
  });

  it('does not fail the shutdown when the collector is gone', async () => {
    initTracing(ON, () => ({
      shutdown: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    }));
    await expect(shutdownTracing()).resolves.toBeUndefined();
  });

  it('warns, and runs without tracing, when a package is missing', () => {
    initTracing(ON, () => {
      throw new TracingUnavailableError('@opentelemetry/sdk-trace');
    });
    expect(tracingStartup().state).toBe('unavailable');
    const log = logger();
    expect(() => reportTracingStartup(log)).not.toThrow();
    expect(log.warn.mock.calls[0][0]).toContain('@opentelemetry/sdk-trace');
  });

  it('stops the server on a setting it cannot use', () => {
    initTracing({ ...ON, OTEL_TRACES_SAMPLER: 'sometimes' });
    expect(tracingStartup().state).toBe('failed');
    expect(() => reportTracingStartup(logger())).toThrow(
      /^FATAL: OTEL_TRACES_SAMPLER must be one of/,
    );
  });

  it('stops the server when the SDK fails to start', () => {
    initTracing(ON, () => {
      throw 'not an Error';
    });
    expect(() => reportTracingStartup(logger())).toThrow('FATAL: not an Error');
  });
});
