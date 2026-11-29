import { createHash, randomBytes } from 'node:crypto';
import {
  createLocalJWKSet,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
} from 'jose';
import type { IdentityProvider } from '@prisma/client';
import { safeGet } from '../common/security/safe-http-client.js';
import type { CryptoService } from '../crypto/crypto.service.js';

/**
 * What the signed broker state carries for the request to the external
 * provider: the PKCE code verifier, encrypted because the state travels in
 * URLs (to the provider and back), and the OpenID Connect nonce.
 */
export interface UpstreamAuth {
  /** The PKCE code verifier, encrypted with the server's key. */
  v: string;
  /** The nonce sent to an `oidc` provider. */
  n?: string;
}

/** A new upstream request: what the state keeps and what the URL sends. */
export interface UpstreamRequest {
  state: UpstreamAuth;
  params: Record<string, string>;
}

/**
 * PKCE (S256) for every OAuth provider, and a nonce for an `oidc` one. A code
 * stolen from the callback cannot be redeemed without the verifier, and an
 * ID token from another sign-in fails the nonce check.
 */
export function startUpstream(
  crypto: CryptoService,
  idp: Pick<IdentityProvider, 'providerType'>,
): UpstreamRequest {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state: UpstreamAuth = { v: crypto.encrypt(verifier) };
  const params: Record<string, string> = {
    code_challenge: challenge,
    code_challenge_method: 'S256',
  };
  if (idp.providerType === 'oidc') {
    const nonce = randomBytes(16).toString('base64url');
    state.n = nonce;
    params['nonce'] = nonce;
  }
  return { state, params };
}

/** The PKCE verifier a state carries, or undefined for an older state. */
export function upstreamVerifier(
  crypto: CryptoService,
  upstream: UpstreamAuth | undefined,
): string | undefined {
  if (!upstream?.v) return undefined;
  return crypto.decrypt(upstream.v);
}

// ─── ID token verification ──────────────────────────────────────────────────

/** Public-key algorithms only: a provider's ID token is never HMAC- or none-signed here. */
const ALGORITHMS = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
];
const JWKS_TTL_MS = 10 * 60_000;
const MAX_JWKS_BYTES = 256 * 1024;

type KeySet = ReturnType<typeof createLocalJWKSet>;
const jwksCache = new Map<string, { at: number; keys: KeySet }>();

/** For tests. */
export function clearUpstreamJwksCache(): void {
  jwksCache.clear();
}

/** The provider's JWKS, through the SSRF-safe client, cached for 10 minutes. */
async function providerKeys(url: string, refresh: boolean): Promise<KeySet> {
  const cached = jwksCache.get(url);
  if (cached && !refresh && Date.now() - cached.at < JWKS_TTL_MS) {
    return cached.keys;
  }
  const response = await safeGet(
    url,
    { Accept: 'application/json' },
    { timeoutMs: 10_000, maxBytes: MAX_JWKS_BYTES },
  );
  if (response.statusCode !== 200) {
    throw new Error(`JWKS answered ${response.statusCode}`);
  }
  const keys = createLocalJWKSet(JSON.parse(response.body) as JSONWebKeySet);
  jwksCache.set(url, { at: Date.now(), keys });
  return keys;
}

/** Microsoft's multi-tenant endpoints name a placeholder, not the issuer. */
const ENTRA_MULTI_TENANT =
  /^(https:\/\/login\.microsoftonline\.com\/)(common|organizations|consumers|\{tenantid\})(\/v2\.0)\/?$/;

function issuerMatches(configured: string, payload: JWTPayload): boolean {
  const iss = payload.iss;
  if (typeof iss !== 'string') return false;
  if (iss === configured || iss === configured.replace(/\/$/, '')) return true;
  const m = ENTRA_MULTI_TENANT.exec(configured);
  const tid = (payload as Record<string, unknown>)['tid'];
  return !!m && typeof tid === 'string' && iss === `${m[1]}${tid}${m[3]}`;
}

/**
 * Verifies an external provider's ID token (OIDC Core §3.1.3.7): its
 * signature with the provider's published keys, the issuer, the audience
 * (and `azp` when there are several), expiry, and the nonce this sign-in
 * sent. Throws with the reason; returns the claims.
 */
export async function verifyUpstreamIdToken(
  idToken: string,
  idp: Pick<IdentityProvider, 'jwksUrl' | 'issuer' | 'clientId'>,
  nonce: string | undefined,
): Promise<JWTPayload> {
  if (!idp.jwksUrl || !idp.issuer) {
    throw new Error('the provider has no jwksUrl or issuer');
  }
  const jwksUrl = idp.jwksUrl;
  const check = async (refresh: boolean): Promise<JWTPayload> => {
    const keys = await providerKeys(jwksUrl, refresh);
    // cert-binding: exempt: an external provider's ID token, read once at sign-in; it grants nothing at this server
    const { payload } = await jwtVerify(idToken, keys, {
      algorithms: ALGORITHMS,
      audience: idp.clientId,
      clockTolerance: 60,
    });
    return payload;
  };
  let payload: JWTPayload;
  try {
    payload = await check(false);
  } catch (err) {
    // A key the cached set does not have: the provider may have rotated.
    if ((err as { code?: string }).code !== 'ERR_JWKS_NO_MATCHING_KEY')
      throw err;
    payload = await check(true);
  }
  if (!issuerMatches(idp.issuer, payload)) {
    throw new Error(`issuer ${String(payload.iss)} is not ${idp.issuer}`);
  }
  if (
    Array.isArray(payload.aud) &&
    payload.aud.length > 1 &&
    payload['azp'] !== idp.clientId
  ) {
    throw new Error('azp is not this client');
  }
  if (nonce !== undefined && payload['nonce'] !== nonce) {
    throw new Error('nonce does not match this sign-in');
  }
  if (typeof payload.sub !== 'string' || !payload.sub) {
    throw new Error('no sub');
  }
  return payload;
}
