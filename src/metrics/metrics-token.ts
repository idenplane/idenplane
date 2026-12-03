/**
 * METRICS_TOKEN: a bearer token that can read the Prometheus metrics at
 * `GET /metrics` and nothing else, so a scraper does not need the admin API
 * key. Unset: `/metrics` answers 404 and the metrics stay available only at
 * `GET /admin/metrics` with admin credentials.
 */

export const MIN_METRICS_TOKEN_LENGTH = 32;

export class MetricsTokenConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MetricsTokenConfigError';
  }
}

/** The token, or null when the scrape endpoint is off. */
export function loadMetricsToken(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const token = (env['METRICS_TOKEN'] ?? '').trim();
  if (token === '') return null;
  if (token.length < MIN_METRICS_TOKEN_LENGTH) {
    throw new MetricsTokenConfigError(
      `METRICS_TOKEN must be at least ${MIN_METRICS_TOKEN_LENGTH} characters long. Generate one with: openssl rand -hex 32`,
    );
  }
  return token;
}
