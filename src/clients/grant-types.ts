import { API_KEY_GRANT_TYPE } from '../service-accounts/api-key-access.js';
import { JWT_BEARER_GRANT_TYPE } from '../nhi/nhi-token-grants.js';

export const DEVICE_CODE_GRANT_TYPE =
  'urn:ietf:params:oauth:grant-type:device_code';

/**
 * Grant types 1.0 removed: the resource owner password credentials grant
 * (deprecated by OAuth 2.1 since 0.2.0) and its second-factor continuation.
 * The token endpoint answers them `unsupported_grant_type`; a client may no
 * longer list them. A client stored before 1.0 may still have them in its
 * `grantTypes`: they grant nothing, the admin API leaves them out of what it
 * returns, and they are dropped the next time the client is saved.
 */
export const REMOVED_GRANT_TYPES: readonly string[] = [
  'password',
  'urn:ietf:params:oauth:grant-type:mfa-otp',
  'mfa_otp',
];

/** `grantTypes` without the {@link REMOVED_GRANT_TYPES}. */
export function withoutRemovedGrantTypes(
  grantTypes: readonly string[],
): string[] {
  return grantTypes.filter((g) => !REMOVED_GRANT_TYPES.includes(g));
}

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
 * admin API: the supported grant types, and `device_code` (the short alias
 * of the device grant older versions stored, issue #503), which the token
 * endpoint also honours on a client. A stored value outside this list is
 * still read as before; it only cannot be written again (but see
 * {@link REMOVED_GRANT_TYPES}).
 */
export const CLIENT_GRANT_TYPES: readonly string[] = [
  ...SUPPORTED_GRANT_TYPES,
  'device_code',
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
