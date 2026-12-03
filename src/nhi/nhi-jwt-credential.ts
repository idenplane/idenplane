import { createPublicKey } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  CLIENT_ASSERTION_ALGORITHMS,
  clientJwksProblem,
  clientJwksUriProblem,
} from '../client-auth/client-jwks.js';

/** The key fields of a JWT credential, as a create request sends them. */
export interface JwtCredentialKeyInput {
  jwks?: unknown;
  jwksUri?: string;
  publicKeyPem?: string;
  jwtSigningAlgorithm?: string;
}

const KEY_FIELDS = ['jwks', 'jwksUri', 'publicKeyPem'] as const;

/**
 * The public keys of a JWT credential, as stored: an inline JWK Set (from
 * `jwks`, or `publicKeyPem` converted to one) or a `jwksUri`. Exactly one of
 * the three must be given, and they follow the rules of a private_key_jwt
 * client's keys: RSA (2048 bits or more) or P-256 public keys, signing with
 * RS256, PS256 or ES256; an https `jwksUri`, fetched through the SSRF-safe
 * client when an assertion is checked. Throws 400 otherwise.
 */
export function jwtCredentialKeys(dto: JwtCredentialKeyInput): {
  jwks?: Prisma.InputJsonValue;
  jwksUri?: string;
} {
  const given = KEY_FIELDS.filter((field) => dto[field] !== undefined);
  if (given.length !== 1) {
    throw new BadRequestException(
      'A JWT credential needs exactly one of jwks, jwksUri and publicKeyPem: the public keys its assertions are signed with',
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

/** Refuses the JWT key fields on a credential of another type. */
export function assertNoJwtKeys(dto: JwtCredentialKeyInput): void {
  const given = KEY_FIELDS.filter((field) => dto[field] !== undefined);
  if (given.length > 0) {
    throw new BadRequestException(
      `${given.join(', ')} ${given.length === 1 ? 'is' : 'are'} only for JWT credentials`,
    );
  }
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
