import { HttpException, HttpStatus } from '@nestjs/common';
import {
  DPOP_SIGNING_ALGORITHMS,
  DPOP_TOKEN_TYPE,
  DpopProofError,
} from './dpop-proof.js';

/** Why a resource request with a DPoP-bound token, or a DPoP proof, was refused. */
const DESCRIPTIONS = {
  bound_as_bearer:
    'The access token is DPoP-bound; send it with the DPoP authorization scheme and a DPoP proof',
  not_bound: 'The access token is not DPoP-bound; send it as a Bearer token',
  key_mismatch: 'The DPoP proof is signed with a key the token is not bound to',
} as const;

export type DpopTokenFailure = keyof typeof DESCRIPTIONS;

/** The `algs` parameter of a DPoP challenge (§7.1). */
const ALGS = DPOP_SIGNING_ALGORITHMS.join(' ');

/**
 * The `WWW-Authenticate` value of a refused DPoP request (RFC 9449 §7.1):
 * the DPoP scheme, the error and the algorithms proofs may use. Built from
 * constants only.
 */
export function dpopChallenge(error: string, description: string): string {
  return `${DPOP_TOKEN_TYPE} error="${error}", error_description="${description}", algs="${ALGS}"`;
}

/**
 * A resource request refused for its DPoP binding: 401 with a `DPoP`
 * challenge. `invalid_token` for a token used with the wrong scheme
 * (§7.2: a DPoP-bound token is never accepted as a bearer token),
 * `invalid_dpop_proof` for a missing or invalid proof. The global exception
 * filter writes {@link wwwAuthenticate}.
 */
export class DpopTokenError extends HttpException {
  readonly wwwAuthenticate: string;

  constructor(
    readonly error: 'invalid_token' | 'invalid_dpop_proof',
    readonly description: string,
  ) {
    super({ error, error_description: description }, HttpStatus.UNAUTHORIZED);
    this.wwwAuthenticate = dpopChallenge(error, description);
  }

  static of(reason: DpopTokenFailure): DpopTokenError {
    return new DpopTokenError(
      reason === 'key_mismatch' ? 'invalid_dpop_proof' : 'invalid_token',
      DESCRIPTIONS[reason],
    );
  }

  /** A refused proof at a resource endpoint. */
  static fromProof(err: DpopProofError): DpopTokenError {
    return new DpopTokenError('invalid_dpop_proof', err.message);
  }
}
