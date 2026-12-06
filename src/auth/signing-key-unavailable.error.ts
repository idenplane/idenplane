import { HttpStatus } from '@nestjs/common';
import { OAuthTokenError } from './oauth-token-error.js';

/**
 * A token cannot be signed: the algorithm the client (or the realm default)
 * chose has no active key. Idenplane never signs with another algorithm
 * instead: a client that registered ES256 or EdDSA (FAPI 2.0 Security
 * Profile §5.4 allows no RS256) would get a token it did not ask for. The
 * admin API refuses to remove the last key of an algorithm in use, so this
 * only happens in a broken state, such as a key deleted in the database.
 *
 * At the token endpoint it is RFC 6749 §5.2 `server_error` with status 500;
 * its description names no realm or client and is safe to show.
 */
export class SigningKeyUnavailableError extends OAuthTokenError {
  readonly exposeMessage = true;

  constructor(readonly algorithm: string) {
    super(
      'server_error',
      `No active ${algorithm} signing key is available to sign the token`,
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
    this.name = 'SigningKeyUnavailableError';
  }
}
