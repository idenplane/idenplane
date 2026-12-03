# Idenplane Helm chart

Deploys the Idenplane IAM server on Kubernetes, with an optional bundled PostgreSQL and Redis. The full guide (installation, secrets, external database, upgrades, troubleshooting) is [Kubernetes Deployment](https://github.com/idenplane/idenplane/blob/dev/docs/docs/deployment/kubernetes.mdx). Every value is described in [`values.yaml`](values.yaml) and validated by [`values.schema.json`](values.schema.json).

```bash
helm upgrade --install idenplane ./helm/idenplane \
  --namespace idenplane --create-namespace \
  --values ./helm/idenplane/values.production.yaml \
  --set env.BASE_URL="https://auth.example.com"
```

## Unattended bootstrap

`bootstrap.enabled: true` sets up a fresh release from values alone: at the first start, the realms in `bootstrap.realms` (realm export documents, version 2) are created and the setup wizard is closed, in one transaction. Nothing is applied on later starts or upgrades. A bootstrap that fails stops the pod before it is ready and writes nothing.

| Value | Default | Meaning |
|-------|---------|---------|
| `bootstrap.enabled` | `false` | Mount the document and set `BOOTSTRAP_FILE`. |
| `bootstrap.realms` | `[]` | Realms to create; rendered into the Secret `<fullname>-bootstrap`. Strings may hold `${env:NAME}`, resolved from the pod's environment (for example a key of `secrets.existingSecret`). |
| `bootstrap.existingSecret` | `""` | Your own Secret holding the whole document (`{"version": 1, "realms": [...]}`); `realms` is then ignored. |
| `bootstrap.existingSecretKey` | `bootstrap.json` | The document's key in `existingSecret`. |
| `bootstrap.mountPath` | `/etc/idenplane/bootstrap` | Where it is mounted, read-only. |

`helm test` checks that the setup wizard reports completed. See [Unattended Bootstrap](https://github.com/idenplane/idenplane/blob/dev/docs/docs/deployment/unattended-bootstrap.md) for the document format.

## Network policy

`networkPolicy.enabled: true` renders a `NetworkPolicy` for the Idenplane pods (off by default). It needs a CNI plugin that enforces NetworkPolicy.

| Value | Default | Meaning |
|-------|---------|---------|
| `networkPolicy.enabled` | `false` | Render the policy. |
| `networkPolicy.ingress.from` | `[]` | NetworkPolicyPeer objects allowed to reach the application port (`http`, `env.PORT`). Empty: any source. Pods of this release are always allowed. |
| `networkPolicy.ingress.extraRules` | `[]` | Additional ingress rules. |
| `networkPolicy.egress.enabled` | `true` | Restrict egress. `false`: only ingress is restricted. |
| `networkPolicy.egress.dns.enabled` | `true` | Allow DNS (UDP and TCP 53). |
| `networkPolicy.egress.dns.to` | `kube-system` namespace | Where DNS runs. Empty: port 53 to any destination. |
| `networkPolicy.egress.postgresql.port` | `5432` | Port of an external database. |
| `networkPolicy.egress.postgresql.to` | `[]` | Peers of an external database. Empty: any destination on that port. The bundled database (`postgresql.enabled`) is always selected by its labels instead. |
| `networkPolicy.egress.extraRules` | `[]` | Additional egress rules: SMTP, external identity providers, webhook targets, CAPTCHA and SMS providers, an external Redis. |

The bundled Redis (`redis.enabled`) is allowed automatically. Everything not listed is denied, so add an egress rule for each external service the server calls. Example:

```yaml
networkPolicy:
  enabled: true
  ingress:
    from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: ingress-nginx
  egress:
    extraRules:
      - ports:
          - protocol: TCP
            port: 443
      - ports:
          - protocol: TCP
            port: 587
```

## Metrics and tracing

`serviceMonitor.enabled: true` renders a Prometheus Operator `ServiceMonitor` (needs its CRDs) that scrapes `/metrics` on the Service with a token that reads metrics only. `tracing.enabled: true` sends OpenTelemetry traces to a collector over OTLP/HTTP. Both are off by default.

| Value | Default | Meaning |
|-------|---------|---------|
| `serviceMonitor.enabled` | `false` | Render the ServiceMonitor, and generate `METRICS_TOKEN` in the keys Secret (kept on upgrades). |
| `serviceMonitor.labels` | `{}` | Labels your Prometheus selects ServiceMonitors by, e.g. `release: kube-prometheus-stack`. |
| `serviceMonitor.interval` / `scrapeTimeout` | `30s` / `10s` | Scrape timing. |
| `secrets.METRICS_TOKEN` | `""` | Your own token (at least 32 characters) instead of a generated one. With `secrets.existingSecret`, put `METRICS_TOKEN` in that Secret. |
| `tracing.enabled` | `false` | Turn tracing on (`TRACING_ENABLED`). |
| `tracing.endpoint` | `""` | The collector's OTLP/HTTP base URL, e.g. `http://otel-collector.observability:4318`. Empty: `http://localhost:4318`. |
| `tracing.sampler` / `samplerArg` | `parentbased_always_on` / `""` | `OTEL_TRACES_SAMPLER` and, for the ratio samplers, the share kept (`'0.1'`). |
| `tracing.serviceName`, `tracing.resourceAttributes` | `""` | `OTEL_SERVICE_NAME` (default `idenplane`) and `OTEL_RESOURCE_ATTRIBUTES`. |
| `secrets.OTEL_EXPORTER_OTLP_HEADERS` | `""` | Collector credentials, e.g. `authorization=Bearer <token>`. |

With `networkPolicy.enabled`, allow Prometheus in `networkPolicy.ingress.extraRules` and the collector in `networkPolicy.egress.extraRules`. See [Observability](https://github.com/idenplane/idenplane/blob/dev/docs/docs/deployment/observability.md).
