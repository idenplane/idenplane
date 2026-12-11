import { createPrivateKey, createPublicKey, type KeyObject } from 'crypto';

/**
 * The JWS algorithms a realm can sign its tokens with, in the order
 * discovery lists them:
 *
 * - `RS256`: RSASSA-PKCS1-v1_5 with SHA-256 (RFC 7518 §3.3), RSA 2048. Every
 *   realm has an RS256 key: it is the default, OIDC Core §15.1 requires it
 *   to be supported, and SAML signs with it.
 * - `PS256`, `PS384`, `PS512`: RSASSA-PSS with SHA-256, 384 or 512 (RFC 7518 §3.5).
 * - `ES256`: ECDSA with P-256 and SHA-256 (RFC 7518 §3.4).
 * - `EdDSA`: Ed25519 (RFC 8037 §3.1), JWK `kty` OKP, `crv` Ed25519.
 */
export const RSA_PSS_ALGORITHMS = ['PS256', 'PS384', 'PS512'] as const;
export const SIGNING_ALGORITHMS = [
  'RS256',
  'ES256',
  'EdDSA',
  ...RSA_PSS_ALGORITHMS,
] as const;

export function isRsaPssAlgorithm(
  value: unknown,
): value is (typeof RSA_PSS_ALGORITHMS)[number] {
  return (RSA_PSS_ALGORITHMS as readonly unknown[]).includes(value);
}

export type SigningAlgorithm = (typeof SIGNING_ALGORITHMS)[number];

/** The algorithm of every realm's first key, and of SAML signatures. */
export const DEFAULT_SIGNING_ALGORITHM: SigningAlgorithm = 'RS256';

export function isSigningAlgorithm(value: unknown): value is SigningAlgorithm {
  return (
    typeof value === 'string' &&
    (SIGNING_ALGORITHMS as readonly string[]).includes(value)
  );
}

/**
 * The algorithm a token is signed with: the client's choice for that kind
 * of token (`idTokenSignedResponseAlg`, `accessTokenSignedResponseAlg`), or
 * the realm's `defaultSigningAlg`, or RS256. A stored value that is not a
 * supported algorithm counts as unset.
 */
export function tokenSigningAlgorithm(
  realm: { defaultSigningAlg?: string | null },
  chosen?: string | null,
): SigningAlgorithm {
  if (isSigningAlgorithm(chosen)) return chosen;
  if (isSigningAlgorithm(realm.defaultSigningAlg)) {
    return realm.defaultSigningAlg;
  }
  return DEFAULT_SIGNING_ALGORITHM;
}

/** The algorithms of `algs`, deduplicated, in SIGNING_ALGORITHMS order. */
export function sortedAlgorithms(algs: Iterable<string>): SigningAlgorithm[] {
  const present = new Set(algs);
  return SIGNING_ALGORITHMS.filter((a) => present.has(a));
}

/**
 * The JWS algorithm a key signs with, from the key itself: RSA → RS256,
 * EC P-256 → ES256, Ed25519 → EdDSA. Undefined for any other key. Taking
 * the default from the key preserves compatibility for callers without
 * stored metadata. RSA-PSS uses the same PEM format and needs the key's
 * stored algorithm.
 */
export function algorithmOfKey(key: KeyObject): SigningAlgorithm | undefined {
  switch (key.asymmetricKeyType) {
    case 'rsa':
      return 'RS256';
    case 'ec':
      return key.asymmetricKeyDetails?.namedCurve === 'prime256v1'
        ? 'ES256'
        : undefined;
    case 'ed25519':
      return 'EdDSA';
    default:
      return undefined;
  }
}

/** The algorithm of a PKCS#8 private key or SPKI public key, as PEM. */
export function algorithmOfPem(pem: string): SigningAlgorithm {
  const key = pem.includes('PRIVATE KEY')
    ? createPrivateKey(pem)
    : createPublicKey(pem);
  const alg = algorithmOfKey(key);
  if (!alg) {
    throw new Error(
      `Unsupported signing key type ${key.asymmetricKeyType ?? 'unknown'}`,
    );
  }
  return alg;
}
