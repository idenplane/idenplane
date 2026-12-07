import {
  Controller,
  Post,
  Body,
  Req,
  Res,
  UseGuards,
  HttpCode,
  HttpStatus,
  HttpException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiConsumes,
  ApiBody,
  ApiResponse,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { Realm } from '@prisma/client';
import { AuthService, type TokenRequestContext } from './auth.service.js';
import { OAuthTokenError } from './oauth-token-error.js';
import { TokenRequestDto } from './dto/token-request.dto.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { RateLimitGuard, RateLimitBy } from '../rate-limit/rate-limit.guard.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { ClientCertificateSource } from '../mtls/client-certificate.source.js';
import { DpopService } from '../dpop/dpop.service.js';
import {
  DPOP_HEADER,
  DPOP_NONCE_HEADER,
  DpopProofError,
  type VerifiedDpopProof,
} from '../dpop/dpop-proof.js';

/**
 * RFC 9745 `Deprecation` value for the password grant: a Structured Field
 * Date (`@` + Unix seconds). The grant was deprecated, following OAuth 2.1,
 * in 0.2.0, released 2026-03-26 (00:00:00 UTC). No removal release is set,
 * so no `Sunset` (RFC 8594) is sent.
 */
export const PASSWORD_GRANT_DEPRECATION = '@1774483200';

/** RFC 9745 §3: where the deprecation and the migration path are explained. */
export const PASSWORD_GRANT_DEPRECATION_LINK =
  '<https://docs.idenplane.com/guides/authentication#password-grant-deprecated>; rel="deprecation"; type="text/html"';

@ApiTags('Authentication')
@Controller('realms/:realmName/protocol/openid-connect')
@UseGuards(RealmGuard)
@Public()
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly clientCertificates: ClientCertificateSource,
    private readonly dpop: DpopService,
  ) {}

  @Post('token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Token endpoint (password, client_credentials, refresh_token, authorization_code, device_code, api-key)',
  })
  @ApiResponse({ status: 200, description: 'Token issued successfully' })
  @ApiResponse({
    status: 400,
    description: 'Invalid request or unsupported grant type',
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid client credentials or user credentials',
  })
  @ApiConsumes('application/x-www-form-urlencoded', 'application/json')
  @ApiBody({ type: TokenRequestDto })
  @SkipThrottle()
  @UseGuards(RateLimitGuard)
  @RateLimitBy('ip', 'client')
  async token(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');

    if (body['grant_type'] === 'password') {
      res.set('Deprecation', PASSWORD_GRANT_DEPRECATION);
      res.set('Link', PASSWORD_GRANT_DEPRECATION_LINK);
    }

    // RFC 9449 §8: where the realm requires server nonces, every answer
    // carries a fresh one for the client's next proof.
    if (realm.dpopNonceRequired) {
      res.set(DPOP_NONCE_HEADER, this.dpop.issueNonce(realm));
    }

    try {
      const ctx: TokenRequestContext = {
        authorization: req.headers['authorization'],
        clientCert: this.clientCertificates.fromRequest(req),
      };
      const proof = req.headers[DPOP_HEADER];
      if (proof !== undefined) {
        ctx.dpop = await this.verifyDpopProof(realm, req, proof);
      }
      return await this.authService.handleTokenRequest(
        realm,
        body,
        resolveClientIp(req),
        req.headers['user-agent'],
        ctx,
      );
    } catch (err) {
      // RFC 6749 §5.2: serialize token-endpoint errors as
      // `{ error: <code>, error_description? }` with the appropriate status.
      if (err instanceof OAuthTokenError) {
        if (err.code === 'invalid_client') {
          // RFC 6749 §5.2: a 401 for failed client authentication must include
          // a WWW-Authenticate header advertising the auth scheme.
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
      // RFC 9449 §5 and §8: a refused proof is 400 `invalid_dpop_proof`, or
      // `use_dpop_nonce` when it lacks the server's current nonce (which
      // the DPoP-Nonce header set above carries).
      if (err instanceof DpopProofError) {
        res.status(HttpStatus.BAD_REQUEST).json({
          error: err.code,
          error_description: err.message,
        });
        return;
      }
      // Other HttpExceptions whose body already carries an `error` field — e.g.
      // the `mfa_required` challenge response — are passed through verbatim so
      // they keep their extra fields (such as `mfa_token`).
      if (err instanceof HttpException) {
        const responseBody = err.getResponse();
        if (
          typeof responseBody === 'object' &&
          responseBody !== null &&
          'error' in responseBody
        ) {
          res.status(err.getStatus()).json(responseBody);
          return;
        }
      }
      // Anything else is genuinely unexpected — let the global filter handle it.
      throw err;
    }
  }

  /**
   * The token request's DPoP proof (RFC 9449 §4.3), checked for this
   * endpoint. Throws DpopProofError. A request without a proof is not
   * asked for one here, even where the realm requires nonces (§8 applies
   * to clients that send proofs): requiring proofs is the client's setting
   * (requireDpopBoundTokens), which AuthService enforces.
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
        path: DpopService.protocolPath(realm, 'token'),
        requireNonce: realm.dpopNonceRequired === true,
      },
    );
  }

  /**
   * Text a code for an `mfa_required` challenge. Answer it with the mfa_otp
   * grant and `mfa_method=sms`.
   */
  @Post('mfa/sms')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send an SMS code for an MFA challenge (mfa_token)',
  })
  @ApiResponse({ status: 200, description: 'Code sent' })
  @ApiResponse({
    status: 400,
    description: 'Invalid mfa_token, or SMS not available for the user',
  })
  @ApiResponse({ status: 429, description: 'Too many codes requested' })
  @SkipThrottle()
  @UseGuards(RateLimitGuard)
  @RateLimitBy('ip', 'client')
  async mfaSms(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.set('Cache-Control', 'no-store');
    try {
      return await this.authService.sendMfaSms(
        realm,
        body,
        resolveClientIp(req),
        {
          authorization: req.headers['authorization'],
          clientCert: this.clientCertificates.fromRequest(req),
        },
      );
    } catch (err) {
      if (err instanceof OAuthTokenError) {
        res.status(err.httpStatus).json({
          error: err.code,
          ...(err.description ? { error_description: err.description } : {}),
        });
        return;
      }
      throw err;
    }
  }

  /**
   * Email a code for an `mfa_required` challenge to a user who turned
   * email codes on. Answer it with the mfa_otp grant and `mfa_method=email`.
   */
  @Post('mfa/email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Email a code for an MFA challenge (mfa_token)',
  })
  @ApiResponse({ status: 200, description: 'Code sent' })
  @ApiResponse({
    status: 400,
    description: 'Invalid mfa_token, or email codes not available for the user',
  })
  @ApiResponse({ status: 429, description: 'Too many codes requested' })
  @SkipThrottle()
  @UseGuards(RateLimitGuard)
  @RateLimitBy('ip', 'client')
  async mfaEmail(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.set('Cache-Control', 'no-store');
    try {
      return await this.authService.sendMfaEmail(
        realm,
        body,
        resolveClientIp(req),
        {
          authorization: req.headers['authorization'],
          clientCert: this.clientCertificates.fromRequest(req),
        },
      );
    } catch (err) {
      if (err instanceof OAuthTokenError) {
        res.status(err.httpStatus).json({
          error: err.code,
          ...(err.description ? { error_description: err.description } : {}),
        });
        return;
      }
      throw err;
    }
  }
}
