import { Injectable } from '@nestjs/common';
import type { Client, Realm } from '@prisma/client';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import { verifyClientSignature } from '../client-auth/client-assertion.js';
import { CLIENT_ASSERTION_ALGORITHMS } from '../client-auth/client-jwks.js';
import { ClientJwksService } from '../client-auth/client-jwks.service.js';
import { AuthorizationRequestError } from './oauth.service.js';

export const REQUEST_OBJECT_SIGNING_ALGORITHMS = CLIENT_ASSERTION_ALGORITHMS;
const MAX_REQUEST_OBJECT_LENGTH = 16 * 1024;
const MAX_LIFETIME_SECONDS = 60 * 60;

const JWT_CLAIMS = new Set(['iss', 'sub', 'aud', 'exp', 'nbf', 'iat', 'jti']);
const NESTED_PARAMS = [
  'request',
  'request_uri',
  'client_secret',
  'client_assertion',
  'client_assertion_type',
];

function invalidObject(): AuthorizationRequestError {
  return new AuthorizationRequestError(
    'invalid_request_object',
    'Invalid signed authorization request object',
  );
}

@Injectable()
export class RequestObjectService {
  constructor(
    private readonly clients: CachedLookupsService,
    private readonly jwks: ClientJwksService,
  ) {}

  async fromAuthorizationEndpoint(
    realm: Realm,
    clientId: unknown,
    request: unknown,
  ): Promise<Record<string, string>> {
    if (typeof clientId !== 'string' || clientId === '') throw invalidObject();
    const client = await this.clients.client(realm.id, clientId);
    if (!client?.enabled) throw invalidObject();
    return this.verify(realm, client, request);
  }

  /** RFC 9101 §6 and FAPI 2.0 Message Signing §5.3. */
  async verify(
    realm: Pick<Realm, 'name'>,
    client: Pick<Client, 'clientId' | 'jwks' | 'jwksUri'>,
    request: unknown,
  ): Promise<Record<string, string>> {
    if (
      typeof request !== 'string' ||
      request.length > MAX_REQUEST_OBJECT_LENGTH
    ) {
      throw invalidObject();
    }

    let claims: ReturnType<typeof decodeJwt>;
    try {
      const { alg, typ, kid } = decodeProtectedHeader(request);
      const mediaType =
        typeof typ === 'string'
          ? typ.toLowerCase().replace(/^application\//, '')
          : undefined;
      if (
        !(REQUEST_OBJECT_SIGNING_ALGORITHMS as readonly unknown[]).includes(
          alg,
        ) ||
        (typ !== undefined &&
          mediaType !== 'jwt' &&
          mediaType !== 'oauth-authz-req+jwt') ||
        (kid !== undefined && typeof kid !== 'string')
      ) {
        throw invalidObject();
      }
      claims = decodeJwt(request);
    } catch {
      throw invalidObject();
    }

    const issuer = `${process.env['BASE_URL'] ?? 'http://localhost:3000'}/realms/${realm.name}`;
    const aud = claims.aud;
    const now = Math.floor(Date.now() / 1000);
    const { nbf, exp } = claims;
    if (
      claims.iss !== client.clientId ||
      claims['client_id'] !== client.clientId ||
      (aud !== issuer &&
        !(
          Array.isArray(aud) &&
          aud.every((a) => typeof a === 'string') &&
          aud.includes(issuer)
        )) ||
      typeof nbf !== 'number' ||
      !Number.isFinite(nbf) ||
      nbf > now ||
      nbf < now - MAX_LIFETIME_SECONDS ||
      typeof exp !== 'number' ||
      !Number.isFinite(exp) ||
      exp <= now ||
      exp - nbf > MAX_LIFETIME_SECONDS ||
      NESTED_PARAMS.some((name) => Object.hasOwn(claims, name))
    ) {
      throw invalidObject();
    }

    try {
      await verifyClientSignature(request, this.jwks.resolverFor(client));
    } catch {
      throw invalidObject();
    }

    // RFC 9101 §6.3: the signed claims are the sole source of parameters.
    // Preserve the JSON forms used by OAuth/OIDC for these parameters.
    const params = Object.create(null) as Record<string, string>;
    for (const [name, value] of Object.entries(claims)) {
      if (JWT_CLAIMS.has(name)) continue;
      if (typeof value === 'string') {
        params[name] = value;
      } else if (
        name === 'max_age' &&
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0
      ) {
        params[name] = String(value);
      } else if (
        name === 'claims' &&
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value)
      ) {
        params[name] = JSON.stringify(value);
      } else if (
        name === 'resource' &&
        Array.isArray(value) &&
        value.every((uri) => typeof uri === 'string' && !/\s/.test(uri))
      ) {
        params[name] = value.join(' ');
      } else {
        throw invalidObject();
      }
    }
    return params;
  }
}
