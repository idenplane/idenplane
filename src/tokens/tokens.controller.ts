import {
  Controller,
  Post,
  Get,
  Body,
  Query,
  Req,
  Res,
  UseGuards,
  HttpCode,
  HttpStatus,
  Logger,
  UnauthorizedException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags, ApiOperation, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import type { Realm } from '@prisma/client';
import { TokensService } from './tokens.service.js';
import { SamlBrokerLogoutService } from '../broker/saml/saml-broker-logout.service.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import {
  ClientAuthenticator,
  ClientAuthError,
  type AuthenticatedClient,
  type ClientAuthFailure,
} from '../client-auth/client-authenticator.js';
import { ClientCertificateSource } from '../mtls/client-certificate.source.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';
import { RateLimitGuard, RateLimitBy } from '../rate-limit/rate-limit.guard.js';
import { nhiIdentityIdOfSubject } from '../nhi/nhi-token-grants.js';
import { serviceAccountIdOfSubject } from '../service-accounts/api-key-access.js';
import { OAuthTokenError } from '../auth/oauth-token-error.js';
import { DPOP_HEADER } from '../dpop/dpop-proof.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import { serverText } from '../theme/server-messages.js';

const LOGOUT_REDIRECT_DESCRIPTION =
  'Redirect to the registered post_logout_redirect_uri or, if refused, to the realm sign-in page with error=msgLogoutReturnFailed';

/**
 * The `error_description` introspection and revocation have always sent for
 * each client authentication failure; the token endpoint words them
 * differently. Failures not listed keep the authenticator's wording.
 */
const CLIENT_AUTH_DESCRIPTIONS: Partial<Record<ClientAuthFailure, string>> = {
  missing_client_id:
    'Client authentication is required. Provide client_id/client_secret or use HTTP Basic.',
  unknown_client: 'Invalid client_id or client is disabled.',
  missing_secret: 'client_secret is required for confidential clients.',
  no_secret_configured: 'Client has no secret configured.',
  invalid_secret: 'Invalid client credentials.',
};

/**
 * The access token of a UserInfo request and how it was sent:
 * `Authorization: Bearer` or `Authorization: DPoP` (RFC 9449 §7.1; schemes
 * in any case, RFC 7235), or the form parameter (Bearer, RFC 6750 §2.2),
 * but not both.
 */
function accessTokenOf(
  req: Request,
  formToken: string | undefined,
): { token: string; scheme: 'Bearer' | 'DPoP' } {
  const header = req.headers['authorization'];
  const scheme = header && /^dpop /i.test(header) ? 'DPoP' : 'Bearer';
  const fromHeader =
    header && /^(bearer|dpop) /i.test(header)
      ? header.slice(header.indexOf(' ') + 1).trim()
      : undefined;
  if (fromHeader && formToken) {
    throw new BadRequestException({
      error: 'invalid_request',
      error_description: 'Send the access token in one place only',
    });
  }
  const token = fromHeader || formToken;
  if (!token) {
    const error = new OAuthTokenError(
      'invalid_token',
      'Missing Bearer token',
      HttpStatus.UNAUTHORIZED,
    );
    error.wwwAuthenticate = 'Bearer';
    throw error;
  }
  return { token, scheme: fromHeader ? scheme : 'Bearer' };
}

/**
 * Rethrows a failed client authentication as introspection and revocation
 * always answered it: `invalid_client` as an UnauthorizedException with their
 * own wording. Anything else (`invalid_request`) is rethrown as is.
 */
function withTokensEndpointWording(err: unknown): never {
  if (err instanceof ClientAuthError && err.code === 'invalid_client') {
    throw new UnauthorizedException({
      error: 'invalid_client',
      error_description:
        CLIENT_AUTH_DESCRIPTIONS[err.reason] ?? err.description,
    });
  }
  throw err;
}

/** The string values of a token's `aud` claim. */
function audienceList(aud: unknown): string[] {
  const values = Array.isArray(aud) ? aud : [aud];
  return values.filter((a): a is string => typeof a === 'string');
}

/**
 * Whether a token's `azp` or `aud` value is the subject of an NHI identity
 * (`nhi:<id>`) or a service account (`service-account:<id>`) rather than a
 * client: those tokens have no OAuth client of their own, and a client whose
 * client_id happens to be spelled the same is not theirs.
 */
function isNonClientSubject(value: string): boolean {
  return (
    nhiIdentityIdOfSubject(value) !== null ||
    serviceAccountIdOfSubject(value) !== null
  );
}

/**
 * Whether the authenticated `caller` may see an active token's details
 * (RFC 7662 §4: the server decides which clients may introspect which
 * tokens):
 *
 * - the client the token was issued to: its `azp` or, for a token without
 *   one, its `aud`;
 * - a resource server the token is meant for: a client whose client_id or
 *   resource identifier is in the token's `aud` (an audience mapper or an
 *   RFC 8707 `resource` put it there). This one must authenticate with a
 *   credential (a secret or a certificate), not a bare client_id, since it
 *   is not the token's own client.
 *
 * A token an NHI identity got with an API_KEY or JWT credential, or a
 * service account with an API key (`azp` `nhi:<id>` or
 * `service-account:<id>`), has no client of its own: only a resource server
 * it names in `aud` (the token request's RFC 8707 `resource`) may
 * introspect it. A client whose client_id is spelled like such a subject
 * is never taken for one.
 */
export function mayIntrospect(
  token: Record<string, unknown>,
  caller: Pick<AuthenticatedClient, 'clientId' | 'method'> & {
    client: Pick<AuthenticatedClient['client'], 'resourceIdentifier'>;
  },
): boolean {
  const azp = typeof token['azp'] === 'string' ? token['azp'] : undefined;
  const aud = audienceList(token['aud']);
  const issuedTo = azp ? [azp] : aud;
  if (issuedTo.length === 0) return true;
  if (
    !isNonClientSubject(caller.clientId) &&
    issuedTo.includes(caller.clientId)
  ) {
    return true;
  }

  if (caller.method === 'none') return false;
  const names = [caller.clientId, caller.client.resourceIdentifier].filter(
    (n): n is string => !!n,
  );
  return aud.some((a) => !isNonClientSubject(a) && names.includes(a));
}

@ApiTags('Tokens')
@Controller('realms/:realmName/protocol/openid-connect')
@SkipThrottle()
@UseGuards(RealmGuard, RateLimitGuard)
@RateLimitBy('ip', 'client')
@Public()
export class TokensController {
  private readonly logger = new Logger(TokensController.name);

  constructor(
    private readonly tokensService: TokensService,
    private readonly clientAuthenticator: ClientAuthenticator,
    private readonly clientCertificates: ClientCertificateSource,
    private readonly themeRender: ThemeRenderService,
    @Optional() private readonly samlBrokerLogout?: SamlBrokerLogoutService,
  ) {}

  @Post('token/introspect')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Token introspection (RFC 7662)' })
  @ApiResponse({
    status: 200,
    description: 'Token introspection result (active true/false)',
  })
  @ApiResponse({
    status: 400,
    description: 'Bad request — missing token parameter',
  })
  @ApiResponse({
    status: 401,
    description: 'invalid_client — client authentication failed',
  })
  async introspect(
    @CurrentRealm() realm: Realm,
    @Body() body: { token: string; client_id?: string; client_secret?: string },
    @Req() req: Request,
  ) {
    // RFC 7662 §2.1 / RFC 7009 §2.1: the same client authentication as the
    // token endpoint; a public client sends only its client_id.
    const caller = await this.clientAuthenticator
      .authenticate({
        realm,
        body,
        authorization: req.headers['authorization'],
        clientCert: this.clientCertificates.fromRequest(req),
      })
      .catch(withTokensEndpointWording);
    if (typeof body.token !== 'string' || body.token.trim() === '') {
      throw new OAuthTokenError('invalid_request', 'token is required');
    }
    const result = await this.tokensService.introspect(realm, body.token);

    if (result.active && !mayIntrospect(result, caller)) {
      // Neither issued to this client nor meant for it: inactive, so that
      // one client cannot probe tokens issued to another.
      const audience = audienceList(result.aud);
      const matchesAudience = audience.some(
        (name) =>
          name === caller.clientId || name === caller.client.resourceIdentifier,
      );
      if (!matchesAudience) {
        this.logger.debug(
          `Introspection audience mismatch for client ${JSON.stringify(caller.clientId)} in realm ${realm.name}: token audience ${JSON.stringify(audience)}`,
        );
      }
      return { active: false };
    }

    return result;
  }

  @Post('revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Token revocation (RFC 7009)' })
  @ApiResponse({
    status: 200,
    description: 'Token successfully revoked (or was already invalid)',
  })
  @ApiResponse({
    status: 400,
    description: 'Bad request — missing token parameter',
  })
  @ApiResponse({
    status: 401,
    description: 'invalid_client — client authentication failed',
  })
  async revoke(
    @CurrentRealm() realm: Realm,
    @Body()
    body: {
      token: string;
      token_type_hint?: string;
      client_id?: string;
      client_secret?: string;
    },
    @Req() req: Request,
  ) {
    if (typeof body.token !== 'string' || body.token.trim() === '') {
      throw new OAuthTokenError('invalid_request', 'token is required');
    }
    // RFC 7662 §2.1 / RFC 7009 §2.1: the same client authentication as the
    // token endpoint; a public client sends only its client_id.
    const { clientId: callerClientId } = await this.clientAuthenticator
      .authenticate({
        realm,
        body,
        authorization: req.headers['authorization'],
        clientCert: this.clientCertificates.fromRequest(req),
      })
      .catch(withTokensEndpointWording);
    await this.tokensService.assertTokenBelongsToClient(
      realm,
      body.token,
      callerClientId,
      body.token_type_hint,
    );
    return this.tokensService.revoke(realm, body.token, body.token_type_hint);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'End session / logout (POST)' })
  @ApiResponse({
    status: 200,
    description: 'Signed-out page for a browser navigation',
  })
  @ApiResponse({ status: 204, description: 'Session ended successfully' })
  @ApiResponse({ status: 302, description: LOGOUT_REDIRECT_DESCRIPTION })
  @ApiResponse({ status: 400, description: 'Invalid logout form fields' })
  @ApiResponse({
    status: 401,
    description: 'Invalid refresh token',
  })
  async logout(
    @CurrentRealm() realm: Realm,
    @Body()
    body: {
      refresh_token?: string;
      id_token_hint?: string;
      post_logout_redirect_uri?: string;
      state?: string;
      client_id?: string;
    } = {},
    @Req() req: Request,
    @Res() res: Response,
  ) {
    for (const [name, value] of [
      ['refresh_token', body?.refresh_token],
      ['id_token_hint', body?.id_token_hint],
      ['post_logout_redirect_uri', body?.post_logout_redirect_uri],
      ['client_id', body?.client_id],
      ['state', body?.state],
    ]) {
      if (value !== undefined && typeof value !== 'string') {
        throw new OAuthTokenError(
          'invalid_request',
          `${name} must be sent once as a string`,
        );
      }
    }
    if (
      !body?.refresh_token &&
      (body?.id_token_hint || body?.post_logout_redirect_uri || body?.client_id)
    ) {
      return this.logoutGet(
        realm,
        body.id_token_hint,
        body.post_logout_redirect_uri,
        body.state,
        req,
        res,
        body.client_id,
      );
    }
    await this.tokensService.logout(
      realm,
      resolveClientIp(req),
      body?.refresh_token,
      body?.client_id,
    );
    res.status(HttpStatus.NO_CONTENT).send();
  }

  @Get('logout')
  @ApiOperation({ summary: 'RP-Initiated Logout (GET, OIDC spec)' })
  @ApiQuery({
    name: 'client_id',
    required: false,
    type: String,
    description:
      'Client used to validate the redirect URI if id_token_hint is absent or unverifiable. Must match the client in a verified hint.',
  })
  @ApiResponse({
    status: 200,
    description: 'Signed-out page for a browser navigation',
  })
  @ApiResponse({
    status: 204,
    description: 'Session ended; no post_logout_redirect_uri provided',
  })
  @ApiResponse({ status: 302, description: LOGOUT_REDIRECT_DESCRIPTION })
  @ApiResponse({ status: 400, description: 'Malformed logout query' })
  async logoutGet(
    @CurrentRealm() realm: Realm,
    @Query('id_token_hint') idTokenHint: string | undefined,
    @Query('post_logout_redirect_uri')
    postLogoutRedirectUri: string | undefined,
    @Query('state') state: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
    @Query('client_id') clientId?: string,
  ) {
    const ip = resolveClientIp(req);
    if (postLogoutRedirectUri) {
      // Validate post_logout_redirect_uri against the client's registered URIs
      // *before* any teardown so the endpoint can't be abused as an open
      // redirector. On failure, send the user to the hosted login page with
      // a message it can translate.
      try {
        await this.tokensService.validatePostLogoutRedirectUri(
          realm,
          postLogoutRedirectUri,
          idTokenHint,
          clientId,
        );
      } catch {
        await this.tokensService
          .logoutByIdToken(realm, ip, idTokenHint, {
            clientId,
            rejectedRedirectUri: postLogoutRedirectUri,
          })
          .catch(() => undefined);
        await this.clearBrowserSsoSession(realm, req, res);
        return res.redirect(
          `/realms/${realm.name}/login?error=msgLogoutReturnFailed`,
        );
      }
    }

    await this.tokensService.logoutByIdToken(realm, ip, idTokenHint, {
      clientId,
    });
    // The SAML identity provider the SSO session came from, if it has
    // Single Logout: read before the session ends, told after.
    const upstream = await this.samlBrokerLogout?.upstreamOf(
      realm,
      (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE],
    );
    await this.clearBrowserSsoSession(realm, req, res);

    let redirectTo: string | null = null;
    if (postLogoutRedirectUri) {
      const redirectUrl = new URL(postLogoutRedirectUri);
      if (state) {
        redirectUrl.searchParams.set('state', state);
      }
      redirectTo = redirectUrl.toString();
    }
    if (
      upstream &&
      (await this.samlBrokerLogout?.startLogout(
        realm,
        upstream,
        redirectTo ?? `/realms/${realm.name}/login?signedOut=1`,
        res,
      ))
    ) {
      return;
    }
    if (redirectTo) {
      return res.redirect(redirectTo);
    }

    // An API client's Accept header can include HTML, so only a document
    // navigation (Fetch Metadata, sent by every current browser) gets the
    // page. Anything else, including older browsers, keeps the empty 204.
    res.vary('Accept, Sec-Fetch-Mode');
    const isNavigation = req.headers['sec-fetch-mode'] === 'navigate';
    if (isNavigation && req.accepts('html')) {
      res.status(HttpStatus.OK);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      this.themeRender.render(
        res,
        realm,
        'login',
        'signed-out',
        { pageTitle: serverText('pageTitleSignedOut') },
        req,
        { hideLanguageSwitcher: true },
      );
      return;
    }
    res.status(HttpStatus.NO_CONTENT).send();
  }

  /**
   * Invalidate the browser SSO (login) session and clear the IDENPLANE_SESSION
   * cookie (matching the path it was set with) so RP-initiated logout actually
   * ends the IdP session — otherwise /authorize silently re-authenticates from
   * the surviving cookie on the next sign-in.
   */
  private async clearBrowserSsoSession(
    realm: Realm,
    req: Request,
    res: Response,
  ): Promise<void> {
    const ssoToken = (req.cookies as Record<string, string> | undefined)?.[
      SESSION_COOKIE
    ];
    if (ssoToken) {
      await this.tokensService.invalidateLoginSession(ssoToken);
    }
    res.clearCookie(SESSION_COOKIE, {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: `/realms/${realm.name}`,
    });
  }

  @Get('userinfo')
  @ApiOperation({ summary: 'Get user info from access token' })
  @ApiResponse({
    status: 200,
    description: 'User claims from the access token',
  })
  @ApiResponse({
    status: 401,
    description: 'invalid_token — missing or invalid Bearer token',
  })
  userinfo(@CurrentRealm() realm: Realm, @Req() req: Request) {
    const { token, scheme } = accessTokenOf(req, undefined);
    return this.tokensService.userinfo(
      realm,
      token,
      this.presentedCertificate(req),
      this.dpopRequest(req, scheme),
    );
  }

  /** How the token was sent, and the request's DPoP proof (RFC 9449 §7). */
  private dpopRequest(req: Request, scheme: 'Bearer' | 'DPoP') {
    return {
      scheme,
      proof: req.headers[DPOP_HEADER],
      method: req.method,
    };
  }

  /**
   * The request's certificate, read only if the token turns out to be
   * certificate-bound (RFC 8705 §3), so an unbound token's request is
   * handled exactly as without mTLS.
   */
  private presentedCertificate(req: Request) {
    return () => this.clientCertificates.fromRequest(req);
  }

  /**
   * OIDC Core §5.3.1: the UserInfo endpoint MUST support POST too. The token
   * comes in the Authorization header or, RFC 6750 §2.2, as a form
   * `access_token` parameter (never both).
   */
  @Post('userinfo')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get user info from access token (POST)' })
  @ApiResponse({
    status: 200,
    description: 'User claims from the access token',
  })
  @ApiResponse({
    status: 401,
    description: 'invalid_token — missing or invalid Bearer token',
  })
  userinfoPost(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Body() body: Record<string, unknown>,
  ) {
    const formToken =
      typeof body?.['access_token'] === 'string'
        ? body['access_token']
        : undefined;
    const { token, scheme } = accessTokenOf(req, formToken);
    return this.tokensService.userinfo(
      realm,
      token,
      this.presentedCertificate(req),
      this.dpopRequest(req, scheme),
    );
  }

  @Post('logout/backchannel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Backchannel logout (RFC 7009bis)' })
  @ApiResponse({
    status: 200,
    description: 'Logout token processed successfully',
  })
  @ApiResponse({ status: 400, description: 'Invalid logout token' })
  @ApiResponse({ status: 401, description: 'No signing key available' })
  async backchannelLogout(
    @CurrentRealm() realm: Realm,
    @Body() body: { logout_token: string },
  ) {
    if (!body.logout_token || typeof body.logout_token !== 'string') {
      throw new BadRequestException('logout_token is required');
    }
    await this.tokensService.handleBackchannelLogout(realm, body.logout_token);
    return { status: 'ok' };
  }
}
