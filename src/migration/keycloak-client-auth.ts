import { createHash, X509Certificate } from 'node:crypto';
import {
  clientJwksProblem,
  clientJwksUriProblem,
} from '../client-auth/client-jwks.js';
import type { KeycloakClient } from './keycloak-types.js';

/** How an imported Keycloak client authenticates. */
export interface KeycloakClientAuth {
  /** Set for a `client-jwt` client whose keys could be imported. */
  tokenEndpointAuthMethod?: 'private_key_jwt';
  jwks?: { keys: Record<string, unknown>[] };
  jwksUri?: string;
  /** The client keeps its secret (false for private_key_jwt). */
  keepSecret: boolean;
  /** For the migration report. */
  warning?: string;
}

/**
 * The public key of Keycloak's `jwt.credential.certificate` (base64 DER or
 * PEM) as a JWK. Its `kid` is what Keycloak's KeyUtils.createKeyId gives the
 * key, base64url(SHA-256(SubjectPublicKeyInfo)), which Keycloak adapters put
 * in their assertions' header.
 */
function certificateJwk(certificate: string): Record<string, unknown> {
  const pem = certificate.includes('-----BEGIN')
    ? certificate
    : `-----BEGIN CERTIFICATE-----\n${certificate.replace(/\s+/g, '')}\n-----END CERTIFICATE-----\n`;
  const publicKey = new X509Certificate(pem).publicKey;
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  return {
    ...publicKey.export({ format: 'jwk' }),
    use: 'sig',
    kid: createHash('sha256').update(spki).digest('base64url'),
  };
}

/**
 * Maps Keycloak's `clientAuthenticatorType` and its key attributes:
 *
 * - `client-jwt` ("Signed JWT") becomes private_key_jwt, with `jwks.url`
 *   when `use.jwks.url` is on, else `jwks.string` when `use.jwks.string` is
 *   on, else the key of `jwt.credential.certificate`. Without usable keys
 *   the client is imported without a method and the report says so.
 * - `client-secret-jwt` is not supported: the client is imported with its
 *   secret (client_secret_basic or client_secret_post), and reported.
 * - Anything else keeps the secret, as before.
 */
export function keycloakClientAuth(client: KeycloakClient): KeycloakClientAuth {
  if (client.publicClient) return { keepSecret: true };
  const type = client.clientAuthenticatorType;
  const attributes = client.attributes ?? {};
  const name = `Client '${client.clientId}'`;
  if (type === 'client-secret-jwt') {
    return {
      keepSecret: true,
      warning: `${name} uses client-secret-jwt, which Idenplane does not support; it was imported with its secret (client_secret_basic or client_secret_post). Switch the application to private_key_jwt or a client secret.`,
    };
  }
  if (type !== 'client-jwt') return { keepSecret: true };

  const unusable = (why: string): KeycloakClientAuth => ({
    keepSecret: false,
    warning: `${name} uses Signed JWT (client-jwt) but ${why}; it was imported without an authentication method. Register its keys (jwks or jwksUri) with tokenEndpointAuthMethod private_key_jwt.`,
  });

  const url = attributes['jwks.url'];
  if (attributes['use.jwks.url'] === 'true' && url) {
    const problem = clientJwksUriProblem(url);
    if (problem) return unusable(`its JWKS URL cannot be used (${problem})`);
    return {
      tokenEndpointAuthMethod: 'private_key_jwt',
      jwksUri: url,
      keepSecret: false,
    };
  }

  const jwksString = attributes['jwks.string'];
  if (attributes['use.jwks.string'] === 'true' && jwksString) {
    let jwks: unknown;
    try {
      jwks = JSON.parse(jwksString);
    } catch {
      return unusable('its JWKS is not valid JSON');
    }
    const problem = clientJwksProblem(jwks);
    if (problem) return unusable(`its JWKS cannot be used (${problem})`);
    return {
      tokenEndpointAuthMethod: 'private_key_jwt',
      jwks: jwks as { keys: Record<string, unknown>[] },
      keepSecret: false,
    };
  }

  const certificate = attributes['jwt.credential.certificate'];
  if (certificate) {
    let jwk: Record<string, unknown>;
    try {
      jwk = certificateJwk(certificate);
    } catch {
      return unusable('its certificate cannot be read');
    }
    const jwks = { keys: [jwk] };
    const problem = clientJwksProblem(jwks);
    if (problem)
      return unusable(`its certificate key cannot be used (${problem})`);
    return {
      tokenEndpointAuthMethod: 'private_key_jwt',
      jwks,
      keepSecret: false,
    };
  }
  return unusable('the export has no JWKS URL, JWKS or certificate for it');
}
