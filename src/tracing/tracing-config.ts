/**
 * OpenTelemetry tracing settings, from the standard OTEL_* environment
 * variables plus TRACING_ENABLED.
 *
 * Off unless asked for: tracing starts when an OTLP endpoint is set
 * (OTEL_EXPORTER_OTLP_ENDPOINT or OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) or
 * TRACING_ENABLED=true. TRACING_ENABLED=false, OTEL_SDK_DISABLED=true or
 * OTEL_TRACES_EXPORTER=none keep it off whatever else is set. A value that
 * cannot be used stops the server at start, as a TracingConfigError naming
 * the variable, rather than leaving it without the traces it was told to
 * send.
 */

type Env = Readonly<Record<string, string | undefined>>;

export const TRACING_SAMPLERS = [
  'always_on',
  'always_off',
  'traceidratio',
  'parentbased_always_on',
  'parentbased_always_off',
  'parentbased_traceidratio',
] as const;
export type TracingSamplerName = (typeof TRACING_SAMPLERS)[number];

/** Where finished spans go: an OTLP/HTTP collector, or stdout (debugging). */
export type TracingExporterName = 'otlp' | 'console';

export interface TracingConfig {
  /** service.name of every span (OTEL_SERVICE_NAME). */
  serviceName: string;
  exporter: TracingExporterName;
  sampler: TracingSamplerName;
  /** The share of traces kept by the ratio samplers, 0 to 1. */
  ratio: number;
  /** The traces endpoint, for the startup log line (the exporter reads it itself). */
  endpoint: string;
}

export class TracingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TracingConfigError';
  }
}

/** The OTLP/HTTP default when no endpoint is set. */
const DEFAULT_TRACES_ENDPOINT = 'http://localhost:4318/v1/traces';

function value(env: Env, name: string): string {
  return (env[name] ?? '').trim();
}

function flag(env: Env, name: string): boolean | undefined {
  const raw = value(env, name).toLowerCase();
  if (raw === '') return undefined;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new TracingConfigError(`${name} must be true or false, not "${raw}"`);
}

/** The traces endpoint the OTLP exporter will use, as it derives it. */
function tracesEndpoint(env: Env): string {
  const specific = value(env, 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT');
  if (specific) return specific;
  const base = value(env, 'OTEL_EXPORTER_OTLP_ENDPOINT');
  if (base) return `${base.replace(/\/+$/, '')}/v1/traces`;
  return DEFAULT_TRACES_ENDPOINT;
}

/** The tracing settings, or null when tracing is off. */
export function loadTracingConfig(
  env: Env = process.env,
): TracingConfig | null {
  if (flag(env, 'OTEL_SDK_DISABLED') === true) return null;
  const enabled = flag(env, 'TRACING_ENABLED');
  if (enabled === false) return null;

  const exporterRaw = value(env, 'OTEL_TRACES_EXPORTER').toLowerCase();
  if (exporterRaw === 'none') return null;
  if (
    exporterRaw !== '' &&
    exporterRaw !== 'otlp' &&
    exporterRaw !== 'console'
  ) {
    throw new TracingConfigError(
      `OTEL_TRACES_EXPORTER must be otlp, console or none, not "${exporterRaw}"`,
    );
  }
  const exporter: TracingExporterName =
    exporterRaw === 'console' ? 'console' : 'otlp';

  const endpointSet =
    value(env, 'OTEL_EXPORTER_OTLP_ENDPOINT') !== '' ||
    value(env, 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT') !== '';
  if (enabled !== true && !endpointSet && exporterRaw === '') return null;

  for (const name of [
    'OTEL_EXPORTER_OTLP_TRACES_PROTOCOL',
    'OTEL_EXPORTER_OTLP_PROTOCOL',
  ]) {
    const protocol = value(env, name).toLowerCase();
    if (
      protocol !== '' &&
      protocol !== 'http/json' &&
      protocol !== 'http/protobuf'
    ) {
      throw new TracingConfigError(
        `${name}="${protocol}" is not supported: Idenplane sends OTLP over HTTP (port 4318), not gRPC`,
      );
    }
  }

  const samplerRaw = value(env, 'OTEL_TRACES_SAMPLER').toLowerCase();
  const sampler = (samplerRaw || 'parentbased_always_on') as TracingSamplerName;
  if (!TRACING_SAMPLERS.includes(sampler)) {
    throw new TracingConfigError(
      `OTEL_TRACES_SAMPLER must be one of ${TRACING_SAMPLERS.join(', ')}, not "${samplerRaw}"`,
    );
  }

  let ratio = 1;
  const ratioRaw = value(env, 'OTEL_TRACES_SAMPLER_ARG');
  if (sampler.endsWith('traceidratio') && ratioRaw !== '') {
    ratio = Number(ratioRaw);
    if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
      throw new TracingConfigError(
        `OTEL_TRACES_SAMPLER_ARG must be a number from 0 to 1, not "${ratioRaw}"`,
      );
    }
  }

  return {
    serviceName: value(env, 'OTEL_SERVICE_NAME') || 'idenplane',
    exporter,
    sampler,
    ratio,
    endpoint: exporter === 'console' ? 'stdout' : tracesEndpoint(env),
  };
}
