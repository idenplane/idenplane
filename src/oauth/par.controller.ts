import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { Client, Realm } from '@prisma/client';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { RateLimitGuard, RateLimitBy } from '../rate-limit/rate-limit.guard.js';
import { ClientAuthenticator } from '../client-auth/client-authenticator.js';
import { ClientCertificateSource } from '../mtls/client-certificate.source.js';
import { OAuthTokenError } from '../auth/oauth-token-error.js';
import { DpopService } from '../dpop/dpop.service.js';
import {
  DPOP_HEADER,
  DPOP_NONCE_HEADER,
  DpopProofError,
  type VerifiedDpopProof,
} from '../dpop/dpop-proof.js';
import type { AuthorizeParams } from '../authn-core/oauth-params.js';
import { AuthorizationRequestError, OAuthService } from './oauth.service.js';
import { PushedAuthorizationService } from './par.service.js';
import { RequestObjectService } from './request-object.service.js';
import { promptProblem, stringParams } from './oauth.controller.js';

/** The client authentication parameters, which are not part of the request. */
const CLIENT_AUTH_PARAMS = new Set([
  'client_secret',
  'client_assertion',
  'client_assertion_type',
]);

/**
 * The pushed authorization request endpoint (RFC 9126), at the path
 * Keycloak uses so its clients and libraries find it. Also served on the
 * mTLS listener (RFC 8705 §5 alias).
 *
 * The client authenticates exactly as at the token endpoint, with the
 * method it is registered for; a public client sends its client_id and
 * must use PKCE (RFC 9126 §2). The parameters are checked exactly as the
 * authorization endpoint checks them, and an error is the RFC 6749 §5.2
 * JSON the token endpoint answers with (RFC 9126 §2.3).
 *
 * A `DPoP` proof sent with the request (RFC 9449 §10.1) is checked as at
 * the token endpoint and binds the code to its key, as `dpop_jkt` does; a
 * request with both must name the same key.
 */
@ApiTags('OAuth')
@Controller('realms/:realmName/protocol/openid-connect')
@UseGuards(RealmGuard)
@Public()
export class PushedAuthorizationController {
  constructor(
    private readonly oauthService: OAuthService,
    private readonly par: PushedAuthorizationService,
    private readonly clientAuthenticator: ClientAuthenticator,
    private readonly clientCertificates: ClientCertificateSource,
    private readonly dpop: DpopService,
    private readonly requestObjects: RequestObjectService,
  ) {}

  @Post('ext/par/request')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Pushed authorization request endpoint (RFC 9126)',
    description:
      'Takes the parameters of an authorization request, authenticated like a token request, and returns a request_uri to send to the authorization endpoint with client_id instead of them. The request_uri is used once and expires after expires_in seconds.',
  })
  @ApiConsumes('application/x-www-form-urlencoded')
  @ApiResponse({
    status: 201,
    description: '{ request_uri, expires_in }',
  })
  @ApiResponse({
    status: 400,
    description:
      'invalid_request, unauthorized_client, unsupported_response_type, invalid_scope, invalid_target, invalid_request_object, invalid_dpop_proof or use_dpop_nonce',
  })
  @ApiResponse({ status: 401, description: 'invalid_client' })
  @SkipThrottle()
  @UseGuards(RateLimitGuard)
  @RateLimitBy('ip', 'client')
  async push(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    // RFC 9449 §8: where the realm requires server nonces, every answer
    // carries a fresh one for the client's next proof, as at the token
    // endpoint.
    if (realm.dpopNonceRequired) {
      res.set(DPOP_NONCE_HEADER, this.dpop.issueNonce(realm));
    }
    try {
      return await this.pushRequest(realm, body ?? {}, req);
    } catch (err) {
      // RFC 9449 §5 and §8: a refused proof is 400 `invalid_dpop_proof`, or
      // `use_dpop_nonce` when it lacks the server's current nonce.
      if (err instanceof DpopProofError) {
        res.status(HttpStatus.BAD_REQUEST).json({
          error: err.code,
          error_description: err.message,
        });
        return;
      }
      if (err instanceof OAuthTokenError) {
        if (err.code === 'invalid_client' && usedBasicAuth(req)) {
          // RFC 6749 §5.2: the challenge answers a client that sent its
          // credentials in the Authorization header; a client that sent them
          // in the body (or a signed assertion) gets no Basic challenge.
          res.set(
            'WWW-Authenticate',
            `Basic realm="${realm.name}", error="invalid_client"`,
          );
        }
        if (err.retryAfterSeconds !== undefined) {
          res.set('Retry-After', String(err.retryAfterSeconds));
        }
        if (err.headers) res.set(err.headers);
        res.status(err.httpStatus).json({
          error: err.code,
          ...(err.description ? { error_description: err.description } : {}),
        });
        return;
      }
      if (err instanceof AuthorizationRequestError) {
        res.status(HttpStatus.BAD_REQUEST).json({
          error: err.oauthError,
          error_description: err.message,
        });
        return;
      }
      throw err;
    }
  }

  private async pushRequest(
    realm: Realm,
    body: Record<string, unknown>,
    req: Request,
  ): Promise<{ request_uri: string; expires_in: number }> {
    // RFC 9449 §10.1: a proof is checked as at the token endpoint, before
    // the client is authenticated.
    const proofHeader = req.headers[DPOP_HEADER];
    const proof =
      proofHeader === undefined
        ? null
        : await this.verifyDpopProof(realm, req, proofHeader);

    const auth = await this.clientAuthenticator.authenticate({
      realm,
      body,
      authorization: req.headers['authorization'],
      clientCert: this.clientCertificates.fromRequest(req),
      // A client that may not use the authorization code grant has nothing
      // to push, whatever its credentials.
      beforeCredentialCheck: (client: Client) => {
        if (!client.grantTypes.includes('authorization_code')) {
          throw new OAuthTokenError(
            'unauthorized_client',
            'Client does not support authorization_code grant',
          );
        }
      },
    });

    // RFC 9126 §2.1: request_uri must not be pushed.
    if (body['request_uri'] !== undefined) {
      throw new OAuthTokenError(
        'invalid_request',
        'request_uri must not be sent to the pushed authorization request endpoint',
      );
    }
    const signed = body['request'] !== undefined;
    if (!signed && auth.client.requireSignedRequestObject) {
      throw new OAuthTokenError(
        'invalid_request',
        'A signed authorization request object is required for this client',
      );
    }

    let params: Record<string, string>;
    if (signed) {
      if (
        body['client_id'] !== undefined &&
        body['client_id'] !== auth.clientId
      ) {
        throw new OAuthTokenError(
          'invalid_request',
          'client_id does not match the authenticated client',
        );
      }
      params = await this.requestObjects.verify(
        realm,
        auth.client,
        body['request'],
      );
    } else {
      params = stringParams(body);
      for (const key of CLIENT_AUTH_PARAMS) delete params[key];
      // Basic credentials or an assertion can identify the client.
      params['client_id'] = auth.clientId;
    }

    // RFC 9449 §10.1: the proof's key binds the code as if its thumbprint
    // had been sent as dpop_jkt. Both sent: they must be the same key.
    if (proof) {
      const pushedJkt = params['dpop_jkt'];
      if (
        pushedJkt !== undefined &&
        pushedJkt !== '' &&
        pushedJkt !== proof.jkt
      ) {
        throw new OAuthTokenError(
          'invalid_dpop_proof',
          'dpop_jkt does not match the key of the DPoP proof',
        );
      }
      params['dpop_jkt'] = proof.jkt;
    }

    // What the authorization endpoint checks before anyone signs in.
    const client = await this.oauthService.validateAuthRequest(
      realm,
      params as unknown as AuthorizeParams,
    );
    const badPrompt = promptProblem(params['prompt']);
    if (badPrompt) throw new OAuthTokenError('invalid_request', badPrompt);
    const targets = await this.oauthService.checkTargets(realm, client, params);
    if (targets.error !== undefined) {
      throw new OAuthTokenError(targets.error, targets.description);
    }

    return this.par.push(realm, auth.clientId, params, signed);
  }

  /**
   * The request's DPoP proof (RFC 9449 §4.3), checked for this endpoint
   * (`htu` is the PAR endpoint, under BASE_URL or MTLS_BASE_URL), with the
   * realm's nonce requirement. Throws DpopProofError.
   */
  private verifyDpopProof(
    realm: Realm,
    req: Request,
    proof: string | string[],
  ): Promise<VerifiedDpopProof> {
    return this.dpop.verify(
      realm,
      { proof, method: req.method },
      {
        path: DpopService.protocolPath(realm, 'ext/par/request'),
        requireNonce: realm.dpopNonceRequired === true,
      },
    );
  }
}

/** Whether the request carries HTTP Basic credentials. */
function usedBasicAuth(req: Request): boolean {
  const header = req.headers?.authorization;
  return typeof header === 'string' && /^basic\s/i.test(header);
}
