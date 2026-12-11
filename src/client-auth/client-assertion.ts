import {
  compactVerify,
  decodeJwt,
  decodeProtectedHeader,
  type CompactVerifyGetKey,
} from 'jose';
import { CLIENT_ASSERTION_ALGORITHMS } from './client-jwks.js';

/** RFC 7523 §2.2 `client_assertion_type`. */
export const JWT_BEARER_ASSERTION_TYPE =
  'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

/** Latest `exp` accepted, counted from now (before the clock skew). */
export const MAX_ASSERTION_LIFETIME_SECONDS = 300;
/**
 * The longest {@link ClientAssertionInput.maxLifetimeSeconds} a caller may
 * allow: a day, for workload tokens issued elsewhere (a Kubernetes projected
 * service account token lives an hour by default).
 */
export const MAX_ALLOWED_ASSERTION_LIFETIME_SECONDS = 86_400;
/** Tolerance for the client's clock, on `exp`, `nbf` and `iat`. */
export const ASSERTION_CLOCK_SKEW_SECONDS = 60;
/** Longest assertion read at all. */
const MAX_ASSERTION_LENGTH = 16 * 1024;
/** Longest `jti` accepted (it is stored for the replay check). */
const MAX_JTI_LENGTH = 512;

/**
 * Why a client assertion was refused. For logs only: every one of them
 * answers the client with the same `invalid_client` description.
 */
export type ClientAssertionRejection =
  | 'wrong_assertion_type'
  | 'malformed'
  | 'algorithm_not_allowed'
  | 'issuer_mismatch'
  | 'subject_mismatch'
  | 'audience_mismatch'
  | 'missing_exp'
  | 'expired'
  | 'exp_too_far'
  | 'not_yet_valid'
  | 'issued_in_future'
  | 'missing_jti'
  | 'no_keys'
  | 'keys_unavailable'
  | 'no_matching_key'
  | 'bad_signature'
  | 'replayed';

export class ClientAssertionError extends Error {
  constructor(readonly rejection: ClientAssertionRejection) {
    super(`Client assertion rejected: ${rejection}`);
    this.name = 'ClientAssertionError';
  }
}

/**
 * The client's verification keys. `refresh` asks for a fresh copy of a
 * fetched key set, after the cached one had no key for the assertion.
 * Throws {@link ClientAssertionError} (`no_keys`, `keys_unavailable`).
 */
export type ClientKeyResolver = (
  refresh: boolean,
) => Promise<{ getKey: CompactVerifyGetKey; refreshable: boolean }>;

export interface ClientAssertionInput {
  /** The `client_assertion_type` parameter. */
  type: unknown;
  /** The `client_assertion` parameter. */
  assertion: unknown;
  /** The client being authenticated: `iss` and `sub` must both be it. */
  clientId: string;
  /**
   * The `iss` to require instead of `clientId`, for an assertion whose
   * issuer is not its subject (the NHI JWT grant, RFC 7523 §2.1).
   */
  issuer?: string;
  /** Accepted `aud` values: the token endpoint URL and the issuer. */
  audiences: readonly string[];
  /**
   * Latest `exp` accepted, in seconds from now: default
   * {@link MAX_ASSERTION_LIFETIME_SECONDS}, never more than
   * {@link MAX_ALLOWED_ASSERTION_LIFETIME_SECONDS}. The `jti` is remembered
   * until `exp` whatever it is, so a longer lifetime keeps the single use.
   */
  maxLifetimeSeconds?: number;
  keys: ClientKeyResolver;
  /** Now, in seconds (for tests). */
  now?: number;
}

/** A verified assertion: what the replay check stores. */
export interface VerifiedClientAssertion {
  jti: string;
  /** Until when the `jti` must be remembered, in seconds. */
  rememberUntil: number;
}

/**
 * The `sub` of an assertion, unverified: the client to look up when the
 * request carries no `client_id` (RFC 7523 §3, which makes it optional).
 */
export function unverifiedAssertionSubject(
  assertion: unknown,
): string | undefined {
  if (typeof assertion !== 'string' || assertion.length > MAX_ASSERTION_LENGTH)
    return undefined;
  try {
    const sub = decodeJwt(assertion).sub;
    return typeof sub === 'string' && sub !== '' ? sub : undefined;
  } catch {
    return undefined;
  }
}

const withoutTrailingSlash = (value: string) => value.replace(/\/+$/, '');

function isNumericDate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * The checks that need no key, in the order RFC 7523 §3 lists them. Runs
 * before the keys are looked up, so a malformed or misdirected assertion
 * never makes this server fetch a client's key set.
 */
export function checkAssertionClaims(
  input: Omit<ClientAssertionInput, 'keys'>,
): VerifiedClientAssertion & { token: string } {
  if (input.type !== JWT_BEARER_ASSERTION_TYPE) {
    throw new ClientAssertionError('wrong_assertion_type');
  }
  const token = input.assertion;
  if (
    typeof token !== 'string' ||
    token.length > MAX_ASSERTION_LENGTH ||
    token.split('.').length !== 3
  ) {
    throw new ClientAssertionError('malformed');
  }
  let alg: unknown;
  let claims: Record<string, unknown>;
  try {
    alg = decodeProtectedHeader(token).alg;
    claims = decodeJwt(token);
  } catch {
    throw new ClientAssertionError('malformed');
  }
  if (!(CLIENT_ASSERTION_ALGORITHMS as readonly unknown[]).includes(alg)) {
    throw new ClientAssertionError('algorithm_not_allowed');
  }
  if (claims['iss'] !== (input.issuer ?? input.clientId)) {
    throw new ClientAssertionError('issuer_mismatch');
  }
  if (claims['sub'] !== input.clientId) {
    throw new ClientAssertionError('subject_mismatch');
  }

  const aud = claims['aud'];
  const audiences = new Set(input.audiences.map(withoutTrailingSlash));
  const presented = typeof aud === 'string' ? [aud] : aud;
  if (
    !Array.isArray(presented) ||
    !presented.some(
      (a) => typeof a === 'string' && audiences.has(withoutTrailingSlash(a)),
    )
  ) {
    throw new ClientAssertionError('audience_mismatch');
  }

  const now = input.now ?? Math.floor(Date.now() / 1000);
  const skew = ASSERTION_CLOCK_SKEW_SECONDS;
  const exp = claims['exp'];
  if (!isNumericDate(exp)) throw new ClientAssertionError('missing_exp');
  if (exp <= now - skew) throw new ClientAssertionError('expired');
  const maxLifetime = Math.min(
    input.maxLifetimeSeconds ?? MAX_ASSERTION_LIFETIME_SECONDS,
    MAX_ALLOWED_ASSERTION_LIFETIME_SECONDS,
  );
  if (exp > now + maxLifetime + skew) {
    throw new ClientAssertionError('exp_too_far');
  }
  const nbf = claims['nbf'];
  if (nbf !== undefined && (!isNumericDate(nbf) || nbf > now + skew)) {
    throw new ClientAssertionError('not_yet_valid');
  }
  const iat = claims['iat'];
  if (iat !== undefined && (!isNumericDate(iat) || iat > now + skew)) {
    throw new ClientAssertionError('issued_in_future');
  }
  const jti = claims['jti'];
  if (typeof jti !== 'string' || jti === '' || jti.length > MAX_JTI_LENGTH) {
    throw new ClientAssertionError('missing_jti');
  }
  // The assertion is accepted until exp plus the skew; remember it as long.
  return { token, jti, rememberUntil: exp + skew };
}

function joseCode(err: unknown): string | undefined {
  return (err as { code?: string } | null)?.code;
}

async function verifySignature(
  token: string,
  getKey: CompactVerifyGetKey,
): Promise<void> {
  // compactVerify, not jwtVerify: the claims are checked above, with the
  // reasons this module reports. A client assertion is a credential, not an
  // access token, so certificate binding (RFC 8705 §3) does not apply.
  const options = { algorithms: [...CLIENT_ASSERTION_ALGORITHMS] };
  try {
    await compactVerify(token, getKey, options);
  } catch (err) {
    // Several keys fit (no kid, or a shared one): try each of them.
    if (joseCode(err) !== 'ERR_JWKS_MULTIPLE_MATCHING_KEYS') throw err;
    for await (const key of err as AsyncIterable<CryptoKey>) {
      try {
        await compactVerify(token, key, options);
        return;
      } catch {
        // the next one
      }
    }
    throw new ClientAssertionError('bad_signature');
  }
}

/**
 * Verifies a private_key_jwt client assertion (RFC 7523 §3, OIDC Core §9):
 * the assertion type; `iss` and `sub` both the client; an `aud` this server
 * accepts; `exp` present, not past and at most five minutes ahead (or the
 * caller's `maxLifetimeSeconds`); `nbf` and
 * `iat` not in the future; a `jti`; and a signature by one of the client's
 * keys with RS256, RSA-PSS or ES256. A key the cached key set does not have
 * makes the resolver fetch it again once. The single use of the `jti` is
 * the caller's to enforce, with what this returns.
 *
 * Throws {@link ClientAssertionError}.
 */
export async function verifyClientAssertion(
  input: ClientAssertionInput,
): Promise<VerifiedClientAssertion> {
  const { token, jti, rememberUntil } = checkAssertionClaims(input);
  await verifyClientSignature(token, input.keys);
  return { jti, rememberUntil };
}

/** Verifies a JWS with the client's registered keys and bounded JWKS refresh. */
export async function verifyClientSignature(
  token: string,
  keys: ClientKeyResolver,
): Promise<void> {
  const attempt = async (refresh: boolean): Promise<boolean> => {
    const { getKey, refreshable } = await keys(refresh);
    try {
      await verifySignature(token, getKey);
      return true;
    } catch (err) {
      if (err instanceof ClientAssertionError) throw err;
      const code = joseCode(err);
      if (code === 'ERR_JWKS_NO_MATCHING_KEY') {
        if (!refresh && refreshable) return false;
        throw new ClientAssertionError('no_matching_key');
      }
      if (code === 'ERR_JOSE_ALG_NOT_ALLOWED') {
        throw new ClientAssertionError('algorithm_not_allowed');
      }
      throw new ClientAssertionError('bad_signature');
    }
  };
  if (!(await attempt(false))) await attempt(true);
}
