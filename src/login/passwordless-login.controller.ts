import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  Logger,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Realm } from '@prisma/client';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import {
  RateLimitByIp,
  RateLimitGuard,
} from '../rate-limit/rate-limit.guard.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { CsrfService } from '../common/csrf/csrf.service.js';
import { pickOAuthParams } from '../authn-core/oauth-params.js';
import { loginFormParamKeys } from '../authn-core/acr-enforcement.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import { serverText } from '../theme/server-messages.js';
import { EventsService } from '../events/events.service.js';
import { LoginEventType } from '../events/event-types.js';
import {
  LoginCaptchaService,
  LoginCaptchaUnavailableException,
  captchaTokenFrom,
  hostedPageHostname,
} from '../captcha/login-captcha.service.js';
import { OrganizationHomeRealmService } from '../organizations/organization-home-realm.service.js';
import { LoginService } from './login.service.js';
import { LoginFlowService } from './login-flow.service.js';
import { PrimaryAuthGatesService } from './primary-auth-gates.service.js';
import {
  PASSWORDLESS_AMR,
  PASSWORDLESS_COOKIE,
  PASSWORDLESS_MAX_CODE_ATTEMPTS,
  PasswordlessLoginService,
  passwordlessSentMessage,
  type PasswordlessMethod,
  type PasswordlessTxn,
} from './passwordless-login.service.js';
import {
  PasswordlessCodeDto,
  PasswordlessLinkDto,
  PasswordlessStartDto,
} from './dto/login.dto.js';

/**
 * Passwordless sign-in on the hosted login page: "Email me a sign-in link"
 * and "Email me a code" (see PasswordlessLoginService).
 *
 * - `POST /login/passwordless`: the login form's passwordless buttons. The
 *   same answer (the "check your email" page) whether or not an account
 *   matches.
 * - `GET /login/passwordless`: that page; for a code, its form.
 * - `POST /login/passwordless/code`: the code, in the browser that asked.
 * - `GET /login/passwordless/link?token=…`: the link in the email. It only
 *   shows a confirmation page, so a mail scanner or link preview that
 *   fetches it uses nothing.
 * - `POST /login/passwordless/link`: that page's button; uses the link.
 *
 * A link or code that checks out continues exactly like a correct
 * password: per-IP and per-account lockouts, the disabled check, risk
 * assessment and email verification, then the second factor or MFA
 * enrolment the realm, the user's organizations or the client require,
 * consent and the authorization code (LoginFlowService). The session's
 * `amr` is `["email"]` (then the second factor's method), its `acr` the
 * password level.
 */
@ApiExcludeController()
@Controller('realms/:realmName')
@UseGuards(RealmGuard)
@Public()
export class PasswordlessLoginController {
  private readonly logger = new Logger(PasswordlessLoginController.name);

  constructor(
    private readonly passwordless: PasswordlessLoginService,
    private readonly loginService: LoginService,
    private readonly loginFlow: LoginFlowService,
    private readonly primaryAuthGates: PrimaryAuthGatesService,
    private readonly loginCaptcha: LoginCaptchaService,
    private readonly homeRealm: OrganizationHomeRealmService,
    private readonly csrfService: CsrfService,
    private readonly themeRender: ThemeRenderService,
    private readonly eventsService: EventsService,
  ) {}

  // ─── Asking for a link or a code ───────────────────────────

  @Post('login/passwordless')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async start(
    @CurrentRealm() realm: Realm,
    @Body() body: PasswordlessStartDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const form = body as unknown as Record<string, string | undefined>;
    const oauthParams = pickOAuthParams(form, loginFormParamKeys());
    const method: PasswordlessMethod | null =
      body.passwordless === 'link' || body.passwordless === 'code'
        ? body.passwordless
        : null;
    if (!method || !(await this.passwordless.offered(realm))[method]) {
      return res.redirect(
        303,
        this.loginUrl(realm, oauthParams, {
          error: serverText('msgPasswordlessUnavailable'),
        }),
      );
    }
    const identifier =
      typeof body.username === 'string' ? body.username.trim() : '';
    if (!identifier) {
      return res.redirect(
        303,
        this.loginUrl(realm, oauthParams, {
          error: serverText('msgEnterEmailOrUsername'),
        }),
      );
    }

    // Home-realm discovery, as for a password: an address in a verified
    // domain of an organization that routes by domain goes to its SSO.
    const homeIdp = await this.homeRealm.identityProviderFor(
      realm.id,
      identifier,
    );
    if (homeIdp && oauthParams['client_id'] && oauthParams['redirect_uri']) {
      const qs = new URLSearchParams(oauthParams);
      qs.set('login_hint', identifier);
      return res.redirect(
        303,
        `/realms/${realm.name}/broker/${encodeURIComponent(homeIdp)}/login?${qs.toString()}`,
      );
    }

    const ip = resolveClientIp(req);
    try {
      // The per-IP lockout and, after failed sign-ins, the CAPTCHA: the
      // checks a password sign-in makes before it looks at the password.
      await this.loginService.assertIpNotLocked(realm, ip);
      const user = await this.passwordless.findUser(realm, identifier);
      await this.loginCaptcha.enforce(
        realm,
        ip,
        user?.id ?? null,
        captchaTokenFrom(realm, body),
        hostedPageHostname(),
      );
      if (!(await this.passwordless.ipAllowed(realm, ip))) {
        throw new HttpException(
          serverText('msgTooManyRequests'),
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      const { browserToken } = await this.passwordless.start({
        realm,
        method,
        user,
        oauthParams,
        rememberMe: !!form['rememberMe'],
        ipAddress: ip,
        userAgent: req.headers['user-agent'],
      });
      res.cookie(PASSWORDLESS_COOKIE, browserToken, {
        httpOnly: true,
        secure: true, // session/auth cookies must never traverse plain HTTP (localhost is a secure context)
        sameSite: 'strict',
        maxAge: PasswordlessLoginService.expirySeconds(realm) * 1000,
        path: `/realms/${realm.name}`,
      });
      return res.redirect(303, `/realms/${realm.name}/login/passwordless`);
    } catch (err) {
      const error = this.userMessage(realm, err);
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.LOGIN_ERROR,
        clientId: oauthParams['client_id'],
        ipAddress: ip,
        error,
      });
      const extra: Record<string, string> = { error };
      if (
        realm.captchaOnLogin &&
        (await this.loginCaptcha
          .isRequiredFor(realm, ip, identifier)
          .catch(() => false))
      ) {
        extra['captcha'] = '1';
      }
      return res.redirect(303, this.loginUrl(realm, oauthParams, extra));
    }
  }

  /** "Check your email": what was sent, and the code form for a code. */
  @Get('login/passwordless')
  async showSent(
    @CurrentRealm() realm: Realm,
    @Query('error') error: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const txn = await this.passwordless.findByBrowser(
      realm,
      this.browserCookie(req),
    );
    if (!txn || txn.expiresAt.getTime() <= Date.now()) {
      return res.redirect(
        303,
        this.loginUrl(realm, txn?.data.oauthParams ?? {}, {
          error: serverText('msgSignInExpiredAgain'),
        }),
      );
    }
    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'login',
      'passwordless',
      {
        pageTitle: serverText('pageTitleCheckEmail'),
        method: txn.data.method,
        codeMethod: txn.data.method === 'code',
        info:
          typeof error === 'string' && error
            ? ''
            : passwordlessSentMessage(txn.data.method),
        error: typeof error === 'string' ? error : '',
        minutes: Math.max(
          1,
          Math.round(PasswordlessLoginService.expirySeconds(realm) / 60),
        ),
        loginUrl: this.loginUrl(realm, txn.data.oauthParams),
        csrfToken,
      },
      req,
    );
  }

  /** The emailed code, typed in the browser that asked for it. */
  @Post('login/passwordless/code')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async verifyCode(
    @CurrentRealm() realm: Realm,
    @Body() body: PasswordlessCodeDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const ip = resolveClientIp(req);
    const result = await this.passwordless.verifyCode(
      realm,
      this.browserCookie(req),
      body.code,
    );
    switch (result.kind) {
      case 'ok':
        this.clearBrowserCookie(realm, res);
        return this.complete(realm, result.txn, req, res);
      case 'invalid':
        await this.passwordless.recordWrongCode(realm, ip);
        this.failed(realm, result.txn, ip, 'Wrong passwordless sign-in code');
        return res.redirect(
          303,
          `/realms/${realm.name}/login/passwordless?error=${encodeURIComponent(
            serverText(
              'msgInvalidCodeAttempts',
              PASSWORDLESS_MAX_CODE_ATTEMPTS - result.txn.attempts,
            ),
          )}`,
        );
      case 'locked':
      case 'expired': {
        if (result.kind === 'locked') {
          await this.passwordless.recordWrongCode(realm, ip);
        }
        this.failed(
          realm,
          result.txn,
          ip,
          result.kind === 'locked'
            ? 'Too many wrong passwordless sign-in codes'
            : 'Expired passwordless sign-in code',
        );
        this.clearBrowserCookie(realm, res);
        return res.redirect(
          303,
          this.loginUrl(realm, result.txn.data.oauthParams, {
            error:
              result.kind === 'locked'
                ? serverText('msgTooManyIncorrectCodesSignIn')
                : serverText('msgCodeExpiredRequestNew'),
          }),
        );
      }
      default:
        return res.redirect(
          303,
          this.loginUrl(
            realm,
            {},
            {
              error: serverText('msgSignInExpiredAgain'),
            },
          ),
        );
    }
  }

  // ─── The link in the email ──────────────────────────────────

  /**
   * The page the link opens. It uses nothing: a mail scanner or a chat
   * app's link preview fetching it leaves the link working. The person
   * confirms with a POST from this page, in this browser or any other.
   */
  @Get('login/passwordless/link')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async showLink(
    @CurrentRealm() realm: Realm,
    @Query('token') token: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // The token is in this page's URL: never send it on as a Referer.
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    const txn = await this.passwordless.findByLink(
      realm,
      typeof token === 'string' ? token : undefined,
    );
    if (!txn || !txn.data.userId) return this.linkInvalid(realm, req, res);
    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'login',
      'passwordless-link',
      {
        pageTitle: serverText('pageTitleFinishSignIn'),
        token,
        csrfToken,
      },
      req,
    );
  }

  /** The confirmation: uses the link (once) and signs this browser in. */
  @Post('login/passwordless/link')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async useLink(
    @CurrentRealm() realm: Realm,
    @Body() body: PasswordlessLinkDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    res.setHeader('Referrer-Policy', 'no-referrer');
    const txn = await this.passwordless.claimLink(realm, body.token);
    if (!txn || !txn.data.userId) {
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.LOGIN_ERROR,
        ipAddress: resolveClientIp(req),
        error: 'Invalid, expired or used passwordless sign-in link',
      });
      return this.linkInvalid(realm, req, res);
    }
    // The browser that asked for it no longer needs its cookie.
    const own = await this.passwordless.findByBrowser(
      realm,
      this.browserCookie(req),
    );
    if (!own || own.id === txn.id) this.clearBrowserCookie(realm, res);
    return this.complete(realm, txn, req, res);
  }

  // ─── Completion ─────────────────────────────────────────────

  /**
   * The rest of the sign-in, as after a correct password: lockouts, the
   * disabled check, the account gates, then LoginFlowService (second
   * factor or MFA enrolment, session, consent, authorization code).
   */
  private async complete(
    realm: Realm,
    txn: PasswordlessTxn,
    req: Request,
    res: Response,
  ): Promise<void> {
    const ip = resolveClientIp(req);
    const { oauthParams, rememberMe } = txn.data;
    try {
      await this.loginService.assertIpNotLocked(realm, ip);
      const user = txn.data.userId
        ? await this.loginService.findUserById(txn.data.userId)
        : null;
      if (!user || !user.enabled || user.realmId !== realm.id) {
        throw new HttpException(
          serverText('msgInvalidCredentials'),
          HttpStatus.UNAUTHORIZED,
        );
      }
      this.loginService.assertAccountNotLocked(realm, user);

      // Risk assessment and email verification; no password was used, so
      // password expiry does not apply (as for a passkey).
      const gates = await this.primaryAuthGates.evaluate(realm, user, {
        ipAddress: ip,
        userAgent: req.headers['user-agent'] ?? null,
        deviceFingerprint: null,
        form: oauthParams,
        skipPasswordExpiry: true,
        resume: { oauthParams, rememberMe },
      });
      if (gates.kind === 'block') return res.redirect(gates.redirectUrl);

      return await this.loginFlow.continueAfterPrimaryAuth(
        realm,
        user,
        oauthParams,
        { primaryAmr: [...PASSWORDLESS_AMR], rememberMe },
        req,
        res,
      );
    } catch (err) {
      const error = this.userMessage(realm, err);
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.LOGIN_ERROR,
        userId: txn.data.userId ?? undefined,
        clientId: oauthParams['client_id'],
        ipAddress: ip,
        error,
      });
      return res.redirect(303, this.loginUrl(realm, oauthParams, { error }));
    }
  }

  private failed(
    realm: Realm,
    txn: PasswordlessTxn,
    ip: string,
    error: string,
  ): void {
    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.LOGIN_ERROR,
      userId: txn.data.userId ?? undefined,
      clientId: txn.data.oauthParams['client_id'],
      ipAddress: ip,
      error,
    });
  }

  private linkInvalid(realm: Realm, req: Request, res: Response): void {
    res.status(400);
    this.themeRender.render(
      res,
      realm,
      'login',
      'error',
      {
        pageTitle: serverText('pageTitleSignInWithLink'),
        errorTitle: serverText('errorTitleLinkNotHere'),
        errorMessage: serverText('msgSignInLinkUsed'),
      },
      req,
    );
  }

  /**
   * Only a message meant for the user (an HTTP 4xx such as the lockout
   * notice) is shown; anything else is logged and shown generically.
   */
  private userMessage(realm: Realm, err: unknown): string {
    if (
      err instanceof HttpException &&
      (err.getStatus() < 500 || err instanceof LoginCaptchaUnavailableException)
    ) {
      return err.message;
    }
    this.logger.error(
      `Passwordless sign-in failed with an internal error in realm "${realm.name}"`,
      err instanceof Error ? err.stack : String(err),
    );
    return serverText('msgSignInFailedTryAgain');
  }

  /** The login page, carrying the authorization request and messages. */
  private loginUrl(
    realm: Realm,
    oauthParams: Record<string, string>,
    extra: Record<string, string> = {},
  ): string {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(extra)) qs.set(key, value);
    for (const key of loginFormParamKeys()) {
      if (oauthParams[key]) qs.set(key, oauthParams[key]);
    }
    const query = qs.toString();
    return `/realms/${realm.name}/login${query ? `?${query}` : ''}`;
  }

  private browserCookie(req: Request): string | undefined {
    const value = (req.cookies as Record<string, string | undefined>)?.[
      PASSWORDLESS_COOKIE
    ];
    return typeof value === 'string' ? value : undefined;
  }

  private clearBrowserCookie(realm: Realm, res: Response): void {
    res.clearCookie(PASSWORDLESS_COOKIE, {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: `/realms/${realm.name}`,
    });
  }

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

  private validateCsrf(realm: Realm, body: object, req: Request): void {
    const bodyToken = (body as Record<string, unknown>)['_csrf'] as
      string | undefined;
    const cookieToken = (req.cookies as Record<string, string | undefined>)?.[
      this.csrfService.cookieName(realm.name)
    ];
    if (!this.csrfService.validate(bodyToken, cookieToken)) {
      throw new ForbiddenException('Invalid or missing CSRF token');
    }
  }
}
