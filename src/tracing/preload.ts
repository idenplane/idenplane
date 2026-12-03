/**
 * Starts OpenTelemetry tracing, when configured, before any instrumented
 * module (http, express, pg, pino, ...) is loaded: main.ts imports this
 * first. See tracing.ts; the outcome is logged by bootstrap.
 */
import { initTracing } from './tracing-startup.js';

initTracing();
