import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  Req,
  Res,
  UseGuards,
  HttpCode,
  HttpStatus,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Realm } from '@prisma/client';
import { DeviceService } from './device.service.js';
import {
  DeviceVerificationService,
  type DeviceCodeProblem,
  type LoadedVerification,
} from './device-verification.service.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import { CsrfService } from '../common/csrf/csrf.service.js';
import {
  RateLimitGuard,
  RateLimitByIp,
} from '../rate-limit/rate-limit.guard.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { ClientAuthenticator } from '../client-auth/client-authenticator.js';
import { ClientCertificateSource } from '../mtls/client-certificate.source.js';
import { OAuthTokenError } from '../auth/oauth-token-error.js';
import {
  DEVICE_REQUEST_COOKIE,
  SESSION_COOKIE,
} from '../authn-core/cookies.js';
import { describeScopes } from '../consent/scope-descriptions.js';
import { serverText, type ServerMessageKey } from '../theme/server-messages.js';

/** The message the code entry page shows for each unusable code. */
const PROBLEM_MESSAGES: Record<
  DeviceCodeProblem | 'missing',
  ServerMessageKey
> = {
  invalid: 'msgDeviceCodeInvalid',
  expired: 'msgDeviceCodeExpired',
  used: 'msgDeviceCodeUsed',
  missing: 'msgDeviceRequestExpired',
};

@ApiTags(serverText('pageTitleDeviceAuthorization'))
@Controller('realms/:realmName')
@UseGuards(RealmGuard)
@Public()
export class DeviceController {
  constructor(
    private readonly deviceService: DeviceService,
    private readonly verification: DeviceVerificationService,
    private readonly bruteForce: BruteForceService,
    private readonly themeRender: ThemeRenderService,
    private readonly csrfService: CsrfService,
    private readonly clientAuthenticator: ClientAuthenticator,
    private readonly clientCertificates: ClientCertificateSource,
  ) {}

  // ─── CSRF HELPERS ──────────────────────────────────────

  /** Set a fresh CSRF cookie and return the token for embedding in forms. */
  private setCsrfCookie(realm: Realm, res: Response): string {
    const token = this.csrfService.generateToken();
    res.cookie(this.csrfService.cookieName(realm.name), token, {
      httpOnly: true,
      secure: true, // session/auth cookies must never traverse plain HTTP (localhost is a secure context)
      sameSite: 'strict',
      path: `/realms/${realm.name}`,
    });
    return token;
  }

  /** Throw ForbiddenException when the double-submit CSRF token is invalid. */
  private validateCsrf(
    realm: Realm,
    body: Record<string, string | undefined> | undefined,
    req: Request,
  ): void {
    const bodyToken = body?.['_csrf'];
    const cookieToken = req.cookies?.[
      this.csrfService.cookieName(realm.name)
    ] as string | undefined;
    if (!this.csrfService.validate(bodyToken, cookieToken)) {
      throw new ForbiddenException('Invalid or missing CSRF token');
    }
  }

  private cookie(req: Request, name: string): string | undefined {
    const value = (req.cookies as Record<string, unknown> | undefined)?.[name];
    return typeof value === 'string' ? value : undefined;
  }

  private clearRequestCookie(realm: Realm, res: Response): void {
    res.clearCookie(DEVICE_REQUEST_COOKIE, { path: `/realms/${realm.name}` });
  }

  /** The code entry page, with an error or the code prefilled. */
  private renderEntry(
    realm: Realm,
    req: Request,
    res: Response,
    options: { userCode?: string; error?: string; status?: number } = {},
  ): void {
    const csrfToken = this.setCsrfCookie(realm, res);
    if (options.status) res.status(options.status);
    this.themeRender.render(
      res,
      realm,
      'login',
      'device',
      {
        pageTitle: serverText('pageTitleDeviceAuthorization'),
        userCode: options.userCode ?? '',
        error: options.error ?? '',
        csrfToken,
      },
      req,
    );
  }

  private renderResult(
    realm: Realm,
    req: Request,
    res: Response,
    message: string,
  ): void {
    this.themeRender.render(
      res,
      realm,
      'login',
      'device-success',
      {
        pageTitle: serverText('pageTitleDeviceAuthorization'),
        message,
      },
      req,
    );
  }

  private renderError(
    realm: Realm,
    req: Request,
    res: Response,
    status: number,
    errorMessage: string,
  ): void {
    res.status(status);
    this.themeRender.render(
      res,
      realm,
      'login',
      'error',
      {
        pageTitle: serverText('pageTitleDeviceAuthorization'),
        errorTitle: serverText('errorTitleCannotComplete'),
        errorMessage,
        backUrl: `/realms/${realm.name}/device`,
      },
      req,
    );
  }

  // ─── DEVICE AUTHORIZATION ENDPOINT ─────────────────────

  @Post('protocol/openid-connect/auth/device')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Initiate device authorization request' })
  @ApiResponse({
    status: 200,
    description: 'Device authorization response with device_code and user_code',
  })
  @ApiResponse({
    status: 401,
    description:
      'invalid_client — unknown or disabled client, or failed client authentication',
  })
  async initiateDevice(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.set('Cache-Control', 'no-store');
    try {
      // RFC 8628 §3.1: a confidential client authenticates here exactly as at
      // the token endpoint (secret, HTTP Basic or certificate); a public
      // client sends its client_id.
      const { client } = await this.clientAuthenticator.authenticate({
        realm,
        body,
        authorization: req.headers['authorization'],
        clientCert: this.clientCertificates.fromRequest(req),
      });
      return await this.deviceService.initiateDeviceAuth(
        realm,
        client,
        body['scope'],
      );
    } catch (err) {
      if (err instanceof OAuthTokenError) {
        if (err.code === 'invalid_client') {
          // RFC 6749 §5.2, as at the token endpoint.
          res.set(
            'WWW-Authenticate',
            `Basic realm="${realm.name}", error="invalid_client"`,
          );
        }
        if (err.retryAfterSeconds !== undefined) {
          res.set('Retry-After', String(err.retryAfterSeconds));
        }
        res.status(err.httpStatus).json({
          error: err.code,
          ...(err.description ? { error_description: err.description } : {}),
        });
        return;
      }
      throw err;
    }
  }

  // ─── VERIFICATION PAGES (RFC 8628 §3.3) ────────────────

  @Get('device')
  @ApiOperation({ summary: 'Device verification page' })
  @ApiResponse({
    status: 200,
    description: 'HTML page where the user enters the code shown on the device',
  })
  @ApiResponse({ status: 400, description: 'Realm not found' })
  devicePage(
    @CurrentRealm() realm: Realm,
    @Query('user_code') userCode: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // verification_uri_complete carries the code in the URL: keep it out of
    // the Referer of anything the page loads.
    res.set('Referrer-Policy', 'no-referrer');
    this.renderEntry(realm, req, res, {
      userCode:
        DeviceVerificationService.normalizeUserCode(userCode) ?? undefined,
    });
  }

  @Post('device')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  @ApiOperation({ summary: 'Submit the code shown on the device' })
  @ApiResponse({
    status: 303,
    description:
      'Code accepted: on to sign-in (if needed) and the confirmation screen',
  })
  @ApiResponse({
    status: 200,
    description: 'Code invalid, expired or already used: the page again',
  })
  @ApiResponse({ status: 403, description: 'Invalid or missing CSRF token' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  async submitCode(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string | undefined>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const ip = resolveClientIp(req);
    // Guessing codes counts as failed sign-ins of this IP: after the realm's
    // limit it is locked out like after wrong passwords.
    if ((await this.bruteForce.checkIpLocked(realm, ip)).locked) {
      return this.renderEntry(realm, req, res, {
        error: serverText('msgTooManyFailedAttemptsLater'),
        status: HttpStatus.TOO_MANY_REQUESTS,
      });
    }
    const started = await this.verification.start(realm, body?.['user_code']);
    if (started.kind !== 'ok') {
      if (started.kind === 'invalid') {
        await this.bruteForce.recordIpFailure(realm, ip);
      }
      return this.renderEntry(realm, req, res, {
        error: serverText(PROBLEM_MESSAGES[started.kind]),
      });
    }
    res.cookie(DEVICE_REQUEST_COOKIE, started.token, {
      httpOnly: true,
      secure: true, // session/auth cookies must never traverse plain HTTP (localhost is a secure context)
      // Lax: an external identity provider sends the browser back here.
      sameSite: 'lax',
      maxAge: Math.max(0, started.expiresAt.getTime() - Date.now()),
      path: `/realms/${realm.name}`,
    });
    return res.redirect(
      HttpStatus.SEE_OTHER,
      `/realms/${realm.name}/device/continue`,
    );
  }

  /**
   * Loads the verification of this browser, or answers the request itself
   * (the code entry page with the reason) and returns null.
   */
  private async loadOrExplain(
    realm: Realm,
    req: Request,
    res: Response,
  ): Promise<LoadedVerification | null> {
    const loaded = await this.verification.load(
      realm,
      this.cookie(req, DEVICE_REQUEST_COOKIE),
    );
    if ('kind' in loaded) {
      this.clearRequestCookie(realm, res);
      this.renderEntry(realm, req, res, {
        error: serverText(PROBLEM_MESSAGES[loaded.kind]),
      });
      return null;
    }
    return loaded;
  }

  @Get('device/continue')
  @ApiOperation({
    summary: 'Device verification: sign-in check and confirmation screen',
  })
  @ApiResponse({
    status: 200,
    description:
      'Confirmation screen (client, scopes, user_code), or the code entry page when the verification has expired',
  })
  @ApiResponse({ status: 302, description: 'Not signed in: to the login page' })
  @ApiResponse({
    status: 403,
    description: 'The sign-in does not meet the client requirement',
  })
  async continueVerification(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    res.set('Cache-Control', 'no-store');
    const verification = await this.loadOrExplain(realm, req, res);
    if (!verification) return;

    const decision = await this.verification.evaluateSession(
      realm,
      verification,
      this.cookie(req, SESSION_COOKIE),
    );
    switch (decision.kind) {
      case 'misconfigured':
        return this.renderError(
          realm,
          req,
          res,
          HttpStatus.SERVICE_UNAVAILABLE,
          serverText('msgFlowMisconfigured'),
        );
      case 'login':
        // The regular hosted login (password, passkey, second factor,
        // external providers, passwordless, CAPTCHA, custom flows and
        // required actions); it comes back here (PostAuthService).
        await this.verification.remember(verification, {
          loginRequestedAt: new Date().toISOString(),
        });
        return res.redirect(302, `/realms/${realm.name}/login`);
      case 'insufficient':
        // As the code flow answers access_denied: the device is told so.
        await this.verification.refuse(realm, verification);
        this.clearRequestCookie(realm, res);
        return this.renderError(
          realm,
          req,
          res,
          HttpStatus.FORBIDDEN,
          serverText('msgStrongerSignInRequired'),
        );
    }

    // Bind the decision to the user this screen is shown to.
    await this.verification.remember(verification, {
      confirmUserId: decision.user.id,
    });
    const { client, device } = verification;
    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'login',
      'device-consent',
      {
        pageTitle: serverText('pageTitleDeviceAuthorization'),
        clientName: client.name ?? client.clientId,
        clientDescription: client.description ?? '',
        userCode: device.userCode,
        scopes: describeScopes(DeviceVerificationService.scopesOf(device)),
        accountName: decision.user.email ?? decision.user.username,
        csrfToken,
      },
      req,
    );
  }

  @Post('device/continue')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  @ApiOperation({ summary: 'Approve or deny the device (signed in)' })
  @ApiResponse({
    status: 200,
    description: 'Device approved or denied; confirmation page',
  })
  @ApiResponse({
    status: 403,
    description:
      'Invalid CSRF token, or not signed in as the user the confirmation screen was shown to',
  })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  async decide(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string | undefined>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const action = body?.['action'];
    if (action !== 'approve' && action !== 'deny') {
      return this.renderError(
        realm,
        req,
        res,
        HttpStatus.BAD_REQUEST,
        serverText('msgRequestNotProcessed'),
      );
    }
    const verification = await this.loadOrExplain(realm, req, res);
    if (!verification) return;

    // Approving and denying both need the signed-in user the confirmation
    // screen was shown to: nobody else can decide for a code they saw.
    const decision = await this.verification.evaluateSession(
      realm,
      verification,
      this.cookie(req, SESSION_COOKIE),
    );
    if (
      decision.kind !== 'ok' ||
      decision.user.id !== verification.data.confirmUserId
    ) {
      return this.renderError(
        realm,
        req,
        res,
        HttpStatus.FORBIDDEN,
        serverText('msgPleaseSignInAgain'),
      );
    }

    const approve = action === 'approve';
    const decided = await this.verification.decide(
      realm,
      verification,
      decision.user,
      approve,
      decision.context,
    );
    this.clearRequestCookie(realm, res);
    if (!decided) {
      return this.renderEntry(realm, req, res, {
        error: serverText('msgDeviceCodeUsed'),
      });
    }
    return this.renderResult(
      realm,
      req,
      res,
      serverText(approve ? 'msgDeviceAuthorized' : 'msgDeviceDenied'),
    );
  }

  @Post('device/switch-account')
  @ApiOperation({
    summary: 'Device verification: sign in with another account',
  })
  @ApiResponse({ status: 303, description: 'To the login page' })
  @ApiResponse({ status: 403, description: 'Invalid or missing CSRF token' })
  async switchAccount(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string | undefined>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const verification = await this.loadOrExplain(realm, req, res);
    if (!verification) return;
    // Signing in again replaces the browser's session (SessionIssuer); until
    // then, the old one no longer counts for this device.
    await this.verification.remember(verification, {
      switchAccount: true,
      loginRequestedAt: new Date().toISOString(),
      confirmUserId: undefined,
    });
    return res.redirect(HttpStatus.SEE_OTHER, `/realms/${realm.name}/login`);
  }
}
