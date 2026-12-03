---
id: observability
title: Observability
sidebar_position: 6
description: Prometheus metrics with a scrape-only token and a Helm ServiceMonitor, OpenTelemetry tracing over OTLP with W3C trace context, and trace ids in the logs.
---

# Observability

Idenplane gives you three signals:

- **Metrics** in the Prometheus format, at `/metrics` with a token that reads metrics only, or at `/admin/metrics` with admin credentials.
- **Traces** with OpenTelemetry, sent over OTLP/HTTP to a collector (off unless configured).
- **Logs** as JSON lines on stdout, with the trace and span id on each line written while a traced request runs.

## Metrics

### What is measured

| Metric | Type | What it counts |
|---|---|---|
| `http_requests_total` | counter | HTTP requests, by method, path and status |
| `http_request_duration_seconds` | histogram | Request duration, by method and path |
| `auth_login_total` | counter | Sign-in attempts, by realm and status |
| `auth_token_issued_total` | counter | Tokens issued, by realm and grant type |
| `active_sessions_total` | gauge | Active sessions, by realm |
| `rate_limit_checks_total`, `rate_limit_hits_total` | counter | Rate-limit checks and rejections (429), by type and realm |
| `cache_operations_total` | counter | Cache hits and misses, by operation and cache |
| `process_*`, `nodejs_*` | | The Node.js process: CPU, memory, event loop lag, garbage collection |

With several worker processes (`WEB_CONCURRENCY`), every scrape returns the sum over all of a pod's workers, so one target per pod is enough.

### Scraping with the metrics token

A scraper should not hold the admin API key, which can change every realm. Set `METRICS_TOKEN` to a random value of at least 32 characters:

```bash
METRICS_TOKEN=$(openssl rand -hex 32)
```

Then `GET /metrics` with `Authorization: Bearer <METRICS_TOKEN>` returns the metrics, and nothing else accepts that token. Without `METRICS_TOKEN`, `/metrics` answers `404`; a token shorter than 32 characters stops the server at start. A wrong or missing token gets `401`.

```yaml
# prometheus.yml
scrape_configs:
  - job_name: idenplane
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/idenplane-metrics-token
    static_configs:
      - targets: ['idenplane:3000']
```

`authorization` works in Prometheus 2 and 3. Metrics scrapes are left out of the access log and of traces.

:::note Why a token and not a separate port
A second port would need its own Service port, NetworkPolicy rule and listener in every worker process, and anyone who can reach it reads the metrics. The token goes through the Service, ingress and NetworkPolicy you already have, can be rotated on its own, and grants nothing but the metrics. If the metrics should not be reachable from outside the cluster at all, keep `/metrics` off your ingress (it is the only path the token opens).
:::

`GET /admin/metrics` still serves the same metrics with admin credentials (the `x-admin-api-key` header or an admin bearer token).

### Kubernetes: ServiceMonitor

With the [Prometheus Operator](https://prometheus-operator.dev/) (for example kube-prometheus-stack), the chart renders a `ServiceMonitor`:

```yaml
serviceMonitor:
  enabled: true
  # The label your Prometheus selects ServiceMonitors by.
  labels:
    release: kube-prometheus-stack
  interval: 30s
  scrapeTimeout: 10s
```

The chart generates `METRICS_TOKEN` (64 characters) on first install, keeps it on upgrades, and points the ServiceMonitor at it, so there is nothing else to set. To choose the token, set `secrets.METRICS_TOKEN`; with `secrets.existingSecret`, add a `METRICS_TOKEN` key to that Secret. With `networkPolicy.enabled` and `networkPolicy.ingress.from` set, allow Prometheus in `networkPolicy.ingress.extraRules`.

## Tracing

Idenplane traces with [OpenTelemetry](https://opentelemetry.io/). Tracing is off unless you turn it on, and costs nothing while off.

### What is traced

- **Incoming HTTP requests**: one server span per request, named by method and route (`GET /admin/realms/:realmName`), with status code. Health checks and metrics scrapes are not traced.
- **Database**: a span per Prisma operation (`User.findUnique`) and per SQL statement it runs (`pg.query:SELECT`), with the statement and its `$1` placeholders, never the values.
- **Outgoing HTTP**: calls through `http`/`https` and `fetch` (webhooks, identity providers, JWKS, SMS and CAPTCHA providers, breached-password checks).
- **Redis** commands, by command name only.

**W3C Trace Context.** A request that arrives with a `traceparent` header continues that trace, and every outgoing call carries `traceparent` (and `baggage`), so a trace runs through your gateway, Idenplane and the services it calls.

**No secrets in spans.** Query parameters that carry secrets (`code`, `token`, `client_secret`, `state`, `SAMLResponse`, ...) and the invitation token in a URL path are replaced with `[REDACTED]`, as in the access log. Request and response bodies and headers are not recorded.

### Turning it on

Tracing starts when an OTLP endpoint is set:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
```

| Variable | Default | Description |
|---|---|---|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | — | The collector's OTLP/HTTP base URL; spans go to `<endpoint>/v1/traces`. Setting it turns tracing on |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | — | The full traces URL, instead of the base URL. Also turns tracing on |
| `TRACING_ENABLED` | — | `true` turns tracing on without an endpoint (spans go to `http://localhost:4318/v1/traces`, a collector sidecar); `false` keeps it off whatever else is set |
| `OTEL_EXPORTER_OTLP_HEADERS` | — | Headers for the collector, e.g. `authorization=Bearer <token>` |
| `OTEL_SERVICE_NAME` | `idenplane` | `service.name` of the spans |
| `OTEL_RESOURCE_ATTRIBUTES` | — | More resource attributes, e.g. `deployment.environment=production,k8s.pod.name=$(POD_NAME)` |
| `OTEL_TRACES_SAMPLER` | `parentbased_always_on` | `always_on`, `always_off`, `traceidratio`, `parentbased_always_on`, `parentbased_always_off` or `parentbased_traceidratio` |
| `OTEL_TRACES_SAMPLER_ARG` | `1` | For the ratio samplers, the share of traces kept, from 0 to 1 |
| `OTEL_TRACES_EXPORTER` | `otlp` | `otlp`, `console` (spans written to stdout, for debugging) or `none` (off) |
| `OTEL_SDK_DISABLED` | — | `true` keeps tracing off |

`OTEL_EXPORTER_OTLP_TIMEOUT` and `OTEL_EXPORTER_OTLP_COMPRESSION` (and their `_TRACES_` forms) are read as the OpenTelemetry specification describes. Spans are sent as OTLP over HTTP (port 4318); gRPC (`OTEL_EXPORTER_OTLP_PROTOCOL=grpc`) is not supported and stops the server at start, as does any other value it cannot use, so a typo does not leave you without traces. The start log says where spans go:

```
OpenTelemetry tracing on: service "idenplane", spans to http://otel-collector:4318/v1/traces, sampler parentbased_always_on
```

The default sampler keeps every trace that starts at Idenplane and follows the caller's decision for one that arrives with `traceparent`. On a busy server, keep a share instead: `OTEL_TRACES_SAMPLER=parentbased_traceidratio` with `OTEL_TRACES_SAMPLER_ARG=0.1`.

Spans are sent in batches every few seconds; on shutdown the last batch is sent before the process exits.

### Kubernetes

```yaml
tracing:
  enabled: true
  endpoint: http://otel-collector.observability:4318
  sampler: parentbased_traceidratio
  samplerArg: '0.1'
  resourceAttributes: deployment.environment=production
secrets:
  # Only if the collector needs credentials.
  OTEL_EXPORTER_OTLP_HEADERS: 'authorization=Bearer <token>'
```

With `networkPolicy.enabled`, allow egress to the collector in `networkPolicy.egress.extraRules`.

### Installs from source

The OpenTelemetry packages are optional dependencies: the Docker image includes them, and `npm ci` installs them unless you pass `--omit=optional`. If tracing is configured and they are missing, the server starts without tracing and logs a warning naming the package.

## Logs

Logs are JSON lines on stdout (see `LOG_LEVEL` and `LOG_ACCESS` in [Environment Variables](../configuration/environment-variables.md#server)). With tracing on, each line written while a traced request runs carries the ids of its trace and span, so a log line leads to its trace and back:

```json
{"level":30,"req":{"id":"8b94…","method":"GET","url":"/realms/master/.well-known/openid-configuration"},"trace_id":"4bf92f3577b34da6a3ce929d0e0e4736","span_id":"138d62b1ff0c71d3","trace_flags":"01","res":{"statusCode":200},"msg":"request completed"}
```

The `x-request-id` header, when a proxy sends one, is the log's `req.id`.
