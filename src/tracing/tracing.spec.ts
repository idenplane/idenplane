import {
  isUntracedRequest,
  redactSpanUrl,
  startTracing,
  TRACING_PACKAGES,
  TracingUnavailableError,
} from './tracing.js';
import type { TracingConfig } from './tracing-config.js';

/** Fake OpenTelemetry packages: every class records what it was built with. */
function fakePackages() {
  const built: Array<{ name: string; args: unknown[] }> = [];
  const cls = (name: string) =>
    class {
      readonly kind = name;
      readonly args: unknown[];
      constructor(...args: unknown[]) {
        this.args = args;
        built.push({ name, args });
      }
      enable() {
        return this;
      }
      shutdown = jest.fn().mockResolvedValue(undefined);
    };
  const globals: Record<string, unknown> = {};
  const registered: unknown[] = [];
  const merged: unknown[] = [];
  const modules: Record<string, unknown> = {
    [TRACING_PACKAGES.api]: {
      context: {
        setGlobalContextManager: (c: unknown) => (globals.context = c),
      },
      propagation: {
        setGlobalPropagator: (p: unknown) => (globals.propagator = p),
      },
      trace: {
        setGlobalTracerProvider: (p: unknown) => (globals.provider = p),
      },
    },
    [TRACING_PACKAGES.core]: {
      CompositePropagator: cls('CompositePropagator'),
      W3CTraceContextPropagator: cls('W3CTraceContextPropagator'),
      W3CBaggagePropagator: cls('W3CBaggagePropagator'),
    },
    [TRACING_PACKAGES.context]: {
      AsyncLocalStorageContextManager: cls('AsyncLocalStorageContextManager'),
    },
    [TRACING_PACKAGES.resources]: {
      resourceFromAttributes: (attributes: Record<string, string>) => ({
        merge: (other: unknown) => {
          merged.push(other);
          return { attributes, merged: other };
        },
      }),
      detectResources: (c: unknown) => ({ detected: c }),
      envDetector: 'envDetector',
    },
    [TRACING_PACKAGES.sdk]: {
      TracerProvider: cls('TracerProvider'),
      BatchSpanProcessor: cls('BatchSpanProcessor'),
      ConsoleSpanExporter: cls('ConsoleSpanExporter'),
      AlwaysOnSampler: cls('AlwaysOnSampler'),
      AlwaysOffSampler: cls('AlwaysOffSampler'),
      TraceIdRatioBasedSampler: cls('TraceIdRatioBasedSampler'),
      ParentBasedSampler: cls('ParentBasedSampler'),
    },
    [TRACING_PACKAGES.otlp]: { OTLPTraceExporter: cls('OTLPTraceExporter') },
    [TRACING_PACKAGES.instrumentation]: {
      registerInstrumentations: (o: unknown) => registered.push(o),
    },
    [TRACING_PACKAGES.http]: {
      HttpInstrumentation: cls('HttpInstrumentation'),
    },
    [TRACING_PACKAGES.express]: {
      ExpressInstrumentation: cls('ExpressInstrumentation'),
      ExpressLayerType: { MIDDLEWARE: 'middleware' },
    },
    [TRACING_PACKAGES.undici]: {
      UndiciInstrumentation: cls('UndiciInstrumentation'),
    },
    [TRACING_PACKAGES.pg]: { PgInstrumentation: cls('PgInstrumentation') },
    [TRACING_PACKAGES.ioredis]: {
      IORedisInstrumentation: cls('IORedisInstrumentation'),
    },
    [TRACING_PACKAGES.pino]: {
      PinoInstrumentation: cls('PinoInstrumentation'),
    },
    [TRACING_PACKAGES.prisma]: {
      PrismaInstrumentation: cls('PrismaInstrumentation'),
    },
  };
  const load = (name: string) => {
    if (!(name in modules)) {
      throw Object.assign(new Error(`Cannot find module '${name}'`), {
        code: 'MODULE_NOT_FOUND',
      });
    }
    return modules[name];
  };
  const args = (name: string) => built.find((b) => b.name === name)?.args;
  return { built, globals, registered, merged, modules, load, args };
}

const CONFIG: TracingConfig = {
  serviceName: 'idenplane',
  exporter: 'otlp',
  sampler: 'parentbased_always_on',
  ratio: 1,
  endpoint: 'http://collector:4318/v1/traces',
};

describe('startTracing', () => {
  it('registers the context manager, W3C propagation and the provider', () => {
    const f = fakePackages();
    startTracing(CONFIG, f.load);

    expect(f.globals.context).toMatchObject({
      kind: 'AsyncLocalStorageContextManager',
    });
    const propagator = f.globals.propagator as {
      args: Array<{ propagators: unknown[] }>;
    };
    expect(propagator.args[0].propagators).toEqual([
      expect.objectContaining({ kind: 'W3CTraceContextPropagator' }),
      expect.objectContaining({ kind: 'W3CBaggagePropagator' }),
    ]);
    const provider = f.globals.provider as {
      kind: string;
      args: Array<{
        resource: { attributes: Record<string, string> };
        spanProcessors: Array<{ args: unknown[] }>;
      }>;
    };
    expect(provider.kind).toBe('TracerProvider');
    expect(provider.args[0].resource.attributes).toEqual({
      'service.name': 'idenplane',
      'service.version': expect.any(String),
    });
    expect(f.merged).toEqual([{ detected: { detectors: ['envDetector'] } }]);
    expect(provider.args[0].spanProcessors[0].args[0]).toEqual({
      exporter: expect.objectContaining({ kind: 'OTLPTraceExporter' }),
    });
  });

  it('instruments HTTP, Express, fetch, pg, Redis, pino and Prisma', () => {
    const f = fakePackages();
    startTracing(CONFIG, f.load);
    const [{ instrumentations, tracerProvider }] = f.registered as Array<{
      instrumentations: Array<{ kind: string }>;
      tracerProvider: unknown;
    }>;
    expect(tracerProvider).toBe(f.globals.provider);
    expect(instrumentations.map((i) => i.kind)).toEqual([
      'HttpInstrumentation',
      'ExpressInstrumentation',
      'UndiciInstrumentation',
      'PgInstrumentation',
      'IORedisInstrumentation',
      'PinoInstrumentation',
      'PrismaInstrumentation',
    ]);
    expect(f.args('ExpressInstrumentation')?.[0]).toEqual({
      ignoreLayersType: ['middleware'],
    });
    expect(f.args('PgInstrumentation')?.[0]).toEqual({
      enhancedDatabaseReporting: false,
    });
    expect(f.args('PinoInstrumentation')?.[0]).toEqual({
      disableLogSending: true,
    });
    const redis = f.args('IORedisInstrumentation')?.[0] as {
      dbStatementSerializer: (cmd: string, args: unknown[]) => string;
    };
    expect(redis.dbStatementSerializer('get', ['revoked:jti-secret'])).toBe(
      'get',
    );
  });

  it('configures the HTTP spans: no probes, no secrets', () => {
    const f = fakePackages();
    startTracing(CONFIG, f.load);
    const http = f.args('HttpInstrumentation')?.[0] as {
      ignoreIncomingRequestHook: (req: { url?: string }) => boolean;
      requestHook: (span: { setAttribute: jest.Mock }, req: object) => void;
      redactedQueryParamsServer: string[];
      redactedQueryParams: string[];
    };
    expect(http.ignoreIncomingRequestHook({ url: '/health/ready' })).toBe(true);
    expect(http.ignoreIncomingRequestHook({ url: '/realms/x/account' })).toBe(
      false,
    );
    expect(http.redactedQueryParamsServer).toEqual(
      expect.arrayContaining(['code', 'client_secret', 'SAMLResponse']),
    );
    expect(http.redactedQueryParams).toEqual(http.redactedQueryParamsServer);

    const incoming = { setAttribute: jest.fn() };
    http.requestHook(incoming, { url: '/cb?code=abc', headers: {} });
    expect(incoming.setAttribute).toHaveBeenCalledWith(
      'url.query',
      'code=[REDACTED]',
    );
    const outgoing = { setAttribute: jest.fn() };
    http.requestHook(outgoing, { path: '/x' });
    expect(outgoing.setAttribute).not.toHaveBeenCalled();
  });

  it('writes to stdout with the console exporter', () => {
    const f = fakePackages();
    startTracing({ ...CONFIG, exporter: 'console' }, f.load);
    expect(f.built.map((b) => b.name)).toContain('ConsoleSpanExporter');
    expect(f.built.map((b) => b.name)).not.toContain('OTLPTraceExporter');
  });

  it.each([
    ['always_on', 'AlwaysOnSampler', undefined],
    ['always_off', 'AlwaysOffSampler', undefined],
    ['traceidratio', 'TraceIdRatioBasedSampler', 0.1],
    ['parentbased_always_on', 'ParentBasedSampler', 'AlwaysOnSampler'],
    ['parentbased_always_off', 'ParentBasedSampler', 'AlwaysOffSampler'],
    [
      'parentbased_traceidratio',
      'ParentBasedSampler',
      'TraceIdRatioBasedSampler',
    ],
  ] as const)('builds the %s sampler', (name, kind, detail) => {
    const f = fakePackages();
    startTracing({ ...CONFIG, sampler: name, ratio: 0.1 }, f.load);
    const provider = f.globals.provider as {
      args: Array<{ sampler: { kind: string; args: unknown[] } }>;
    };
    const sampler = provider.args[0].sampler;
    expect(sampler.kind).toBe(kind);
    if (kind === 'ParentBasedSampler') {
      expect((sampler.args[0] as { root: { kind: string } }).root.kind).toBe(
        detail,
      );
    } else if (detail !== undefined) {
      expect(sampler.args[0]).toBe(detail);
    }
  });

  it('shuts the provider down', async () => {
    const f = fakePackages();
    const handle = startTracing(CONFIG, f.load);
    await handle.shutdown();
    expect(
      (f.globals.provider as { shutdown: jest.Mock }).shutdown,
    ).toHaveBeenCalled();
  });

  it('reports a missing package, before registering anything', () => {
    const f = fakePackages();
    delete f.modules[TRACING_PACKAGES.pg];
    expect(() => startTracing(CONFIG, f.load)).toThrow(TracingUnavailableError);
    expect(() => startTracing(CONFIG, f.load)).toThrow(
      '@opentelemetry/instrumentation-pg',
    );
    expect(f.globals.provider).toBeUndefined();
  });

  it('rethrows any other loading error', () => {
    const boom = new Error('broken package');
    expect(() =>
      startTracing(CONFIG, () => {
        throw boom;
      }),
    ).toThrow(boom);
  });
});

describe('isUntracedRequest', () => {
  it.each([
    ['/health', true],
    ['/health/live', true],
    ['/metrics', true],
    ['/admin/metrics?x=1', true],
    ['/api/v1/admin/metrics', true],
    ['/api/v1/admin/realms', false],
    ['/api/v1/metrics', false],
    ['/METRICS', true],
    ['/healthcheck', false],
    ['/admin/realms', false],
    [undefined, false],
  ])('%s -> %s', (url, expected) => {
    expect(isUntracedRequest(url)).toBe(expected);
  });
});

describe('redactSpanUrl', () => {
  it('sets the redacted path and query', () => {
    const span = { setAttribute: jest.fn() };
    redactSpanUrl(
      span,
      '/organizations/acme/invitations/tok123/accept?state=s&ui_locales=de',
    );
    expect(span.setAttribute).toHaveBeenCalledWith(
      'url.path',
      '/organizations/acme/invitations/[REDACTED]/accept',
    );
    expect(span.setAttribute).toHaveBeenCalledWith(
      'url.query',
      'state=[REDACTED]&ui_locales=de',
    );
  });

  it('leaves the query alone when there is none', () => {
    const span = { setAttribute: jest.fn() };
    redactSpanUrl(span, '/realms/x');
    expect(span.setAttribute).toHaveBeenCalledTimes(1);
    redactSpanUrl(span, undefined);
    expect(span.setAttribute).toHaveBeenCalledTimes(1);
  });
});

describe('startTracing with the real OpenTelemetry packages', () => {
  // Catches a change in the SDK's API that the fakes above cannot see.
  it('exports a span with the service resource, and stops cleanly', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const api =
      require('@opentelemetry/api') as typeof import('@opentelemetry/api');
    const dir = jest.spyOn(console, 'dir').mockImplementation(() => {});
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const handle = startTracing({ ...CONFIG, exporter: 'console' });
      const span = api.trace.getTracer('test').startSpan('a span');
      const traceId = span.spanContext().traceId;
      span.end();
      await handle.shutdown();

      const exported = [...dir.mock.calls, ...log.mock.calls].map(
        (args) =>
          args[0] as {
            traceId?: string;
            name?: string;
            resource?: { attributes?: Record<string, unknown> };
          },
      );
      const ours = exported.find((s) => s?.traceId === traceId);
      expect(ours).toMatchObject({ name: 'a span' });
      expect(ours?.resource?.attributes).toMatchObject({
        'service.name': 'idenplane',
      });
    } finally {
      dir.mockRestore();
      log.mockRestore();
      api.trace.disable();
      api.context.disable();
      api.propagation.disable();
    }
  });
});
