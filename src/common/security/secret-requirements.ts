/** Known-insecure / placeholder values that must never reach production. */
export const INSECURE_ADMIN_API_KEY_VALUES = new Set([
  'REPLACE_ME_WITH_A_STRONG_RANDOM_SECRET',
  'dev-admin-key-change-in-production',
  'changeme',
  'secret',
  'admin',
  'password',
]);

export const MIN_ADMIN_API_KEY_LENGTH = 32;
