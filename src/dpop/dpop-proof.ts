import { createHash } from 'node:crypto';
import {
  calculateJwkThumbprint,
  compactVerify,
  decodeProtectedHeader,
  importJWK,
  type JWK,
} from 'jose';

/**
 * DPoP proofs (RFC 9449): what a proof is checked against, independent of
 * where it comes from. {@link verifyDpopProof} does every check of §4.3
 * except the `jti` replay check and the nonce's freshness, which need state
 * and are DpopService's.
 */

/** The request header a proof travels in (§4.1). */
export const DPOP_HEADER = 'dpop';
/** The response header a server nonce travels in (§8.1). */
export const DPOP_NONCE_HEADER = 'DPoP-Nonce';
/** The `typ` of a proof (§4.2). */
export const DPOP_PROOF_TYP = 'dpop+jwt';
/** The authorization scheme and `token_type` of a DPoP-bound token (§7.1). */
export const DPOP_TOKEN_TYPE = 'DPoP';
/** The `cnf` member of a DPoP-bound token: the key's JWK thumbprint (§6.1). */
export const CNF_JKT = 'jkt';

/**
 * The algorithms a proof may be signed with, as discovery's
 * `dpop_signing_alg_values_supported` (§5.1) states them. Asymmetric only
 * (§4.3 check 5): `none` and the HMAC algorithms are never accepted, since
 * a proof's key is public by definition.
 */
export const DPOP_SIGNING_ALGORITHMS = [
  'ES256',
  'ES384',
  'EdDSA',
  'Ed25519',
  'RS256',
  'PS256',
] as const;

/** Default and bounds of how far a proof's `iat` may be from the server's clock. */
export const DEFAULT_DPOP_PROOF_MAX_AGE_SECONDS = 60;
const MIN_PROOF_MAX_AGE_SECONDS = 5;
const MAX_PROOF_MAX_AGE_SECONDS = 600;

/** Largest proof accepted, in characters: an RSA-4096 key fits easily. */
const MAX_PROOF_LENGTH = 8 * 1024;
/** Longest `jti` accepted. */
const MAX_JTI_LENGTH = 256;
/** Smallest RSA modulus accepted, in bits. */
const MIN_RSA_BITS = 2048;
/** JWK members only a private or symmetric key has. */
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'];

/**
 * How far a proof's `iat` may be from the server's clock, in seconds:
 * DPOP_PROOF_MAX_AGE_SECONDS, 60 by default, between 5 and 600. A proof is
 * remembered (for the `jti` check) for as long.
 */
export function dpopProofMaxAgeSeconds(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env['DPOP_PROOF_MAX_AGE_SECONDS'];
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_DPOP_PROOF_MAX_AGE_SECONDS;
  }
  const value = Number(raw);
  if (
    !Number.isInteger(value) ||
    value < MIN_PROOF_MAX_AGE_SECONDS ||
    value > MAX_PROOF_MAX_AGE_SECONDS
  ) {
    return DEFAULT_DPOP_PROOF_MAX_AGE_SECONDS;
  }
  return value;
}

/** Why a proof was refused. The wording is sent to the client. */
const DESCRIPTIONS = {
  missing: 'A DPoP proof is required',
  multiple: 'Send exactly one DPoP proof',
  malformed: 'The DPoP proof is not a well-formed JWT',
  typ: `The DPoP proof's typ must be ${DPOP_PROOF_TYP}`,
  alg: `The DPoP proof must be signed with one of ${DPOP_SIGNING_ALGORITHMS.join(', ')}`,
  jwk: "The DPoP proof's jwk header must be a supported public key",
  signature: 'The DPoP proof signature is invalid',
  claims: 'The DPoP proof must carry jti, htm, htu and iat',
  htm: "The DPoP proof's htm does not match the request method",
  htu: "The DPoP proof's htu does not match the request URI",
  iat: "The DPoP proof's iat is outside the accepted window",
  ath: "The DPoP proof's ath does not match the access token",
  replayed: 'The DPoP proof has already been used',
  nonce: 'The DPoP proof must carry the nonce the server provided',
  key_mismatch: 'The DPoP proof is signed with a different key',
} as const;

export type DpopProofRejection = keyof typeof DESCRIPTIONS;

/**
 * A refused proof. `use_dpop_nonce` (§8) when only the server nonce is
 * missing or stale, `invalid_dpop_proof` (§5, §7.1) otherwise.
 */
export class DpopProofError extends Error {
  readonly code: 'invalid_dpop_proof' | 'use_dpop_nonce';

  constructor(readonly reason: DpopProofRejection) {
    super(DESCRIPTIONS[reason]);
    this.name = 'DpopProofError';
    this.code = reason === 'nonce' ? 'use_dpop_nonce' : 'invalid_dpop_proof';
  }
}

/** A proof that passed every stateless check. */
export interface VerifiedDpopProof {
  /** The JWK SHA-256 thumbprint of its key (RFC 7638): the binding. */
  jkt: string;
  jti: string;
  /** Its `iat`, in seconds. */
  iat: number;
  /** Its `nonce`, if it carries one. */
  nonce?: string;
}

export interface DpopProofCheck {
  /** The request's DPoP header value(s), as Node delivers them. */
  proof: string | string[] | undefined;
  /** The request method (`htm`). */
  method: string;
  /**
   * The URIs the request may have been sent to (`htu`): the endpoint under
   * BASE_URL, and under MTLS_BASE_URL when that is set.
   */
  urls: readonly string[];
  /** The access token the proof accompanies, whose hash `ath` must be. */
  accessToken?: string;
  /** See {@link dpopProofMaxAgeSeconds}. */
  maxAgeSeconds: number;
  /** Milliseconds since the epoch; for the tests. */
  now?: number;
}

/**
 * The value of a DPoP header that carries exactly one proof. Node joins a
 * repeated header with ", ", and a compact JWS has neither commas nor
 * spaces, so a list is recognised as such (§4.3 check 1).
 */
function singleProof(proof: string | string[] | undefined): string {
  if (proof === undefined || proof === '') {
    throw new DpopProofError('missing');
  }
  if (Array.isArray(proof)) {
    if (proof.length !== 1) throw new DpopProofError('multiple');
    return singleProof(proof[0]);
  }
  if (/[,\s]/.test(proof.trim())) throw new DpopProofError('multiple');
  return proof.trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A JWK as a public key this server accepts, or a DpopProofError. */
function publicJwk(value: unknown): JWK {
  if (!isRecord(value)) throw new DpopProofError('jwk');
  // §4.3 check 7: never a private key.
  if (PRIVATE_MEMBERS.some((member) => value[member] !== undefined)) {
    throw new DpopProofError('jwk');
  }
  switch (value['kty']) {
    case 'RSA': {
      const n = value['n'];
      if (
        typeof n !== 'string' ||
        Buffer.from(n, 'base64url').length * 8 < MIN_RSA_BITS
      ) {
        throw new DpopProofError('jwk');
      }
      break;
    }
    case 'EC':
    case 'OKP':
      if (typeof value['crv'] !== 'string') throw new DpopProofError('jwk');
      break;
    default:
      throw new DpopProofError('jwk');
  }
  return value;
}

/**
 * A URI as `htu` is compared (§4.3 check 9): without query and fragment,
 * normalised as RFC 3986 §6.2.2 and §6.2.3 describe (scheme and host in lower
 * case, default port left out, percent-encoding normalised). `null` for
 * something that is not an absolute http(s) URI.
 */
export function normalizeHtu(uri: string): string | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  url.search = '';
  url.hash = '';
  url.username = '';
  url.password = '';
  return url.toString();
}

/** The `ath` of an access token (§4.2): base64url(SHA-256(ASCII(token))). */
export function accessTokenHash(accessToken: string): string {
  return createHash('sha256').update(accessToken, 'ascii').digest('base64url');
}

/**
 * Checks a DPoP proof as RFC 9449 §4.3 requires, except the `jti` replay
 * check (§11.1) and nonce freshness (§8), which the caller does with state:
 *
 * 1. exactly one proof, a well-formed JWS;
 * 2. `typ` is `dpop+jwt`, `alg` an asymmetric algorithm of
 *    {@link DPOP_SIGNING_ALGORITHMS}, `jwk` a public key;
 * 3. the signature verifies with that `jwk`;
 * 4. `jti`, `htm`, `htu` and `iat` are present, `htm` is the method and
 *    `htu` the URI (query and fragment ignored);
 * 5. `iat` is within `maxAgeSeconds` of now, either way;
 * 6. with an access token, `ath` is its hash.
 *
 * Throws {@link DpopProofError}.
 */
export async function verifyDpopProof(
  check: DpopProofCheck,
): Promise<VerifiedDpopProof> {
  const proof = singleProof(check.proof);
  if (proof.length > MAX_PROOF_LENGTH || proof.split('.').length !== 3) {
    throw new DpopProofError('malformed');
  }

  let header: ReturnType<typeof decodeProtectedHeader>;
  try {
    header = decodeProtectedHeader(proof);
  } catch {
    throw new DpopProofError('malformed');
  }
  if (
    typeof header.typ !== 'string' ||
    header.typ.toLowerCase() !== DPOP_PROOF_TYP
  ) {
    throw new DpopProofError('typ');
  }
  const alg = header.alg;
  if (
    typeof alg !== 'string' ||
    !(DPOP_SIGNING_ALGORITHMS as readonly string[]).includes(alg)
  ) {
    throw new DpopProofError('alg');
  }
  const jwk = publicJwk(header.jwk);

  let key: Awaited<ReturnType<typeof importJWK>>;
  try {
    key = await importJWK({ ...jwk, ext: true }, alg);
  } catch {
    // The key does not suit the algorithm (an RSA key for ES256, a P-384
    // key for ES256, ...), or is not a key at all.
    throw new DpopProofError('jwk');
  }
  if (key instanceof Uint8Array || key.type !== 'public') {
    throw new DpopProofError('jwk');
  }

  let payload: unknown;
  try {
    const verified = await compactVerify(proof, key, { algorithms: [alg] });
    payload = JSON.parse(new TextDecoder().decode(verified.payload));
  } catch {
    throw new DpopProofError('signature');
  }
  if (!isRecord(payload)) throw new DpopProofError('claims');

  const { jti, htm, htu, iat, ath, nonce } = payload;
  if (
    typeof jti !== 'string' ||
    jti === '' ||
    jti.length > MAX_JTI_LENGTH ||
    typeof htm !== 'string' ||
    typeof htu !== 'string' ||
    typeof iat !== 'number' ||
    !Number.isFinite(iat)
  ) {
    throw new DpopProofError('claims');
  }
  // §4.3 check 8: methods are case-sensitive (RFC 9110 §9.1).
  if (htm !== check.method) throw new DpopProofError('htm');
  const presented = normalizeHtu(htu);
  if (
    presented === null ||
    !check.urls.some((url) => normalizeHtu(url) === presented)
  ) {
    throw new DpopProofError('htu');
  }
  const now = (check.now ?? Date.now()) / 1000;
  if (Math.abs(now - iat) > check.maxAgeSeconds) {
    throw new DpopProofError('iat');
  }
  if (check.accessToken !== undefined) {
    if (typeof ath !== 'string' || ath !== accessTokenHash(check.accessToken)) {
      throw new DpopProofError('ath');
    }
  }

  return {
    jkt: await calculateJwkThumbprint(jwk, 'sha256'),
    jti,
    iat,
    ...(typeof nonce === 'string' ? { nonce } : {}),
  };
}

/**
 * The `jkt` a token is bound to (its `cnf.jkt`, §6.1), or `null` for a
 * token that is not DPoP-bound.
 */
export function boundDpopThumbprint(
  payload: Record<string, unknown>,
): string | null {
  const cnf = payload['cnf'];
  if (!isRecord(cnf)) return null;
  const jkt = cnf[CNF_JKT];
  return typeof jkt === 'string' && jkt !== '' ? jkt : null;
}
