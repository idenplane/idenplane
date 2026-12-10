import { isIP } from 'node:net';

/**
 * The algorithms a private_key_jwt client assertion may be signed with.
 * Public-key only: `none` and the HMAC algorithms are never accepted, so a
 * client's published key can never double as a shared secret.
 */
export const CLIENT_ASSERTION_ALGORITHMS = [
  'RS256',
  'PS256',
  'ES256',
  'PS384',
  'PS512',
] as const;

/** Most keys an inline JWK Set may hold. */
export const MAX_CLIENT_JWKS_KEYS = 20;
/** Largest inline JWK Set, serialised. */
export const MAX_CLIENT_JWKS_BYTES = 64 * 1024;
/** Smallest RSA modulus accepted, in bits. */
const MIN_RSA_BITS = 2048;

/** JWK members that only a private or symmetric key has. */
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Decoded length of a base64url value, in bytes, or undefined. */
function base64urlBytes(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    return undefined;
  }
  return Buffer.from(value, 'base64url').length;
}

function keyProblem(key: unknown, at: string): string | undefined {
  if (!isRecord(key)) return `${at} must be a JSON object`;
  const present = PRIVATE_MEMBERS.filter((m) => key[m] !== undefined);
  if (present.length > 0) {
    return `${at} must be a public key; remove ${present.join(', ')}`;
  }
  if (key['use'] !== undefined && key['use'] !== 'sig') {
    return `${at}.use must be "sig"`;
  }
  if (
    key['alg'] !== undefined &&
    !(CLIENT_ASSERTION_ALGORITHMS as readonly unknown[]).includes(key['alg'])
  ) {
    return `${at}.alg must be one of ${CLIENT_ASSERTION_ALGORITHMS.join(', ')}`;
  }
  if (key['kid'] !== undefined && typeof key['kid'] !== 'string') {
    return `${at}.kid must be a string`;
  }
  switch (key['kty']) {
    case 'RSA': {
      const bits = (base64urlBytes(key['n']) ?? 0) * 8;
      if (bits < MIN_RSA_BITS || base64urlBytes(key['e']) === undefined) {
        return `${at} must be an RSA public key (n, e) of at least ${MIN_RSA_BITS} bits`;
      }
      return undefined;
    }
    case 'EC':
      if (
        key['crv'] !== 'P-256' ||
        base64urlBytes(key['x']) !== 32 ||
        base64urlBytes(key['y']) !== 32
      ) {
        return `${at} must be a P-256 EC public key (crv, x, y)`;
      }
      return undefined;
    default:
      return `${at}.kty must be "RSA" or "EC"`;
  }
}

/**
 * Why `value` cannot be saved as a client's inline JWK Set (RFC 7517 §5),
 * or `undefined`. Public RSA (2048 bits or more) and P-256 keys only, for
 * signing, at most {@link MAX_CLIENT_JWKS_KEYS}, each `kid` (when given)
 * used once.
 */
export function clientJwksProblem(value: unknown): string | undefined {
  if (!isRecord(value) || !Array.isArray(value['keys'])) {
    return 'jwks must be a JWK Set: an object with a "keys" array';
  }
  const keys = value['keys'] as unknown[];
  if (keys.length === 0) return 'jwks must hold at least one key';
  if (keys.length > MAX_CLIENT_JWKS_KEYS) {
    return `jwks may hold at most ${MAX_CLIENT_JWKS_KEYS} keys`;
  }
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_CLIENT_JWKS_BYTES) {
    return `jwks must be at most ${MAX_CLIENT_JWKS_BYTES} bytes`;
  }
  const kids = new Set<string>();
  for (const [i, key] of keys.entries()) {
    const problem = keyProblem(key, `jwks.keys[${i}]`);
    if (problem) return problem;
    const kid = (key as Record<string, unknown>)['kid'];
    if (typeof kid === 'string') {
      if (kids.has(kid)) return `jwks.keys[${i}].kid "${kid}" is used twice`;
      kids.add(kid);
    }
  }
  return undefined;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Why `value` cannot be saved as a client's `jwks_uri`, or `undefined`: an
 * absolute https URL without credentials or fragment; plain http only to a
 * loopback host, for development. Where it may point (private addresses) is
 * decided when it is fetched, by the SSRF-safe client.
 */
export function clientJwksUriProblem(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048 || /\s/.test(value)) {
    return 'jwksUri must be an absolute https URL';
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'jwksUri must be an absolute https URL';
  }
  const loopback =
    LOOPBACK_HOSTS.has(url.hostname) ||
    (isIP(url.hostname) === 4 && url.hostname.startsWith('127.'));
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    return 'jwksUri must be an https URL (http only for a loopback host)';
  }
  if (url.username || url.password) {
    return 'jwksUri must not carry credentials';
  }
  if (url.hash) return 'jwksUri must not have a fragment';
  return undefined;
}
