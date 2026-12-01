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
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PasswordVerificationService } from '../crypto/password-verification.service.js';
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
import { findUserByLoginName } from '../login/login-identifier.js';
import { serverText } from '../theme/server-messages.js';

@ApiTags(serverText('pageTitleDeviceAuthorization'))
@Controller('realms/:realmName')
@UseGuards(RealmGuard)
@Public()
export class DeviceController {
  constructor(
    private readonly deviceService: DeviceService,
    private readonly prisma: PrismaService,
    private readonly bruteForce: BruteForceService,
    private readonly themeRender: ThemeRenderService,
    private readonly csrfService: CsrfService,
    private readonly clientAuthenticator: ClientAuthenticator,
    private readonly clientCertificates: ClientCertificateSource,
    private readonly passwords: PasswordVerificationService,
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
    body: Record<string, string | undefined>,
    req: Request,
  ): void {
    const bodyToken = body['_csrf'];
    const cookieToken = req.cookies?.[
      this.csrfService.cookieName(realm.name)
    ] as string | undefined;
    if (!this.csrfService.validate(bodyToken, cookieToken)) {
      throw new ForbiddenException('Invalid or missing CSRF token');
    }
  }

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

  @Get('device')
  @ApiOperation({ summary: 'Device verification page' })
  @ApiResponse({
    status: 200,
    description: 'HTML page for user to enter/confirm device code',
  })
  @ApiResponse({ status: 400, description: 'Realm not found' })
  devicePage(
    @CurrentRealm() realm: Realm,
    @Query('user_code') userCode: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'login',
      'device',
      {
        pageTitle: serverText('pageTitleDeviceAuthorization'),
        userCode: userCode ?? '',
        csrfToken,
      },
      req,
    );
  }

  @Post('device')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  @ApiOperation({ summary: 'Approve or deny device authorization' })
  @ApiResponse({
    status: 200,
    description: 'Device approved or denied; returns confirmation HTML page',
  })
  @ApiResponse({
    status: 400,
    description:
      'Bad request — missing user_code, credentials, or invalid code',
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid credentials or account locked',
  })
  async handleDevice(
    @CurrentRealm() realm: Realm,
    @Body()
    body: {
      user_code: string;
      action: 'approve' | 'deny';
      username?: string;
      password?: string;
      _csrf?: string;
    },
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // Validate CSRF token before processing any state-changing action
    this.validateCsrf(realm, body, req);
    // Authenticate user if approving
    if (body.action === 'approve') {
      if (!body.username || !body.password) {
        return this.themeRender.render(
          res,
          realm,
          'login',
          'device',
          {
            pageTitle: serverText('pageTitleDeviceAuthorization'),
            userCode: body.user_code,
            error: serverText('msgUsernamePasswordRequired'),
          },
          req,
        );
      }

      const ip = resolveClientIp(req);
      // Per-IP lockout: the answer any failed sign-in gets, before the
      // account is looked up.
      const ipLocked = (await this.bruteForce.checkIpLocked(realm, ip)).locked;
      const user = ipLocked
        ? null
        : await findUserByLoginName(this.prisma, realm.id, body.username);

      // A disabled user gets the same answer as an unknown one.
      if (!user || !user.enabled || !user.passwordHash) {
        if (!ipLocked) await this.bruteForce.recordIpFailure(realm, ip);
        return this.themeRender.render(
          res,
          realm,
          'login',
          'device',
          {
            pageTitle: serverText('pageTitleDeviceAuthorization'),
            userCode: body.user_code,
            error: serverText('msgInvalidCredentials'),
          },
          req,
        );
      }

      // Check brute-force lockout before attempting password verification
      const lockStatus = this.bruteForce.checkLocked(realm, user);
      if (lockStatus.locked) {
        return this.themeRender.render(
          res,
          realm,
          'login',
          'device',
          {
            pageTitle: serverText('pageTitleDeviceAuthorization'),
            userCode: body.user_code,
            error: serverText('msgDeviceAccountLocked'),
          },
          req,
        );
      }

      // Same check as the login page: migrated hashes work, and are moved
      // to Argon2id on success.
      const valid = await this.passwords.verifyUserPassword(
        user,
        body.password,
      );
      if (!valid) {
        await this.bruteForce.recordFailure(realm, user.id, ip);
        return this.themeRender.render(
          res,
          realm,
          'login',
          'device',
          {
            pageTitle: serverText('pageTitleDeviceAuthorization'),
            userCode: body.user_code,
            error: serverText('msgInvalidCredentials'),
          },
          req,
        );
      }

      // Successful authentication — reset failure counter
      await this.bruteForce.resetFailures(realm.id, user.id);

      await this.deviceService.approveDevice(realm, body.user_code, user.id);
      return this.themeRender.render(
        res,
        realm,
        'login',
        'device-success',
        {
          pageTitle: serverText('pageTitleDeviceAuthorization'),
          message: serverText('msgDeviceAuthorized'),
        },
        req,
      );
    }

    // Deny
    await this.deviceService.denyDevice(realm, body.user_code);
    this.themeRender.render(
      res,
      realm,
      'login',
      'device-success',
      {
        pageTitle: serverText('pageTitleDeviceAuthorization'),
        message: serverText('msgDeviceDenied'),
      },
      req,
    );
  }
}
