import { API_KEY_GRANT_TYPE } from '../service-accounts/api-key-access.js';
import { JWT_BEARER_GRANT_TYPE } from '../nhi/nhi-token-grants.js';

export const DEVICE_CODE_GRANT_TYPE =
  'urn:ietf:params:oauth:grant-type:device_code';

/**
 * The second-factor continuation of a `password` grant that answered
 * `mfa_required`. A `password` client may use it without listing it.
 */
export const MFA_OTP_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:mfa-otp';

/**
 * Token exchange (RFC 8693): a confidential client exchanges an access token
 * of the realm for one for another client of the realm (its
 * `tokenExchangeAudiences`). See src/token-exchange/.
 */
export const TOKEN_EXCHANGE_GRANT_TYPE =
  'urn:ietf:params:oauth:grant-type:token-exchange';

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
  TOKEN_EXCHANGE_GRANT_TYPE,
  // A service account's API key for an access token (RFC 6749 §4.5).
  API_KEY_GRANT_TYPE,
  // An NHI identity's signed JWT for an access token (RFC 7523 §2.1).
  JWT_BEARER_GRANT_TYPE,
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

/**
 * Splits grant types read from another product (an import) into those a
 * client may list ({@link CLIENT_GRANT_TYPES}) and those it may not (e.g.
 * `implicit`), in their original order and without duplicates. Storing
 * the latter would leave a client the admin API refuses to save again.
 */
export function partitionClientGrantTypes(grantTypes: readonly string[]): {
  supported: string[];
  unsupported: string[];
} {
  const supported: string[] = [];
  const unsupported: string[] = [];
  for (const grantType of grantTypes) {
    if (!grantType) continue;
    const target = CLIENT_GRANT_TYPES.includes(grantType)
      ? supported
      : unsupported;
    if (!target.includes(grantType)) target.push(grantType);
  }
  return { supported, unsupported };
}
