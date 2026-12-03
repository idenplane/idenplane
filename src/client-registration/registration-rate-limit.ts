/** Requests per minute and IP to the registration endpoints, by default. */
export const DEFAULT_REGISTRATION_RATE_LIMIT = 20;

/**
 * Requests per minute one IP may make to each dynamic client registration
 * endpoint: CLIENT_REGISTRATION_RATE_LIMIT, or 20. Read per request, so a
 * test can raise it.
 */
export function registrationRateLimit(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const value = Number.parseInt(
    env['CLIENT_REGISTRATION_RATE_LIMIT'] ?? '',
    10,
  );
  return Number.isInteger(value) && value > 0
    ? value
    : DEFAULT_REGISTRATION_RATE_LIMIT;
}
