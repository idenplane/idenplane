/**
 * How a non-human identity gets an access token with one of its API_KEY,
 * JWT or OAUTH credentials. Constants only, so the token endpoint, the
 * discovery document and introspection can use them without the NHI module.
 */

/**
 * RFC 7523 §2.1: an NHI identity exchanges a JWT it signed (the
 * `assertion` parameter) with a key of one of its JWT credentials.
 */
export const JWT_BEARER_GRANT_TYPE =
  'urn:ietf:params:oauth:grant-type:jwt-bearer';

const NHI_SUBJECT_PREFIX = 'nhi:';

/**
 * The `sub` of a token issued to an NHI identity for an API_KEY, JWT or
 * OAUTH credential. Prefixed so a resource server can tell it from a user
 * id or an OAuth client id, which are bare UUIDs in the same realm.
 */
export function nhiSubject(nhiIdentityId: string): string {
  return `${NHI_SUBJECT_PREFIX}${nhiIdentityId}`;
}

/** The identity id of an {@link nhiSubject}, or `null` for any other `sub`. */
export function nhiIdentityIdOfSubject(sub: unknown): string | null {
  if (typeof sub !== 'string' || !sub.startsWith(NHI_SUBJECT_PREFIX)) {
    return null;
  }
  const id = sub.slice(NHI_SUBJECT_PREFIX.length);
  return id === '' ? null : id;
}

/**
 * The private access-token claim naming the NHI credential a token was
 * issued for, so introspection checks that exact credential.
 */
export const NHI_CREDENTIAL_CLAIM = 'nhi_cid';
