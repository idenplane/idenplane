/** Normalize the public URL for both ConfigService and process.env consumers. */
export function normalizeBaseUrl<T extends Record<string, unknown>>(
  config: T,
): T {
  const value = config['BASE_URL'];
  if (typeof value !== 'string') return config;
  const baseUrl = value.replace(/\/+$/, '');
  // ConfigModule does not overwrite variables already defined in the environment.
  if (process.env['BASE_URL'] !== undefined) process.env['BASE_URL'] = baseUrl;
  return { ...config, BASE_URL: baseUrl };
}
