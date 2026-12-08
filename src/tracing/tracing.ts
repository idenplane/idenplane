import { createRequire } from 'node:module';
import type { IncomingMessage } from 'node:http';
import { APP_VERSION } from '../versioning/app-version.js';
import { unversionedAdminUrl } from '../common/http/admin-api-v1.js';
import {
  redactUrl,
  SECRET_QUERY_PARAM_NAMES,
} from '../common/logging/redact-url.js';
import type { TracingConfig } from './tracing-config.js';

/**
 * OpenTelemetry tracing: server spans for incoming HTTP requests (named by
 * route), client spans for outgoing HTTP (http/https and fetch), database
 * spans (Prisma operations and the SQL they run through pg), Redis commands,
 * W3C Trace Context (and Baggage) read from incoming and added to outgoing
 * requests, and the trace and span ids on every log line written inside a
 * span. Spans go to an OTLP/HTTP collector in batches.
 *
 * The OpenTelemetry packages are optional dependencies, loaded only here and
 * only when tracing is on: an install without them runs as before. They
 * patch modules as those are loaded, so this runs before anything else
 * (src/tracing/preload.ts is main.ts's first import).
 *
 * Nothing secret goes into a span: query parameters that carry secrets and
 * the invitation token in a path are redacted as in the access log, SQL is
 * recorded without its values, and Redis spans name only the command.
 */

/** The packages tracing needs; all are optionalDependencies. */
export const TRACING_PACKAGES = {
  api: '@opentelemetry/api',
  core: '@opentelemetry/core',
  context: '@opentelemetry/context-async-hooks',
  resources: '@opentelemetry/resources',
  sdk: '@opentelemetry/sdk-trace',
  otlp: '@opentelemetry/exporter-trace-otlp-http',
  instrumentation: '@opentelemetry/instrumentation',
  http: '@opentelemetry/instrumentation-http',
  express: '@opentelemetry/instrumentation-express',
  undici: '@opentelemetry/instrumentation-undici',
  pg: '@opentelemetry/instrumentation-pg',
  ioredis: '@opentelemetry/instrumentation-ioredis',
  pino: '@opentelemetry/instrumentation-pino',
  prisma: '@prisma/instrumentation',
} as const;

/**
 * Query parameters whose values the instrumentation replaces with REDACTED
 * (it compares names exactly, so SAML's mixed-case names are listed too).
 */
const REDACTED_QUERY_PARAMS = [
  ...SECRET_QUERY_PARAM_NAMES,
  'SAMLRequest',
  'SAMLResponse',
];

/** Incoming requests that get no span: probes and metrics scrapes. */
const UNTRACED_PATHS = ['/health', '/metrics', '/admin/metrics'];

/**
 * Whether an incoming request is a probe or a scrape, not worth a trace
 * (`/api/v1/admin/metrics` too: the admin API's versioned path).
 */
export function isUntracedRequest(url: string | undefined): boolean {
  const path = unversionedAdminUrl((url ?? '').split('?', 1)[0].toLowerCase());
  return UNTRACED_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

/**
 * Overwrites the URL attributes of a server span with the redacted URL, the
 * one the access log shows (the instrumentation's own redaction knows only
 * cloud-storage signatures).
 */
export function redactSpanUrl(
  span: { setAttribute(key: string, value: string): unknown },
  url: string | undefined,
): void {
  const safe = redactUrl(url);
  if (safe === undefined) return;
  const q = safe.indexOf('?');
  span.setAttribute('url.path', q < 0 ? safe : safe.slice(0, q));
  if (q >= 0) span.setAttribute('url.query', safe.slice(q + 1));
}

export class TracingUnavailableError extends Error {
  constructor(readonly packageName: string) {
    super(
      `OpenTelemetry tracing is configured but the ${packageName} package is not installed, so no traces are sent. The official image includes it; for an install from source, run "npm install --include=optional" (the OpenTelemetry packages are optional dependencies).`,
    );
    this.name = 'TracingUnavailableError';
  }
}

export type ModuleLoader = (name: string) => unknown;

/** A running tracer provider, flushed and stopped on shutdown. */
export interface TracingHandle {
  shutdown(): Promise<void>;
}

type Ctor = new (...args: unknown[]) => unknown;
type Exports = Record<string, unknown>;

const nodeRequire: ModuleLoader = createRequire(__filename);

function loadAll(
  load: ModuleLoader,
): Record<keyof typeof TRACING_PACKAGES, Exports> {
  const out = {} as Record<keyof typeof TRACING_PACKAGES, Exports>;
  for (const [key, name] of Object.entries(TRACING_PACKAGES)) {
    try {
      out[key as keyof typeof TRACING_PACKAGES] = load(name) as Exports;
    } catch (err) {
      if ((err as { code?: string } | null)?.code === 'MODULE_NOT_FOUND') {
        throw new TracingUnavailableError(name);
      }
      throw err;
    }
  }
  return out;
}

function make(mod: Exports, name: string, ...args: unknown[]): unknown {
  return new (mod[name] as Ctor)(...args);
}

function sampler(sdk: Exports, config: TracingConfig): unknown {
  const ratio = () => make(sdk, 'TraceIdRatioBasedSampler', config.ratio);
  switch (config.sampler) {
    case 'always_on':
      return make(sdk, 'AlwaysOnSampler');
    case 'always_off':
      return make(sdk, 'AlwaysOffSampler');
    case 'traceidratio':
      return ratio();
    case 'parentbased_always_off':
      return make(sdk, 'ParentBasedSampler', {
        root: make(sdk, 'AlwaysOffSampler'),
      });
    case 'parentbased_traceidratio':
      return make(sdk, 'ParentBasedSampler', { root: ratio() });
    default:
      return make(sdk, 'ParentBasedSampler', {
        root: make(sdk, 'AlwaysOnSampler'),
      });
  }
}

/**
 * Starts tracing with `config`. Throws TracingUnavailableError when a
 * package is missing; then nothing has been registered.
 */
export function startTracing(
  config: TracingConfig,
  load: ModuleLoader = nodeRequire,
): TracingHandle {
  const m = loadAll(load);
  const api = m.api as {
    context: { setGlobalContextManager(cm: unknown): unknown };
    propagation: { setGlobalPropagator(p: unknown): unknown };
    trace: { setGlobalTracerProvider(p: unknown): unknown };
  };

  const contextManager = make(m.context, 'AsyncLocalStorageContextManager') as {
    enable(): unknown;
  };
  contextManager.enable();
  api.context.setGlobalContextManager(contextManager);
  api.propagation.setGlobalPropagator(
    make(m.core, 'CompositePropagator', {
      propagators: [
        make(m.core, 'W3CTraceContextPropagator'),
        make(m.core, 'W3CBaggagePropagator'),
      ],
    }),
  );

  const resources = m.resources as {
    resourceFromAttributes(a: Record<string, string>): {
      merge(r: unknown): unknown;
    };
    detectResources(c: { detectors: unknown[] }): unknown;
    envDetector: unknown;
  };
  // OTEL_RESOURCE_ATTRIBUTES (deployment.environment, k8s.pod.name, ...)
  // is added to, and may override, the service's own attributes.
  const resource = resources
    .resourceFromAttributes({
      'service.name': config.serviceName,
      'service.version': APP_VERSION,
    })
    .merge(resources.detectResources({ detectors: [resources.envDetector] }));

  // The exporter reads OTEL_EXPORTER_OTLP_(TRACES_)ENDPOINT, _HEADERS,
  // _TIMEOUT and _COMPRESSION itself.
  const exporter =
    config.exporter === 'console'
      ? make(m.sdk, 'ConsoleSpanExporter')
      : make(m.otlp, 'OTLPTraceExporter');
  const provider = make(m.sdk, 'TracerProvider', {
    resource,
    sampler: sampler(m.sdk, config),
    spanProcessors: [make(m.sdk, 'BatchSpanProcessor', { exporter })],
  }) as TracingHandle;
  api.trace.setGlobalTracerProvider(provider);

  const expressLayers = (m.express['ExpressLayerType'] ?? {}) as Record<
    string,
    string
  >;
  const instrumentations = [
    make(m.http, 'HttpInstrumentation', {
      ignoreIncomingRequestHook: (req: IncomingMessage) =>
        isUntracedRequest(req.url),
      requestHook: (
        span: { setAttribute(k: string, v: string): unknown },
        req: { url?: string; headers?: unknown },
      ) => {
        // Incoming requests only: an outgoing ClientRequest has no `headers`.
        if (req.headers !== undefined) redactSpanUrl(span, req.url);
      },
      redactedQueryParamsServer: REDACTED_QUERY_PARAMS,
      redactedQueryParams: REDACTED_QUERY_PARAMS,
    }),
    // Spans for route handlers, not for each of the many middleware layers.
    make(m.express, 'ExpressInstrumentation', {
      ignoreLayersType: [expressLayers['MIDDLEWARE'] ?? 'middleware'],
    }),
    make(m.undici, 'UndiciInstrumentation'),
    // Statements with their $1 placeholders, never the values bound to them.
    make(m.pg, 'PgInstrumentation', { enhancedDatabaseReporting: false }),
    make(m.ioredis, 'IORedisInstrumentation', {
      dbStatementSerializer: (command: string) => command,
    }),
    // trace_id, span_id and trace_flags on each log line; logs are not sent.
    make(m.pino, 'PinoInstrumentation', { disableLogSending: true }),
    make(m.prisma, 'PrismaInstrumentation'),
  ];
  (
    m.instrumentation['registerInstrumentations'] as (o: {
      tracerProvider: unknown;
      instrumentations: unknown[];
    }) => unknown
  )({ tracerProvider: provider, instrumentations });

  return {
    shutdown: async () => {
      await provider.shutdown();
    },
  };
}
