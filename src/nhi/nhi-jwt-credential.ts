import { createPublicKey } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  CLIENT_ASSERTION_ALGORITHMS,
  clientJwksProblem,
  clientJwksUriProblem,
} from '../client-auth/client-jwks.js';
import { safeGet } from '../common/security/safe-http-client.js';

/** The key fields of a JWT credential, as a create request sends them. */
export interface JwtCredentialKeyInput {
  jwks?: unknown;
  jwksUri?: string;
  publicKeyPem?: string;
  /** Find the keys by OpenID Connect discovery of `jwtIssuer`. */
  jwksFromIssuer?: boolean;
  jwtSigningAlgorithm?: string;
  jwtIssuer?: string;
  jwtSubject?: string;
  jwtMaxAssertionLifetime?: number;
}

const KEY_FIELDS = [
  'jwks',
  'jwksUri',
  'publicKeyPem',
  'jwksFromIssuer',
] as const;

/** Fields only a JWT credential has (its keys and these). */
const JWT_ONLY_FIELDS = [
  ...KEY_FIELDS,
  'jwtSubject',
  'jwtMaxAssertionLifetime',
] as const;

const DISCOVERY_TIMEOUT_MS = 5_000;
const MAX_DISCOVERY_BYTES = 64 * 1024;

/**
 * The public keys of a JWT credential, as stored: an inline JWK Set (from
 * `jwks`, or `publicKeyPem` converted to one) or a `jwksUri` (given, or
 * found by OpenID Connect discovery of `jwtIssuer` with `jwksFromIssuer`).
 * Exactly one of the four must be given, and they follow the rules of a
 * private_key_jwt client's keys: RSA (2048 bits or more) or P-256 public
 * keys, signing with RS256, RSA-PSS or ES256; an https `jwksUri`, fetched
 * through the SSRF-safe client when an assertion is checked. A
 * `jwtSubject` needs a `jwtIssuer`: an assertion issued elsewhere is told
 * by both. Throws 400 otherwise.
 */
export async function jwtCredentialKeys(dto: JwtCredentialKeyInput): Promise<{
  jwks?: Prisma.InputJsonValue;
  jwksUri?: string;
}> {
  const given = KEY_FIELDS.filter(
    (field) => dto[field] !== undefined && dto[field] !== false,
  );
  if (given.length !== 1) {
    throw new BadRequestException(
      'A JWT credential needs exactly one of jwks, jwksUri, publicKeyPem and jwksFromIssuer: the public keys its assertions are signed with',
    );
  }
  if (
    dto.jwtSigningAlgorithm !== undefined &&
    !(CLIENT_ASSERTION_ALGORITHMS as readonly string[]).includes(
      dto.jwtSigningAlgorithm,
    )
  ) {
    throw new BadRequestException(
      `jwtSigningAlgorithm must be one of ${CLIENT_ASSERTION_ALGORITHMS.join(', ')}`,
    );
  }
  if (dto.jwtSubject !== undefined && !dto.jwtIssuer) {
    throw new BadRequestException(
      'jwtSubject needs jwtIssuer: the issuer of the tokens that carry it',
    );
  }
  if (dto.jwksFromIssuer) {
    return { jwksUri: await discoverJwksUri(dto.jwtIssuer) };
  }
  if (dto.jwksUri !== undefined) {
    const problem = clientJwksUriProblem(dto.jwksUri);
    if (problem) throw new BadRequestException(problem);
    return { jwksUri: dto.jwksUri };
  }
  const jwks =
    dto.publicKeyPem !== undefined
      ? { keys: [publicKeyJwk(dto.publicKeyPem)] }
      : dto.jwks;
  const problem = clientJwksProblem(jwks);
  if (problem) throw new BadRequestException(problem);
  return { jwks: jwks as Prisma.InputJsonValue };
}

/** Refuses the JWT-only fields on a credential of another type. */
export function assertNoJwtKeys(dto: JwtCredentialKeyInput): void {
  const given = JWT_ONLY_FIELDS.filter((field) => dto[field] !== undefined);
  if (given.length > 0) {
    throw new BadRequestException(
      `${given.join(', ')} ${given.length === 1 ? 'is' : 'are'} only for JWT credentials`,
    );
  }
}

/**
 * The `jwks_uri` of an OpenID Connect issuer (OpenID Connect Discovery 1.0
 * §4): its `/.well-known/openid-configuration`, fetched once through the
 * SSRF-safe client, must name the same `issuer` and an https `jwks_uri`.
 * That is how a Kubernetes cluster publishes the keys of its service
 * account tokens. Throws 400 with the reason.
 */
async function discoverJwksUri(issuer: string | undefined): Promise<string> {
  if (!issuer) {
    throw new BadRequestException(
      'jwksFromIssuer needs jwtIssuer: the URL of the issuer to discover the keys of',
    );
  }
  const issuerProblem = clientJwksUriProblem(issuer);
  if (issuerProblem) {
    throw new BadRequestException(
      `jwksFromIssuer needs an https jwtIssuer: ${issuerProblem.replace('jwksUri', 'it')}`,
    );
  }
  let base = issuer;
  while (base.endsWith('/')) base = base.slice(0, -1);
  const url = `${base}/.well-known/openid-configuration`;
  let config: Record<string, unknown>;
  try {
    const response = await safeGet(
      url,
      { Accept: 'application/json' },
      { timeoutMs: DISCOVERY_TIMEOUT_MS, maxBytes: MAX_DISCOVERY_BYTES },
    );
    if (response.statusCode !== 200) {
      throw new Error(`answered HTTP ${response.statusCode}`);
    }
    const parsed: unknown = JSON.parse(response.body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('is not a JSON object');
    }
    config = parsed as Record<string, unknown>;
  } catch (err) {
    throw new BadRequestException(
      `Could not read the OpenID configuration of jwtIssuer (${url}): ${(err as Error).message}`,
    );
  }
  if (config['issuer'] !== issuer) {
    throw new BadRequestException(
      'The OpenID configuration of jwtIssuer names another issuer; jwtIssuer must be exactly its issuer',
    );
  }
  const problem = clientJwksUriProblem(config['jwks_uri']);
  if (problem) {
    throw new BadRequestException(
      `The OpenID configuration of jwtIssuer has no usable jwks_uri: ${problem}`,
    );
  }
  return config['jwks_uri'] as string;
}

/** A PEM public key (SPKI) as a JWK. Never a private key. */
function publicKeyJwk(pem: string): Record<string, unknown> {
  if (/PRIVATE KEY/.test(pem)) {
    throw new BadRequestException(
      'publicKeyPem must be a public key; the identity keeps its private key',
    );
  }
  try {
    const jwk = createPublicKey(pem).export({ format: 'jwk' });
    return { ...jwk, use: 'sig' };
  } catch {
    throw new BadRequestException('publicKeyPem is not a PEM public key');
  }
}
