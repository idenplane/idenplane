import { API_KEY_GRANT_TYPE } from '../service-accounts/api-key-access.js';

export const DEVICE_CODE_GRANT_TYPE =
  'urn:ietf:params:oauth:grant-type:device_code';

/**
 * The second-factor continuation of a `password` grant that answered
 * `mfa_required`. A `password` client may use it without listing it.
 */
export const MFA_OTP_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:mfa-otp';

/**
 * The grant types the token endpoint serves, as discovery publishes them
 * (`grant_types_supported`).
 */
export const SUPPORTED_GRANT_TYPES = [
  'authorization_code',
  'client_credentials',
  'password',
  'refresh_token',
  DEVICE_CODE_GRANT_TYPE,
  // A service account's API key for an access token (RFC 6749 §4.5).
  API_KEY_GRANT_TYPE,
] as const;

/**
 * What a client's `grantTypes` may list when it is written through the
 * admin API: the supported grant types, and the names the token endpoint
 * also honours on a client: `device_code` (the short alias older versions
 * stored, issue #503) and the MFA continuation. A stored value outside
 * this list is still read as before; it only cannot be written again.
 */
export const CLIENT_GRANT_TYPES: readonly string[] = [
  ...SUPPORTED_GRANT_TYPES,
  'device_code',
  MFA_OTP_GRANT_TYPE,
];
