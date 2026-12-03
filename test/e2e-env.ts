/**
 * E2E environment bootstrap.
 *
 * Runs (via jest `setupFiles`) before any spec — and therefore before
 * `test/setup.ts` statically imports `AppModule` — so the values below are
 * already in `process.env` when `ThrottlerModule.forRoot([...])` reads them.
 *
 * The global @nestjs/throttler guard defaults to 100 requests / 60s per IP.
 * The E2E suite runs single-worker and issues thousands of requests from one
 * loopback IP, which would otherwise trip the limiter and return 429 for most
 * tests. Rate limiting itself is exercised by dedicated specs that configure
 * per-realm limits explicitly; the global guard must not throttle the harness.
 *
 * Production is unaffected — these only apply when the E2E config loads.
 */
process.env['THROTTLE_LIMIT'] = process.env['THROTTLE_LIMIT'] ?? '1000000';
process.env['THROTTLE_TTL'] = process.env['THROTTLE_TTL'] ?? '1000';
process.env['NODE_ENV'] = process.env['NODE_ENV'] ?? 'test';

// Explicit test credentials for the master admin AdminSeedService creates.
// There is no built-in default any more (an unset ADMIN_PASSWORD gets a
// random one), so the suite names its own, as CI does.
process.env['ADMIN_USER'] = process.env['ADMIN_USER'] ?? 'admin';
process.env['ADMIN_PASSWORD'] =
  process.env['ADMIN_PASSWORD'] ?? 'e2e-test-admin-password';

// A fresh database gets the 0.11.0 default: a second factor required for
// every admin. The suites that sign admins in with a password only would be
// confined to enrolment; fix it off for the run. admin-mfa.e2e-spec.ts
// clears this and drives the stored setting itself.
process.env['ADMIN_MFA_REQUIRED'] =
  process.env['ADMIN_MFA_REQUIRED'] ?? 'false';

// The admin guards enforce per-IP limits on the static admin API key
// (prod defaults 15/min, 100/hour). The single-IP E2E harness issues far
// more than that; raise them for the test run only. Prod is unaffected.
process.env['ADMIN_API_KEY_RL_PER_MINUTE'] =
  process.env['ADMIN_API_KEY_RL_PER_MINUTE'] ?? '1000000';
process.env['ADMIN_API_KEY_RL_PER_HOUR'] =
  process.env['ADMIN_API_KEY_RL_PER_HOUR'] ?? '1000000';
process.env['ADMIN_IP_RL_PER_MINUTE'] =
  process.env['ADMIN_IP_RL_PER_MINUTE'] ?? '1000000';
process.env['ADMIN_IP_RL_PER_HOUR'] =
  process.env['ADMIN_IP_RL_PER_HOUR'] ?? '1000000';

// Webhook deliveries are fire-and-forget with a [1s,10s,60s] retry tail in
// production. In tests the receiver is intentionally unreachable, so that
// tail would keep running long after the suite (and Jest env) tear down,
// causing "require after the Jest environment has been torn down". Disable
// retries for the test run so a failed delivery terminates immediately.
process.env['WEBHOOK_RETRY_DELAYS_MS'] =
  process.env['WEBHOOK_RETRY_DELAYS_MS'] ?? '[]';

// The webhook specs point at a loopback receiver (http://localhost:19999),
// which SSRF policy blocks by default. Opt this run into private targets, the
// same switch a self-hosted operator would use to deliver to an internal
// service. Both states of the switch are covered by unit tests; the E2E suite
// exercises the delivery pipeline, not the blocklist.
process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'] =
  process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'] ?? 'true';

// Dynamic client registration has its own per-IP limit (default 20 a
// minute). The registration specs register more clients than that from the
// one loopback address; raise it for the test run only.
process.env['CLIENT_REGISTRATION_RATE_LIMIT'] =
  process.env['CLIENT_REGISTRATION_RATE_LIMIT'] ?? '1000000';
