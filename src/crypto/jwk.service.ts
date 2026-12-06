import { Injectable } from '@nestjs/common';
import {
  generateKeyPair,
  exportJWK,
  importPKCS8,
  importSPKI,
  SignJWT,
  jwtVerify,
  type JWK,
  type JWTPayload,
} from 'jose';
import { randomUUID, createHash } from 'crypto';
import {
  algorithmOfPem,
  DEFAULT_SIGNING_ALGORITHM,
  type SigningAlgorithm,
} from './signing-algorithms.js';

/** A parsed key and the one algorithm it signs or verifies with. */
interface ImportedKey {
  key: Awaited<ReturnType<typeof importSPKI>>;
  alg: SigningAlgorithm;
}

/**
 * Parsed keys kept per PEM. Parsing a PEM is the costliest step of signing
 * or verifying a token after the RSA operation itself, and a realm signs
 * with the same key until it rotates, so each one is parsed once. A PEM
 * names its key completely, so an entry can never be stale; the bound only
 * keeps rotated keys from accumulating.
 */
const MAX_IMPORTED_KEYS = 256;

class ImportedKeyCache {
  private readonly keys = new Map<string, Promise<ImportedKey>>();

  constructor(private readonly load: (pem: string) => Promise<ImportedKey>) {}

  get(pem: string): Promise<ImportedKey> {
    const cached = this.keys.get(pem);
    if (cached) return cached;
    if (this.keys.size >= MAX_IMPORTED_KEYS) {
      const oldest = this.keys.keys().next().value;
      if (oldest !== undefined) this.keys.delete(oldest);
    }
    // The promise itself is kept, so concurrent first uses parse once. A
    // PEM that fails to parse is not kept: the caller sees the error.
    const loading = this.load(pem);
    this.keys.set(pem, loading);
    loading.catch(() => {
      if (this.keys.get(pem) === loading) this.keys.delete(pem);
    });
    return loading;
  }
}

export interface GeneratedKeyPair {
  kid: string;
  /** The JWS algorithm the key signs with. */
  algorithm: SigningAlgorithm;
  publicKeyPem: string;
  privateKeyPem: string;
}

/**
 * Parses a PEM for the algorithm its key type implies. A PEM names its key
 * completely, so the algorithm never comes from anywhere else: a token's
 * header cannot make a key verify with another algorithm.
 */
async function importPem(pem: string): Promise<ImportedKey> {
  const alg = algorithmOfPem(pem);
  const key = pem.includes('PRIVATE KEY')
    ? await importPKCS8(pem, alg)
    : await importSPKI(pem, alg);
  return { key, alg };
}

/**
 * The left half of the hash of `value`, base64url (OIDC Core §3.3.2.11).
 * SHA-256 for RS256 and ES256. For EdDSA with Ed25519, SHA-512, the hash
 * Ed25519 itself uses: what the OpenID Foundation conformance suite and
 * client libraries (oidc-token-hash, Nimbus) check.
 */
function leftHalfHash(value: string, alg: string): string {
  const hash = createHash(alg === 'EdDSA' ? 'sha512' : 'sha256')
    .update(value)
    .digest();
  return hash.subarray(0, hash.length / 2).toString('base64url');
}

@Injectable()
export class JwkService {
  private readonly privateKeys = new ImportedKeyCache(importPem);
  private readonly publicKeys = new ImportedKeyCache(importPem);

  /** An RS256 key pair (RSA 2048). */
  async generateRsaKeyPair(): Promise<GeneratedKeyPair> {
    return this.generateKeyPair('RS256');
  }

  /**
   * A new signing key pair for `algorithm`: RSA 2048 for RS256, an EC P-256
   * key for ES256, an Ed25519 key for EdDSA (RFC 8037).
   */
  async generateKeyPair(
    algorithm: SigningAlgorithm = DEFAULT_SIGNING_ALGORITHM,
  ): Promise<GeneratedKeyPair> {
    const { publicKey, privateKey } = await generateKeyPair(
      algorithm,
      algorithm === 'EdDSA'
        ? { extractable: true, crv: 'Ed25519' }
        : { extractable: true },
    );

    const publicKeyPem = await this.exportKeyToPem(publicKey, 'public');
    const privateKeyPem = await this.exportKeyToPem(privateKey, 'private');

    return {
      kid: randomUUID(),
      algorithm,
      publicKeyPem,
      privateKeyPem,
    };
  }

  async signJwt(
    payload: JWTPayload,
    privateKeyPem: string,
    kid: string,
    expiresInSeconds: number,
    /** The `typ` header: `JWT` unless the token type is explicitly typed. */
    typ = 'JWT',
  ): Promise<string> {
    // The algorithm is the key's own: RS256, ES256 or EdDSA.
    const { key, alg } = await this.privateKeys.get(privateKeyPem);

    return new SignJWT(payload)
      .setProtectedHeader({ alg, kid, typ })
      .setIssuedAt()
      .setExpirationTime(`${expiresInSeconds}s`)
      .setJti(randomUUID())
      .sign(key);
  }

  /**
   * Verifies a token this server signed with the key `publicKeyPem`. Only
   * the key's own algorithm is accepted (RFC 8725 §3.1): an RS256 key never
   * verifies an ES256 or EdDSA header, nor the other way round.
   */
  async verifyJwt(token: string, publicKeyPem: string): Promise<JWTPayload> {
    const { key, alg } = await this.publicKeys.get(publicKeyPem);
    // cert-binding: exempt: the verification helper itself; every caller of verifyJwt is classified
    const { payload } = await jwtVerify(token, key, { algorithms: [alg] });
    return payload;
  }

  /**
   * The public JWK of a signing key: `kty` (and `crv` for EC P-256 and OKP
   * Ed25519, RFC 8037 §2), `alg`, `use: sig` and `kid`.
   */
  async publicKeyToJwk(publicKeyPem: string, kid: string): Promise<JWK> {
    const { key, alg } = await this.publicKeys.get(publicKeyPem);
    const jwk = await exportJWK(key);
    return {
      ...jwk,
      kid,
      alg,
      use: 'sig',
    };
  }

  /**
   * Compute at_hash per OIDC Core section 3.3.2.11: the hash of the access
   * token with the hash algorithm of the ID token's `alg`, left half,
   * base64url. `alg` is the ID token's algorithm (RS256 by default).
   */
  computeAtHash(accessToken: string, alg: string = 'RS256'): string {
    return leftHalfHash(accessToken, alg);
  }

  /**
   * Compute c_hash per OIDC Core section 3.3.2.11: as at_hash, of the
   * authorization code.
   */
  computeChash(code: string, alg: string = 'RS256'): string {
    return leftHalfHash(code, alg);
  }

  private async exportKeyToPem(
    key: CryptoKey,
    type: 'public' | 'private',
  ): Promise<string> {
    const exported = await crypto.subtle.exportKey(
      type === 'public' ? 'spki' : 'pkcs8',
      key,
    );
    const b64 = Buffer.from(exported).toString('base64');
    const lines = b64.match(/.{1,64}/g)?.join('\n') ?? b64;
    const label = type === 'public' ? 'PUBLIC KEY' : 'PRIVATE KEY';
    return `-----BEGIN ${label}-----\n${lines}\n-----END ${label}-----`;
  }
}
