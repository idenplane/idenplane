import { loadTracingConfig, TracingConfigError } from './tracing-config.js';

describe('loadTracingConfig', () => {
  const ENDPOINT = { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318' };

  it('is off by default', () => {
    expect(loadTracingConfig({})).toBeNull();
  });

  it('turns on with an OTLP endpoint, with the defaults', () => {
    expect(loadTracingConfig(ENDPOINT)).toEqual({
      serviceName: 'idenplane',
      exporter: 'otlp',
      sampler: 'parentbased_always_on',
      ratio: 1,
      endpoint: 'http://collector:4318/v1/traces',
    });
  });

  it('uses the traces endpoint as given', () => {
    expect(
      loadTracingConfig({
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://otel.example.com/traces',
      })?.endpoint,
    ).toBe('https://otel.example.com/traces');
  });

  it('drops a trailing slash of the base endpoint', () => {
    expect(
      loadTracingConfig({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318/',
      })?.endpoint,
    ).toBe('http://collector:4318/v1/traces');
  });

  it('turns on with TRACING_ENABLED=true and the default endpoint', () => {
    expect(loadTracingConfig({ TRACING_ENABLED: 'true' })?.endpoint).toBe(
      'http://localhost:4318/v1/traces',
    );
  });

  it.each([
    { TRACING_ENABLED: 'false' },
    { OTEL_SDK_DISABLED: 'true' },
    { OTEL_TRACES_EXPORTER: 'none' },
  ])('stays off with %o, whatever the endpoint', (off) => {
    expect(loadTracingConfig({ ...ENDPOINT, ...off })).toBeNull();
  });

  it('writes spans to stdout with OTEL_TRACES_EXPORTER=console', () => {
    expect(
      loadTracingConfig({ OTEL_TRACES_EXPORTER: 'console' }),
    ).toMatchObject({ exporter: 'console', endpoint: 'stdout' });
  });

  it('reads the service name, sampler and ratio', () => {
    expect(
      loadTracingConfig({
        ...ENDPOINT,
        OTEL_SERVICE_NAME: 'idp-eu',
        OTEL_TRACES_SAMPLER: 'ParentBased_TraceIdRatio',
        OTEL_TRACES_SAMPLER_ARG: '0.25',
      }),
    ).toMatchObject({
      serviceName: 'idp-eu',
      sampler: 'parentbased_traceidratio',
      ratio: 0.25,
    });
  });

  it('ignores the sampler argument of a sampler without a ratio', () => {
    expect(
      loadTracingConfig({
        ...ENDPOINT,
        OTEL_TRACES_SAMPLER: 'always_on',
        OTEL_TRACES_SAMPLER_ARG: 'whatever',
      })?.ratio,
    ).toBe(1);
  });

  it('accepts both OTLP/HTTP protocols', () => {
    for (const protocol of ['http/json', 'http/protobuf']) {
      expect(
        loadTracingConfig({
          ...ENDPOINT,
          OTEL_EXPORTER_OTLP_PROTOCOL: protocol,
        }),
      ).not.toBeNull();
    }
  });

  it.each([
    [{ TRACING_ENABLED: 'yes' }, 'TRACING_ENABLED'],
    [{ ...ENDPOINT, OTEL_SDK_DISABLED: '1' }, 'OTEL_SDK_DISABLED'],
    [{ ...ENDPOINT, OTEL_TRACES_EXPORTER: 'jaeger' }, 'OTEL_TRACES_EXPORTER'],
    [{ ...ENDPOINT, OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' }, 'gRPC'],
    [
      { ...ENDPOINT, OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: 'grpc' },
      'OTEL_EXPORTER_OTLP_TRACES_PROTOCOL',
    ],
    [{ ...ENDPOINT, OTEL_TRACES_SAMPLER: 'sometimes' }, 'OTEL_TRACES_SAMPLER'],
    [
      {
        ...ENDPOINT,
        OTEL_TRACES_SAMPLER: 'traceidratio',
        OTEL_TRACES_SAMPLER_ARG: '1.5',
      },
      'OTEL_TRACES_SAMPLER_ARG',
    ],
    [
      {
        ...ENDPOINT,
        OTEL_TRACES_SAMPLER: 'traceidratio',
        OTEL_TRACES_SAMPLER_ARG: 'half',
      },
      'OTEL_TRACES_SAMPLER_ARG',
    ],
  ])('refuses %o', (env, named) => {
    expect(() => loadTracingConfig(env)).toThrow(TracingConfigError);
    expect(() => loadTracingConfig(env)).toThrow(named);
  });
});
