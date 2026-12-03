import { loadTracingConfig, type TracingConfig } from './tracing-config.js';
import {
  startTracing,
  TracingUnavailableError,
  type TracingHandle,
} from './tracing.js';

/**
 * Starting tracing happens before the application, and its logger, exist
 * (src/tracing/preload.ts). So the outcome is kept here and reported by
 * bootstrap once it can log: a setting that cannot be used stops the server
 * like every other configuration error; missing packages are a warning, as
 * tracing is never a reason for an identity server not to serve.
 */
export type TracingStartup =
  | { state: 'off' }
  | { state: 'on'; config: TracingConfig; handle: TracingHandle }
  | { state: 'unavailable'; error: TracingUnavailableError }
  | { state: 'failed'; error: unknown };

let startup: TracingStartup = { state: 'off' };

/** Reads the configuration and starts tracing if it is on. Never throws. */
export function initTracing(
  env: Readonly<Record<string, string | undefined>> = process.env,
  start: (config: TracingConfig) => TracingHandle = startTracing,
): TracingStartup {
  try {
    const config = loadTracingConfig(env);
    startup = config
      ? { state: 'on', config, handle: start(config) }
      : { state: 'off' };
  } catch (error) {
    startup =
      error instanceof TracingUnavailableError
        ? { state: 'unavailable', error }
        : { state: 'failed', error };
  }
  return startup;
}

/** How tracing started in this process. */
export function tracingStartup(): TracingStartup {
  return startup;
}

/**
 * Logs how tracing started; throws (stopping the server) on a setting that
 * could not be used.
 */
export function reportTracingStartup(log: {
  log(message: string, context: string): unknown;
  warn(message: string, context: string): unknown;
}): void {
  const s = startup;
  if (s.state === 'failed') {
    const message =
      s.error instanceof Error ? s.error.message : String(s.error);
    throw new Error(`FATAL: ${message}`, { cause: s.error });
  }
  if (s.state === 'unavailable') log.warn(s.error.message, 'Tracing');
  if (s.state === 'on') {
    const ratio = s.config.sampler.endsWith('traceidratio')
      ? ` ${s.config.ratio}`
      : '';
    log.log(
      `OpenTelemetry tracing on: service "${s.config.serviceName}", spans to ${s.config.endpoint}, sampler ${s.config.sampler}${ratio}`,
      'Tracing',
    );
  }
}

/** Sends the spans still buffered and stops the tracer provider. */
export async function shutdownTracing(): Promise<void> {
  const s = startup;
  if (s.state !== 'on') return;
  startup = { state: 'off' };
  await s.handle.shutdown().catch(() => {
    // The collector is gone; nothing to do while stopping.
  });
}
