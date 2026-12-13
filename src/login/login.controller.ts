import {
  authorizationResponse,
  sendAuthorizationResponse,
} from '../oauth/authorization-response.js';
import { emailDomain } from '../common/utils/email-domain.util.js';
import {
  Controller,
  Get,
  Logger,
  Post,
  UseGuards,
  Query,
  Body,
  Req,
  Res,
  BadRequestException,
  ForbiddenException,
  HttpException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Prisma, type Client, type Realm, type User } from '@prisma/client';
import { ACR_MFA } from '../authn-core/acr.js';
import { amrForFactor } from '../authn-core/auth-context.js';
import {
  MFA_CHALLENGE_COOKIE,
  MFA_ENROLLMENT_COOKIE,
} from '../authn-core/cookies.js';
import {
  pickOAuthParams,
  type AuthorizeParams,
} from '../authn-core/oauth-params.js';
import {
  isEnforceAcrOnFreshLoginEnabled,
  loginFormParamKeys,
} from '../authn-core/acr-enforcement.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import {
  RateLimitGuard,
  RateLimitByIp,
} from '../rate-limit/rate-limit.guard.js';
import { LoginService } from './login.service.js';
import { LoginFlowService } from './login-flow.service.js';
import { OAuthService } from '../oauth/oauth.service.js';
import { ConsentService } from '../consent/consent.service.js';
import { VerificationService } from '../verification/verification.service.js';
import { EmailService } from '../email/email.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { PasswordVerificationService } from '../crypto/password-verification.service.js';
import {
  PasswordPolicyService,
  passwordInputMinLength,
} from '../password-policy/password-policy.service.js';
import {
  MfaService,
  emailOtpBinding,
  webAuthnMfaBinding,
  webAuthnCountsAsSecondFactor,
} from '../mfa/mfa.service.js';
import { SmsOtpService, SmsOtpError } from '../sms/sms-otp.service.js';
import {
  EmailOtpError,
  EmailOtpService,
} from '../auth-flow/email-otp.service.js';
import { WebAuthnService } from '../webauthn/webauthn.service.js';
import { parseWebAuthnAnswer } from './webauthn-answer.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import { ThemeEmailService } from '../theme/theme-email.service.js';
import { EventsService } from '../events/events.service.js';
import { LoginEventType } from '../events/event-types.js';
import { CustomAttributesService } from '../custom-attributes/custom-attributes.service.js';
import {
  PrimaryAuthGatesService,
  type PasswordChangeResume,
} from './primary-auth-gates.service.js';
import { SecondFactorVerifier } from './second-factor-verifier.service.js';
import { CsrfService } from '../common/csrf/csrf.service.js';
import { FlowRuntimeService } from '../auth-flow/flow-runtime.service.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { CaptchaService } from '../captcha/captcha.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { OrganizationHomeRealmService } from '../organizations/organization-home-realm.service.js';
import { I18nService } from '../theme/i18n.service.js';
import {
  CAPTCHA_TOKEN_FIELD,
  captchaCspSources,
  captchaProviderWidget,
  captchaWidget,
  isCaptchaProvider,
  type CaptchaWidget,
} from '../captcha/captcha-config.js';
import {
  CAPTCHA_ACTION_RESET_PASSWORD,
  LoginCaptchaService,
  LoginCaptchaUnavailableException,
  RESET_CAPTCHA_UNAVAILABLE_MESSAGE,
  captchaTokenFrom,
} from '../captcha/login-captcha.service.js';
import {
  CsrfOnlyDto,
  EmailOtpDto,
  LoginDto,
  MagicLinkSendDto,
  PluginStepDto,
  TotpDto,
  ChangePasswordDto,
  ForgotPasswordDto,
  ResetPasswordDto,
} from './dto/login.dto.js';
import {
  serverText,
  themeMessage,
  type ThemeMessage,
} from '../theme/server-messages.js';
import {
  LdapWriteService,
  type CreatedLdapEntry,
} from '../user-federation/ldap-write.service.js';
import {
  LDAP_ENTRY_ALREADY_EXISTS,
  LdapOperationError,
} from '../user-federation/ldap.client.js';
import { SCOPE_DESCRIPTIONS } from '../consent/scope-descriptions.js';

/** The second-factor page's forms, in the order one is picked by default. */
const SECOND_FACTOR_FORMS = ['totp', 'webauthn', 'sms', 'email'] as const;

@ApiExcludeController()
@Controller('realms/:realmName')
@UseGuards(RealmGuard)
@Public()
export class LoginController {
  private readonly logger = new Logger(LoginController.name);

  constructor(
    private readonly loginService: LoginService,
    private readonly oauthService: OAuthService,
    private readonly consentService: ConsentService,
    private readonly verificationService: VerificationService,
    private readonly emailService: EmailService,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly config: ConfigService,
    private readonly passwordPolicyService: PasswordPolicyService,
    private readonly mfaService: MfaService,
    private readonly themeRender: ThemeRenderService,
    private readonly themeEmail: ThemeEmailService,
    private readonly eventsService: EventsService,
    private readonly customAttributesService: CustomAttributesService,
    private readonly csrfService: CsrfService,
    private readonly loginFlow: LoginFlowService,
    private readonly smsOtp: SmsOtpService,
    private readonly primaryAuthGates: PrimaryAuthGatesService,
    private readonly secondFactorVerifier: SecondFactorVerifier,
    private readonly flowRuntime: FlowRuntimeService,
    private readonly captcha: CaptchaService,
    private readonly passwords: PasswordVerificationService,
    private readonly sessions: SessionsService,
    private readonly loginCaptcha: LoginCaptchaService,
    private readonly homeRealm: OrganizationHomeRealmService,
    @Optional() private readonly i18n?: I18nService,
    @Optional() private readonly ldapWrite?: LdapWriteService,
    @Optional() private readonly emailOtp?: EmailOtpService,
    @Optional() private readonly webAuthn?: WebAuthnService,
  ) {}

  /**
   * The host the hosted pages are served on (from BASE_URL, as the issuer
   * is). A CAPTCHA solved on the hosted registration page must report it.
   */
  private hostedHostname(): string {
    const baseUrl = this.config.get<string>(
      'BASE_URL',
      'http://localhost:3000',
    );
    try {
      return new URL(baseUrl).hostname;
    } catch {
      // An unparsable BASE_URL matches no hostname, so verification fails closed.
      return '';
    }
  }

  // ─── CSRF HELPERS ──────────────────────────────────────

  /** Set a fresh CSRF cookie and return the token value for embedding in forms. */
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

  /** Throw `ForbiddenException` when the double-submit CSRF token is invalid. */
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

  // ─── LOGIN ──────────────────────────────────────────────

  @Get('login')
  async showLoginForm(
    @CurrentRealm() realm: Realm,
    @Query() query: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // A login bound to a custom flow renders that flow's current step.
    if (await this.flowRuntime.showLoginPage(realm, query, req, res)) return;

    // A kc_idp_hint naming an enabled identity provider, or a login_hint in
    // an organization's verified domain (home-realm discovery), goes
    // straight to that provider. Not after a failed attempt (error=...).
    if (!query['error']) {
      const alias =
        (await this.homeRealm.identityProviderByHint(
          realm.id,
          query['kc_idp_hint'],
        )) ??
        (await this.homeRealm.identityProviderFor(
          realm.id,
          query['login_hint'],
        ));
      const brokerUrl = alias
        ? this.brokerLoginUrl(realm, alias, query, query['login_hint'])
        : null;
      if (brokerUrl) return res.redirect(302, brokerUrl);
    }

    const csrfToken = this.setCsrfCookie(realm, res);
    // Build a properly percent-encoded register link so the hosted page does
    // not emit a URL with literal spaces (scope) or an unencoded redirect_uri,
    // and so empty params are dropped rather than rendered as `nonce=`.
    // With ENFORCE_ACR_ON_FRESH_LOGIN these carry acr_values and claims too.
    const registerParams = new URLSearchParams(
      pickOAuthParams(query, loginFormParamKeys()),
    );
    const registerQs = registerParams.toString();
    const registerUrl = `/realms/${realm.name}/register${
      registerQs ? `?${registerQs}` : ''
    }`;

    // Surface enabled identity providers as "Sign in with …" buttons. Each
    // broker login URL carries the same OAuth/PKCE params (percent-encoded,
    // empty params dropped) as the register link so social login stays secure
    // for public PKCE clients.
    // An organization's own provider (organization admin portal) is reached
    // by home-realm discovery, not offered to everyone.
    const organizationIdps =
      await this.homeRealm.managedIdentityProviderAliases(realm.id);
    const enabledIdps = await this.prisma.identityProvider.findMany({
      where: {
        realmId: realm.id,
        enabled: true,
        ...(organizationIdps.length
          ? { alias: { notIn: organizationIdps } }
          : {}),
      },
      select: { alias: true, displayName: true },
      orderBy: { alias: 'asc' },
    });
    const identityProviders = enabledIdps.map((idp) => {
      const brokerQs = registerParams.toString();
      return {
        alias: idp.alias,
        displayName: idp.displayName ?? idp.alias,
        loginUrl: `/realms/${realm.name}/broker/${idp.alias}/login${
          brokerQs ? `?${brokerQs}` : ''
        }`,
      };
    });

    // With captchaOnLogin, the widget appears once this client IP has had
    // enough failed sign-ins, or when the last attempt (whose account had)
    // sent the browser back here with captcha=1. Otherwise the page, and
    // its CSP, are the same as without CAPTCHA.
    const captcha = await this.loginCaptchaWidget(realm, query, req);
    const enforceAcr = isEnforceAcrOnFreshLoginEnabled();
    // With home-realm discovery on, the password may be left empty: an
    // address in an organization's verified domain goes to its SSO.
    const organizationSso = await this.homeRealm.isActive(realm.id);
    // Passwordless sign-in (magicLinkEnabled, emailOtpLoginEnabled): the
    // buttons appear only where emails can be sent.
    const emailCanBeSent =
      (realm.magicLinkEnabled || realm.emailOtpLoginEnabled) &&
      (await this.emailService.isConfigured(realm.name));
    const passwordlessLink = !!(emailCanBeSent && realm.magicLinkEnabled);
    const passwordlessCode = !!(emailCanBeSent && realm.emailOtpLoginEnabled);
    this.themeRender.render(
      res,
      realm,
      'login',
      'login',
      {
        pageTitle: serverText('pageTitleSignIn'),
        captcha,
        registrationAllowed: realm.registrationAllowed,
        webAuthnEnabled: realm.webAuthnEnabled ?? false,
        client_id: query['client_id'] ?? '',
        redirect_uri: query['redirect_uri'] ?? '',
        response_type: query['response_type'] ?? '',
        response_mode: query['response_mode'] ?? '',
        scope: query['scope'] ?? '',
        state: query['state'] ?? '',
        nonce: query['nonce'] ?? '',
        code_challenge: query['code_challenge'] ?? '',
        code_challenge_method: query['code_challenge_method'] ?? '',
        prompt: query['prompt'] ?? '',
        resource: query['resource'] ?? '',
        dpop_jkt: query['dpop_jkt'] ?? '',
        // What the request asks of `acr`, carried only with
        // ENFORCE_ACR_ON_FRESH_LOGIN (the templates render them if set).
        acr_values: enforceAcr ? (query['acr_values'] ?? '') : '',
        claims: enforceAcr ? (query['claims'] ?? '') : '',
        error: query['error'] ?? '',
        info: query['info'] ?? '',
        login_hint: query['login_hint'] ?? '',
        registerUrl,
        identityProviders,
        organizationSso,
        passwordlessLink,
        passwordlessCode,
        passwordless: passwordlessLink || passwordlessCode,
        csrfToken,
      },
      req,
      captcha ? { cspSources: captchaCspSources(captcha.provider) } : undefined,
    );
  }

  /**
   * The broker's sign-in URL for `alias`, carrying the authorization
   * request (as the "Sign in with ..." buttons do) and the address typed or
   * hinted, which an OIDC provider gets as its login_hint. Null without a
   * client_id and redirect_uri: the broker needs an authorization request.
   */
  private brokerLoginUrl(
    realm: Realm,
    alias: string,
    params: Record<string, string | undefined>,
    loginHint: string | undefined,
  ): string | null {
    if (!params['client_id'] || !params['redirect_uri']) return null;
    const qs = new URLSearchParams(
      pickOAuthParams(params, loginFormParamKeys()),
    );
    if (typeof loginHint === 'string' && loginHint) {
      qs.set('login_hint', loginHint.trim());
    }
    return `/realms/${realm.name}/broker/${encodeURIComponent(alias)}/login?${qs.toString()}`;
  }

  /**
   * The CAPTCHA widget the sign-in page shows, or null while none is
   * required. `captcha=1` only asks for the widget to be shown (the server
   * decides on every sign-in whether it is required), so it cannot be used
   * to skip one.
   */
  private async loginCaptchaWidget(
    realm: Realm,
    query: Record<string, string>,
    req: Request,
  ): Promise<CaptchaWidget | null> {
    if (!realm.captchaOnLogin) return null;
    const widget = captchaProviderWidget(realm);
    if (!widget) return null;
    if (query['captcha'] === '1') return widget;
    return (await this.loginCaptcha.isRequired(
      realm,
      resolveClientIp(req),
      null,
    ))
      ? widget
      : null;
  }

  @Post('login')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async handleLogin(
    @CurrentRealm() realm: Realm,
    @Body() body: LoginDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const b = body as unknown as Record<string, string | undefined>;
    // A bound login runs this as its password/ldap step (or refuses it).
    if (
      await this.flowRuntime.dispatch(
        realm,
        {
          endpoint: 'password',
          username: body.username,
          password: body.password,
          rememberMe: !!b['rememberMe'],
          deviceFingerprint: body.device_fingerprint ?? null,
          clientId: body.client_id,
          form: b,
        },
        req,
        res,
      )
    ) {
      return;
    }
    // Home-realm discovery: an address in a verified domain of an
    // organization that routes by domain goes to its SSO connection, with
    // or without a password typed (none is checked). Whether it is routed
    // depends only on the domain and the configuration, never on whether an
    // account exists; anything else takes the password path unchanged.
    const homeIdp = await this.homeRealm.identityProviderFor(
      realm.id,
      body.username,
    );
    const homeBrokerUrl = homeIdp
      ? this.brokerLoginUrl(realm, homeIdp, b, body.username)
      : null;
    if (homeBrokerUrl) return res.redirect(homeBrokerUrl);
    try {
      // After failed sign-ins (captchaOnLogin) a CAPTCHA is checked before
      // the password; a missing or wrong one answers "Invalid credentials".
      const user = await this.loginService.validateCredentials(
        realm,
        body.username,
        body.password,
        resolveClientIp(req),
        {
          beforePasswordCheck: (found) =>
            this.loginCaptcha.enforce(
              realm,
              resolveClientIp(req),
              found?.id ?? null,
              captchaTokenFrom(realm, body),
              this.hostedHostname(),
            ),
        },
      );

      // Risk assessment, email verification and password expiry, in that
      // order.
      const gates = await this.primaryAuthGates.evaluate(realm, user, {
        ipAddress: resolveClientIp(req),
        userAgent: req.headers['user-agent'] ?? null,
        deviceFingerprint: body.device_fingerprint ?? null,
        form: b,
      });
      if (gates.kind === 'block') {
        return res.redirect(gates.redirectUrl);
      }

      // Build OAuth params for later use (with ENFORCE_ACR_ON_FRESH_LOGIN,
      // what the request asks of `acr` too).
      const oauthParams = pickOAuthParams(b, loginFormParamKeys());

      // A risk step-up (gates.riskStepUp) needs no branch of its own: a user
      // with a second factor always gets the challenge below, after the
      // client's policy; without one there is nothing to step up with.
      // Second factor / required enrolment / session — shared with every
      // other first-factor path (see LoginFlowService).
      return await this.loginFlow.continueAfterPrimaryAuth(
        realm,
        user,
        oauthParams,
        { primaryAmr: ['pwd'], rememberMe: !!b['rememberMe'] },
        req,
        res,
      );
    } catch (err: unknown) {
      // Only a message meant for the user (an HTTP 4xx, e.g. "Invalid
      // credentials" or the lockout notice) is shown. Anything else is an
      // internal error: log it, show a generic message, never its text.
      let errMessage: string;
      if (
        err instanceof HttpException &&
        (err.getStatus() < 500 ||
          err instanceof LoginCaptchaUnavailableException)
      ) {
        errMessage = err.message;
      } else {
        this.logger.error(
          `Sign-in failed with an internal error in realm "${realm.name}"`,
          err instanceof Error ? err.stack : String(err),
        );
        errMessage = serverText('msgSignInFailedTryAgain');
      }
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.LOGIN_ERROR,
        clientId: body.client_id,
        ipAddress: resolveClientIp(req),
        error: errMessage,
      });

      const params = new URLSearchParams();
      params.set('error', errMessage);
      for (const key of loginFormParamKeys()) {
        if (b[key]) params.set(key, b[key]);
      }
      // The next attempt needs a CAPTCHA (this IP or this account has had
      // enough failures): have the page show the widget.
      if (await this.loginCaptchaRequiredAfterFailure(realm, req, body)) {
        params.set('captcha', '1');
      }
      res.redirect(`/realms/${realm.name}/login?${params.toString()}`);
    }
  }

  /** Whether the sign-in after a failed one must solve a CAPTCHA. */
  private async loginCaptchaRequiredAfterFailure(
    realm: Realm,
    req: Request,
    body: LoginDto,
  ): Promise<boolean> {
    if (!realm.captchaOnLogin) return false;
    try {
      return await this.loginCaptcha.isRequiredFor(
        realm,
        resolveClientIp(req),
        typeof body.username === 'string' ? body.username : null,
      );
    } catch (err) {
      // Only decides whether the widget is shown: the next sign-in checks
      // again whether a CAPTCHA is required.
      this.logger.warn(
        `Could not tell whether sign-in needs a CAPTCHA in realm "${realm.name}": ${(err as Error).message}`,
      );
      return false;
    }
  }

  // ─── CUSTOM-FLOW EMAIL STEPS ───────────────────────────────

  /** Shown when a flow-only endpoint is reached without a sign-in. */
  private noSignInInProgress(realm: Realm, req: Request, res: Response) {
    res.status(400);
    this.themeRender.render(
      res,
      realm,
      'login',
      'error',
      {
        pageTitle: serverText('pageTitleSignInExpired'),
        errorTitle: serverText('pageTitleSignInExpired'),
        errorMessage: serverText('msgNoSignInInProgress'),
      },
      req,
    );
  }

  /** `email_otp` step: email a code to the identified user. */
  @Post('login/email-otp/send')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async sendFlowEmailOtp(
    @CurrentRealm() realm: Realm,
    @Body() body: CsrfOnlyDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    if (await this.flowRuntime.sendEmailOtp(realm, req, res)) return;
    this.noSignInInProgress(realm, req, res);
  }

  /** `email_otp` step: the code from the email. */
  @Post('login/email-otp')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async verifyFlowEmailOtp(
    @CurrentRealm() realm: Realm,
    @Body() body: EmailOtpDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    if (
      await this.flowRuntime.dispatch(
        realm,
        { endpoint: 'email_otp', code: body.code },
        req,
        res,
      )
    ) {
      return;
    }
    this.noSignInInProgress(realm, req, res);
  }

  /** `plugin` step: the fields an auth-provider plugin asks for. */
  @Post('login/plugin')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async verifyFlowPluginStep(
    @CurrentRealm() realm: Realm,
    @Body() body: PluginStepDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    // Only string values; the plugin's declaration picks the names.
    const fields: Record<string, string> = Object.create(null) as Record<
      string,
      string
    >;
    for (const [name, value] of Object.entries(body.fields ?? {})) {
      if (typeof value === 'string') fields[name] = value;
    }
    if (
      await this.flowRuntime.dispatch(
        realm,
        { endpoint: 'plugin', fields },
        req,
        res,
      )
    ) {
      return;
    }
    this.noSignInInProgress(realm, req, res);
  }

  /** `magic_link` step: email a sign-in link for this browser's sign-in. */
  @Post('login/magic-link/send')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async sendFlowMagicLink(
    @CurrentRealm() realm: Realm,
    @Body() body: MagicLinkSendDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    if (
      await this.flowRuntime.sendMagicLink(
        realm,
        { email: body.email },
        req,
        res,
      )
    ) {
      return;
    }
    this.noSignInInProgress(realm, req, res);
  }

  /**
   * `magic_link` step: the link from the email. A GET, as links are, so it
   * changes nothing unless this browser holds the sign-in that sent it.
   */
  @Get('login/magic-link')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async openFlowMagicLink(
    @CurrentRealm() realm: Realm,
    @Query('token') token: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    return this.flowRuntime.openMagicLink(
      realm,
      typeof token === 'string' ? token : undefined,
      req,
      res,
    );
  }

  // ─── MFA / TOTP ───────────────────────────────────────────

  @Get('totp')
  async showTotpForm(
    @CurrentRealm() realm: Realm,
    @Query('error') error: string,
    @Req() req: Request,
    @Res() res: Response,
    @Query('info') info?: string,
    @Query('method') method?: string,
  ) {
    if (
      await this.flowRuntime.showTotpPage(
        realm,
        { error, info, method },
        req,
        res,
      )
    ) {
      return;
    }
    const challengeToken = (
      req.cookies as Record<string, string | undefined>
    )?.[MFA_CHALLENGE_COOKIE];
    const challenge = challengeToken
      ? await this.mfaService.getMfaChallenge(challengeToken)
      : null;

    // Offer the factors this user actually has. SMS needs a provider to be
    // deliverable, email codes a verified address and email delivery;
    // without them, a user with only that factor falls back to recovery
    // codes.
    let hasTotp = true;
    let hasSms = false;
    let maskedPhone = '';
    let hasEmail = false;
    let maskedEmail = '';
    let hasWebAuthn = false;
    if (challenge && challenge.realmId === realm.id) {
      const factors = await this.mfaService.getEnrolledFactors(
        challenge.userId,
      );
      hasTotp = factors.includes('totp');
      if (factors.includes('sms') && SmsOtpService.canDeliver(realm)) {
        const phone = await this.smsOtp.getEnrolledPhone(challenge.userId);
        if (phone) {
          hasSms = true;
          maskedPhone = SmsOtpService.maskPhone(phone);
        }
      }
      if (factors.includes('email') && this.emailOtp) {
        const user = await this.loginService.findUserById(challenge.userId);
        if (user?.email && (await this.emailOtp.canDeliver(realm, user))) {
          hasEmail = true;
          maskedEmail = EmailOtpService.maskEmail(user.email);
        }
      }
      hasWebAuthn =
        factors.includes('webauthn') &&
        !!this.webAuthn &&
        webAuthnCountsAsSecondFactor(realm);
    }
    // The form shown first: the one asked for, else the authenticator app,
    // a security key, a texted code, an emailed code.
    const available = {
      totp: hasTotp,
      webauthn: hasWebAuthn,
      sms: hasSms,
      email: hasEmail,
    };
    const preferred = SECOND_FACTOR_FORMS.find(
      (m) => m === method && available[m],
    );
    const mode =
      preferred ?? SECOND_FACTOR_FORMS.find((m) => available[m]) ?? 'recovery';

    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'login',
      'totp',
      {
        pageTitle: serverText('pageTitleTwoFactor'),
        error: error ?? '',
        info: info ?? '',
        csrfToken,
        hasTotp,
        hasSms,
        hasEmail,
        hasWebAuthn,
        totpMode: mode === 'totp',
        smsMode: mode === 'sms',
        emailMode: mode === 'email',
        webauthnMode: mode === 'webauthn',
        recoveryOnly: mode === 'recovery',
        maskedPhone,
        maskedEmail,
      },
      req,
    );
  }

  /** The live second-factor challenge of this browser, or null. */
  private async currentMfaChallenge(realm: Realm, req: Request) {
    const challengeToken = (
      req.cookies as Record<string, string | undefined>
    )?.[MFA_CHALLENGE_COOKIE];
    const challenge = challengeToken
      ? await this.mfaService.getMfaChallenge(challengeToken)
      : null;
    if (!challengeToken || !challenge || challenge.realmId !== realm.id) {
      return null;
    }
    return { challengeToken, challenge };
  }

  /**
   * Email a sign-in code to a user who turned email codes on. A POST (with
   * CSRF), as for texted codes; the code is bound to this sign-in's
   * challenge, expires after 5 minutes, works once and is rate-limited per
   * sign-in and per user (EmailOtpService).
   */
  @Post('totp/email')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async sendTotpEmail(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const current = await this.currentMfaChallenge(realm, req);
    if (!current) {
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgMfaSessionExpired'))}`,
      );
    }
    const { challengeToken, challenge } = current;
    const user = await this.loginService.findUserById(challenge.userId);
    if (
      !user ||
      !this.emailOtp ||
      !(await this.mfaService.isEmailEnabled(user.id))
    ) {
      return res.redirect(
        `/realms/${realm.name}/totp?error=${encodeURIComponent(serverText('msgEmailCodeUnavailable'))}`,
      );
    }
    try {
      const sent = await this.emailOtp.send({
        realm,
        user,
        binding: emailOtpBinding('login', challengeToken),
      });
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.MFA_CHALLENGE,
        userId: user.id,
        ipAddress: resolveClientIp(req),
        details: { method: 'email' },
      });
      return res.redirect(
        `/realms/${realm.name}/totp?method=email&info=${encodeURIComponent(serverText('msgCodeSentTo', sent.maskedEmail))}`,
      );
    } catch (err) {
      if (err instanceof EmailOtpError) {
        return res.redirect(
          `/realms/${realm.name}/totp?method=email&error=${encodeURIComponent(err.message)}`,
        );
      }
      throw err;
    }
  }

  /**
   * WebAuthn options for answering the second-factor challenge with one of
   * the user's passkeys or security keys: only their own credentials are
   * allowed, and the challenge is bound to this sign-in's challenge token.
   * JSON for the page's script; a POST with the CSRF token.
   */
  @Post('totp/webauthn/options')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async totpWebAuthnOptions(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
  ) {
    this.validateCsrf(realm, body, req);
    const current = await this.currentMfaChallenge(realm, req);
    if (!current) {
      throw new BadRequestException(serverText('msgMfaSessionExpired'));
    }
    const { challengeToken, challenge } = current;
    if (
      !this.webAuthn ||
      !webAuthnCountsAsSecondFactor(realm) ||
      !(await this.webAuthn.hasCredentials(challenge.userId, realm.id))
    ) {
      throw new BadRequestException(serverText('msgSecurityKeyUnavailable'));
    }
    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.MFA_CHALLENGE,
      userId: challenge.userId,
      ipAddress: resolveClientIp(req),
      details: { method: 'webauthn' },
    });
    return this.webAuthn.generateAuthenticationOptions(
      realm,
      challenge.userId,
      webAuthnMfaBinding('login', challengeToken),
    );
  }

  /**
   * Text a sign-in code to the user's enrolled phone. A POST (with CSRF),
   * never a page load, so prefetching or reloading can't send messages; the
   * code is bound to this sign-in's challenge.
   */
  @Post('totp/sms')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async sendTotpSms(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    if (await this.flowRuntime.sendSmsCode(realm, req, res)) return;
    const challengeToken = (
      req.cookies as Record<string, string | undefined>
    )?.[MFA_CHALLENGE_COOKIE];
    const challenge = challengeToken
      ? await this.mfaService.getMfaChallenge(challengeToken)
      : null;
    if (!challengeToken || !challenge || challenge.realmId !== realm.id) {
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgMfaSessionExpired'))}`,
      );
    }

    try {
      const sent = await this.smsOtp.sendCode({
        realm,
        userId: challenge.userId,
        purpose: 'login',
        binding: challengeToken,
        ip: resolveClientIp(req),
      });
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.MFA_CHALLENGE,
        userId: challenge.userId,
        ipAddress: resolveClientIp(req),
      });
      return res.redirect(
        `/realms/${realm.name}/totp?method=sms&info=${encodeURIComponent(serverText('msgCodeSentTo', sent.maskedPhone))}`,
      );
    } catch (err) {
      if (err instanceof SmsOtpError) {
        return res.redirect(
          `/realms/${realm.name}/totp?method=sms&error=${encodeURIComponent(err.message)}`,
        );
      }
      throw err;
    }
  }

  @Post('totp')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async handleTotp(
    @CurrentRealm() realm: Realm,
    @Body() body: TotpDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    // A bound login runs this as its totp step (authenticator, texted or
    // recovery code).
    if (
      await this.flowRuntime.dispatch(
        realm,
        {
          endpoint: 'totp',
          code: body.code,
          recoveryCode: body.recoveryCode,
          smsCode: body.smsCode,
        },
        req,
        res,
      )
    ) {
      return;
    }
    const challengeToken = (
      req.cookies as Record<string, string | undefined>
    )?.[MFA_CHALLENGE_COOKIE];
    if (!challengeToken) {
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgMfaSessionExpired'))}`,
      );
    }

    // Validate challenge and track attempt count (does not consume the challenge)
    const challenge =
      await this.mfaService.validateMfaChallengeWithAttemptCheck(
        challengeToken,
      );
    if (!challenge) {
      res.clearCookie(MFA_CHALLENGE_COOKIE, {
        path: `/realms/${realm.name}`,
      });
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgMfaSessionExpiredOrAttempts'))}`,
      );
    }

    // Ensure the challenge was issued for this realm (prevents cross-realm token reuse)
    if (challenge.realmId !== realm.id) {
      this.logger.warn(
        `MFA cross-realm token use attempt: challenge realm ${challenge.realmId} used against realm ${realm.id}`,
      );
      res.clearCookie(MFA_CHALLENGE_COOKIE, {
        path: `/realms/${realm.name}`,
      });
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgMfaSessionExpired'))}`,
      );
    }

    // Rate limit, the factor itself, and the failure record and event.
    const webauthn = body.webauthnResponse
      ? parseWebAuthnAnswer(body.webauthnResponse)
      : undefined;
    const result = await this.secondFactorVerifier.verify(
      realm,
      challenge.userId,
      {
        code: body.code,
        recoveryCode: body.recoveryCode,
        smsCode: body.smsCode,
        emailCode: body.emailCode,
        webauthn,
      },
      challengeToken,
      resolveClientIp(req),
    );
    // Keep the user on the form they answered with.
    const retryMethod = body.smsCode
      ? '&method=sms'
      : body.emailCode
        ? '&method=email'
        : body.webauthnResponse
          ? '&method=webauthn'
          : '';
    if (!result.ok && result.reason === 'rate_limited') {
      return res.redirect(
        `/realms/${realm.name}/totp?error=${encodeURIComponent(serverText('msgTooManyFailedAttemptsLater'))}${retryMethod}`,
      );
    }
    if (!result.ok) {
      const errorMsg = result.tooManyAttempts
        ? serverText('msgTooManyFailedAttemptsLater')
        : serverText('msgInvalidCodeTryAgain');
      return res.redirect(
        `/realms/${realm.name}/totp?error=${encodeURIComponent(errorMsg)}${retryMethod}`,
      );
    }

    // MFA verified — claim the challenge and clear the cookie. Losing the
    // claim means a parallel request with the same code already signed in.
    const claimed = await this.mfaService.consumeMfaChallenge(challengeToken);
    res.clearCookie(MFA_CHALLENGE_COOKIE, {
      path: `/realms/${realm.name}`,
    });
    if (!claimed) {
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgMfaSessionExpired'))}`,
      );
    }

    // Reset TOTP failure tracking on successful verification
    await this.secondFactorVerifier.recordSuccess(
      realm,
      challenge.userId,
      resolveClientIp(req),
    );

    // MFA verified — complete login
    const user = await this.loginService.findUserById(challenge.userId);
    if (!user) {
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgUserNotFound'))}`,
      );
    }

    // First factor + TOTP completed — second factor satisfied (RFC 8176).
    return await this.loginFlow.completeLogin(
      realm,
      user,
      challenge.oauthParams ?? {},
      req,
      res,
      {
        acr: ACR_MFA,
        amr: amrForFactor(challenge.primaryAmr, result.factor),
      },
      { rememberMe: !!challenge.rememberMe },
    );
  }

  /**
   * Finish a sign-in that was paused for required-MFA enrolment. Reached from
   * the "Continue" button on the recovery-codes page once TOTP is active: the
   * user has now proven the password and the new authenticator, so the SSO
   * session is created at the MFA level and the original OAuth request resumes.
   */
  @Post('mfa-enrollment/continue')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async continueAfterMfaEnrollment(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const loginAgain = (message: string) => {
      res.clearCookie(MFA_ENROLLMENT_COOKIE, { path: `/realms/${realm.name}` });
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(message)}`,
      );
    };

    const token = (req.cookies as Record<string, string | undefined>)?.[
      MFA_ENROLLMENT_COOKIE
    ];
    const enrollment = token
      ? await this.mfaService.consumeVerifiedMfaEnrollment(token)
      : null;
    if (!enrollment || enrollment.realmId !== realm.id) {
      return loginAgain(serverText('msgSignInExpiredAgain'));
    }
    if (enrollment.authnTxnId) {
      // A detour of a custom-flow login: the flow goes on from here.
      res.clearCookie(MFA_ENROLLMENT_COOKIE, { path: `/realms/${realm.name}` });
      return this.flowRuntime.resumeAfterEnrolment(realm, enrollment, req, res);
    }

    const user = await this.loginService.findUserById(enrollment.userId);
    if (
      !user ||
      !user.enabled ||
      !(await this.mfaService.isMfaEnabled(user.id))
    ) {
      return loginAgain(serverText('msgPleaseSignInAgain'));
    }

    res.clearCookie(MFA_ENROLLMENT_COOKIE, { path: `/realms/${realm.name}` });
    return await this.loginFlow.completeLogin(
      realm,
      user,
      enrollment.oauthParams ?? {},
      req,
      res,
      {
        acr: ACR_MFA,
        amr: amrForFactor(enrollment.primaryAmr, enrollment.factor),
      },
      { rememberMe: enrollment.rememberMe },
    );
  }

  // ─── CHANGE PASSWORD (forced) ─────────────────────────────

  @Get('change-password')
  showChangePasswordForm(
    @CurrentRealm() realm: Realm,
    @Query() query: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const policyHints: string[] = [];
    if (realm.passwordMinLength > 1)
      policyHints.push(
        serverText('policyHintMinLength', realm.passwordMinLength),
      );
    if (realm.passwordRequireUppercase)
      policyHints.push(serverText('policyHintUppercase'));
    if (realm.passwordRequireLowercase)
      policyHints.push(serverText('policyHintLowercase'));
    if (realm.passwordRequireDigits)
      policyHints.push(serverText('policyHintDigit'));
    if (realm.passwordRequireSpecialChars)
      policyHints.push(serverText('policyHintSpecial'));

    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'login',
      'change-password',
      {
        pageTitle: serverText('pageTitleChangePassword'),
        token: query['token'] ?? '',
        error: query['error'] ?? '',
        info: query['info'] ?? '',
        policyHints: policyHints.length > 0 ? policyHints : null,
        passwordMinLength: passwordInputMinLength(realm),
        csrfToken,
      },
      req,
    );
  }

  @Post('change-password')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async handleChangePassword(
    @CurrentRealm() realm: Realm,
    @Body() body: ChangePasswordDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const token = body.token;
    const currentPassword = body.currentPassword;
    const newPassword = body.newPassword;
    const confirmPassword = body.confirmPassword;

    const redirectBase = `/realms/${realm.name}/change-password?token=${token ?? ''}`;

    if (!token || !currentPassword || !newPassword) {
      return res.redirect(
        `${redirectBase}&error=${encodeURIComponent(serverText('msgAllFieldsRequired'))}`,
      );
    }

    if (newPassword !== confirmPassword) {
      return res.redirect(
        `${redirectBase}&error=${encodeURIComponent(serverText('msgNewPasswordsMismatch'))}`,
      );
    }

    // Validate token
    const tokenHash = this.crypto.sha256(token);
    const record = await this.prisma.verificationToken.findUnique({
      where: { tokenHash, user: { realmId: realm.id } },
    });
    if (
      !record ||
      record.type !== 'change_password' ||
      record.expiresAt < new Date()
    ) {
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgChangePasswordSessionExpired'))}`,
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: record.userId },
    });
    if (!user || !user.passwordHash) {
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgUserNotFound'))}`,
      );
    }

    // Verify current password
    const valid = await this.passwords.verifyUserPassword(
      user,
      currentPassword,
    );
    if (!valid) {
      return res.redirect(
        `${redirectBase}&error=${encodeURIComponent(serverText('msgCurrentPasswordIncorrect'))}`,
      );
    }

    // Validate new password against policy
    const validation = await this.passwordPolicyService.validate(
      realm,
      newPassword,
    );
    if (!validation.valid) {
      return res.redirect(
        `${redirectBase}&error=${encodeURIComponent(validation.errors.join('. '))}`,
      );
    }

    // Check password history
    if (realm.passwordHistoryCount > 0) {
      const inHistory = await this.passwordPolicyService.checkHistory(
        user.id,
        realm.id,
        newPassword,
        realm.passwordHistoryCount,
      );
      if (inHistory) {
        return res.redirect(
          `${redirectBase}&error=${encodeURIComponent(serverText('msgPasswordUsedRecently'))}`,
        );
      }
    }

    // Update password
    const passwordHash = await this.crypto.hashPassword(newPassword);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, passwordChangedAt: new Date() },
    });

    // Record history, with the replaced hash if it was not in it yet.
    await this.passwordPolicyService.recordHistory(
      user.id,
      realm.id,
      passwordHash,
      realm.passwordHistoryCount,
      user,
    );

    // Consume the token
    await this.prisma.verificationToken.delete({ where: { id: record.id } });

    // Every password change ends the sessions opened with the old password.
    // The user is between the first factor and a session here, so there is
    // no session of theirs to keep; the resumed sign-in creates a new one.
    await this.sessions.revokeAllUserSessions(realm, user.id);

    const info = encodeURIComponent(serverText('msgPasswordChangedSignIn'));
    const resume = await this.primaryAuthGates.takePasswordChangeResume(
      token,
      realm.id,
      user.id,
    );
    const updated = resume
      ? await this.loginService.findUserById(user.id)
      : null;
    if (!resume || !updated?.enabled) {
      return res.redirect(`/realms/${realm.name}/login?info=${info}`);
    }
    return this.resumeAfterPasswordChange(realm, updated, resume, req, res);
  }

  /**
   * The sign-in an expired password interrupted goes on once the password
   * is changed: the user proved the old password and chose a new one, so it
   * continues after the first factor (second factor, required enrolment,
   * consent, the code), with the OAuth request kept server-side. Where the
   * login is bound to a custom flow, the built-in path may not finish it:
   * it starts again through the authorization endpoint instead.
   */
  private async resumeAfterPasswordChange(
    realm: Realm,
    user: User,
    resume: PasswordChangeResume,
    req: Request,
    res: Response,
  ) {
    const info = encodeURIComponent(serverText('msgPasswordChangedSignIn'));
    const { oauthParams } = resume;
    let client: Client | null = null;
    if (oauthParams['client_id']) {
      try {
        client = await this.oauthService.validateAuthRequest(
          realm,
          oauthParams as unknown as AuthorizeParams,
        );
      } catch {
        return res.redirect(`/realms/${realm.name}/login?info=${info}`);
      }
    }
    const binding = await this.flowRuntime.resolveBinding(realm, client);
    if (binding.kind !== 'legacy') {
      return res.redirect(
        client
          ? `/realms/${realm.name}/protocol/openid-connect/auth?${new URLSearchParams(oauthParams).toString()}`
          : `/realms/${realm.name}/login?info=${info}`,
      );
    }
    return this.loginFlow.continueAfterPrimaryAuth(
      realm,
      user,
      oauthParams,
      { primaryAmr: ['pwd'], rememberMe: resume.rememberMe },
      req,
      res,
    );
  }

  // ─── CONSENT ────────────────────────────────────────────

  @Get('consent')
  async showConsentForm(
    @CurrentRealm() realm: Realm,
    @Query('req') reqId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!reqId) {
      throw new BadRequestException('Missing consent request ID');
    }

    const consentReq = await this.consentService.getConsentRequest(reqId);
    if (!consentReq) {
      throw new BadRequestException('Consent request expired or invalid');
    }

    const newReqId = await this.consentService.storeConsentRequest(consentReq);

    const scopeDescriptions = consentReq.scopes.map(
      (s) => SCOPE_DESCRIPTIONS[s] ?? s,
    );

    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'login',
      'consent',
      {
        pageTitle: serverText('pageTitleGrantAccess'),
        clientName: consentReq.clientName,
        scopes: scopeDescriptions,
        authReqId: newReqId,
        csrfToken,
      },
      req,
    );
  }

  @Post('consent')
  async handleConsent(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const reqId = body['auth_req_id'];
    if (!reqId) {
      throw new BadRequestException('Missing consent request ID');
    }

    const consentReq = await this.consentService.getConsentRequest(reqId);
    if (!consentReq) {
      throw new BadRequestException('Consent request expired or invalid');
    }

    if (body['action'] === 'deny') {
      const params = consentReq.oauthParams;
      return sendAuthorizationResponse(
        res,
        realm,
        this.themeRender,
        authorizationResponse(
          params['redirect_uri'],
          params['response_mode'],
          {
            error: 'access_denied',
            error_description: 'User denied the consent request',
          },
          params['state'],
        ),
      );
    }

    await this.consentService.grantConsent(
      realm.id,
      consentReq.userId,
      consentReq.clientId,
      consentReq.scopes,
    );

    const user = await this.loginService.findUserById(consentReq.userId);
    if (!user) {
      throw new BadRequestException('User not found');
    }

    const result = await this.oauthService.authorizeWithUser(
      realm,
      user,
      consentReq.oauthParams as unknown as AuthorizeParams,
      // Preserve the auth context established before the consent screen so the
      // issued code carries the real acr/amr (not a defaulted password level).
      {
        acr: consentReq.satisfiedAcr,
        amr: consentReq.amr,
        authTime: consentReq.authTime
          ? new Date(consentReq.authTime)
          : undefined,
      },
    );

    sendAuthorizationResponse(res, realm, this.themeRender, result);
  }

  // ─── REGISTRATION ──────────────────────────────────────

  @Get('register')
  async showRegistrationForm(
    @CurrentRealm() realm: Realm,
    @Query() query: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!realm.registrationAllowed) {
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgRegistrationNotAllowed'))}`,
      );
    }

    // "Must contain a, b, c", put together in the page's language.
    const hints: ThemeMessage[] = [];
    if (realm.passwordMinLength > 1)
      hints.push(
        themeMessage('registerHintMinLength', realm.passwordMinLength),
      );
    if (realm.passwordRequireUppercase)
      hints.push(themeMessage('registerHintUppercase'));
    if (realm.passwordRequireLowercase)
      hints.push(themeMessage('registerHintLowercase'));
    if (realm.passwordRequireDigits)
      hints.push(themeMessage('registerHintDigit'));
    if (realm.passwordRequireSpecialChars)
      hints.push(themeMessage('registerHintSpecial'));

    const customAttributes =
      await this.customAttributesService.getRegistrationAttributes(realm.id);

    const csrfToken = this.setCsrfCookie(realm, res);
    // With CAPTCHA on, the page renders the realm provider's widget and its
    // CSP admits exactly that provider's origins (this page only).
    const captcha = captchaWidget(realm);
    this.themeRender.render(
      res,
      realm,
      'login',
      'register',
      {
        pageTitle: serverText('pageTitleCreateAccount'),
        captcha,
        passwordMinLength: passwordInputMinLength(realm),
        passwordHint: hints.length
          ? themeMessage('registerHintMustContain', hints)
          : '',
        username: query['username'] ?? '',
        email: query['email'] ?? '',
        firstName: query['firstName'] ?? '',
        lastName: query['lastName'] ?? '',
        error: query['error'] ?? '',
        info: query['info'] ?? '',
        client_id: query['client_id'] ?? '',
        redirect_uri: query['redirect_uri'] ?? '',
        response_type: query['response_type'] ?? '',
        response_mode: query['response_mode'] ?? '',
        scope: query['scope'] ?? '',
        state: query['state'] ?? '',
        nonce: query['nonce'] ?? '',
        code_challenge: query['code_challenge'] ?? '',
        code_challenge_method: query['code_challenge_method'] ?? '',
        prompt: query['prompt'] ?? '',
        resource: query['resource'] ?? '',
        dpop_jkt: query['dpop_jkt'] ?? '',
        acr_values: isEnforceAcrOnFreshLoginEnabled()
          ? (query['acr_values'] ?? '')
          : '',
        claims: isEnforceAcrOnFreshLoginEnabled()
          ? (query['claims'] ?? '')
          : '',
        customAttributes: customAttributes.map((a) => ({
          name: a.name,
          displayName: a.displayName,
          type: a.type,
          required: a.required,
          options: a.options ?? [],
          value: query[`attr_${a.name}`] ?? '',
        })),
        termsOfServiceUrl: realm.termsOfServiceUrl ?? null,
        registrationApprovalRequired:
          realm.registrationApprovalRequired ?? false,
        csrfToken,
      },
      req,
      captcha ? { cspSources: captchaCspSources(captcha.provider) } : undefined,
    );
  }

  @Post('register')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async handleRegistration(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    if (!realm.registrationAllowed) {
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgRegistrationNotAllowed'))}`,
      );
    }

    const username = (body['username'] ?? '').trim();
    const email = (body['email'] ?? '').trim();
    const firstName = (body['firstName'] ?? '').trim();
    const lastName = (body['lastName'] ?? '').trim();
    const password = body['password'] ?? '';
    const confirmPassword = body['confirmPassword'] ?? '';

    // Preserve OAuth params through registration redirects
    const oauthParams = loginFormParamKeys()
      .filter((p) => body[p])
      .map((p) => `${p}=${encodeURIComponent(body[p])}`)
      .join('&');
    const oauthSuffix = oauthParams ? `&${oauthParams}` : '';

    const preserveFields = oauthSuffix;

    if (!username || username.length < 2) {
      return res.redirect(
        `/realms/${realm.name}/register?error=${encodeURIComponent(serverText('msgUsernameTooShort'))}${preserveFields}`,
      );
    }

    const htmlPattern = /[<>]/;
    if (
      htmlPattern.test(username) ||
      htmlPattern.test(firstName) ||
      htmlPattern.test(lastName)
    ) {
      return res.redirect(
        `/realms/${realm.name}/register?error=${encodeURIComponent(serverText('msgNoHtmlInFields'))}${preserveFields}`,
      );
    }

    if (!email) {
      return res.redirect(
        `/realms/${realm.name}/register?error=${encodeURIComponent(serverText('msgEmailRequired'))}${preserveFields}`,
      );
    }

    // Check allowed email domains
    if (realm.allowedEmailDomains.length > 0) {
      const domain = emailDomain(email) ?? '';
      const allowed = realm.allowedEmailDomains.map((d: string) =>
        d.toLowerCase(),
      );
      if (!allowed.includes(domain)) {
        return res.redirect(
          `/realms/${realm.name}/register?error=${encodeURIComponent(serverText('msgEmailDomainNotAllowed', allowed.join(', ')))}${preserveFields}`,
        );
      }
    }

    // Terms of service acceptance
    if (realm.termsOfServiceUrl && !body['terms_accepted']) {
      return res.redirect(
        `/realms/${realm.name}/register?error=${encodeURIComponent(serverText('msgAcceptTerms'))}${preserveFields}`,
      );
    }

    if (!password) {
      return res.redirect(
        `/realms/${realm.name}/register?error=${encodeURIComponent(serverText('msgPasswordRequired'))}${preserveFields}`,
      );
    }

    if (password !== confirmPassword) {
      return res.redirect(
        `/realms/${realm.name}/register?error=${encodeURIComponent(serverText('msgPasswordsMismatch'))}${preserveFields}`,
      );
    }

    // Validate against password policy
    const validation = await this.passwordPolicyService.validate(
      realm,
      password,
    );
    if (!validation.valid) {
      return res.redirect(
        `/realms/${realm.name}/register?error=${encodeURIComponent(validation.errors.join('. '))}${preserveFields}`,
      );
    }

    // Validate required custom attributes before creating the user
    const registrationAttributes =
      await this.customAttributesService.getRegistrationAttributes(realm.id);
    for (const attr of registrationAttributes) {
      const value = (body[`attr_${attr.name}`] ?? '').trim();
      if (attr.required && !value) {
        return res.redirect(
          `/realms/${realm.name}/register?error=${encodeURIComponent(serverText('msgFieldRequired', attr.displayName))}${preserveFields}`,
        );
      }
    }

    // CAPTCHA, before any account lookup or write. The token field follows
    // the realm's provider, never whichever field the request happens to send.
    if (realm.captchaEnabled) {
      const tokenField = isCaptchaProvider(realm.captchaProvider)
        ? CAPTCHA_TOKEN_FIELD[realm.captchaProvider]
        : undefined;
      const token = tokenField ? body[tokenField] : undefined;
      try {
        await this.captcha.verifyForRealm(realm, token, {
          action: 'register',
          remoteIp: resolveClientIp(req),
          expectedHostname: this.hostedHostname(),
        });
      } catch (err) {
        if (!(err instanceof HttpException)) throw err;
        return res.redirect(
          `/realms/${realm.name}/register?error=${encodeURIComponent(err.message)}${preserveFields}`,
        );
      }
    }

    // Check for duplicate username or email — use a generic message to prevent enumeration
    const existingByUsername = await this.prisma.user.findUnique({
      where: { realmId_username: { realmId: realm.id, username } },
    });
    const existingByEmail = await this.prisma.user.findUnique({
      where: { realmId_email: { realmId: realm.id, email } },
    });
    if (existingByUsername || existingByEmail) {
      return res.redirect(
        `/realms/${realm.name}/register?error=${encodeURIComponent(serverText('msgAccountExists'))}${preserveFields}`,
      );
    }

    // If approval is required, create user as disabled
    const requiresApproval = realm.registrationApprovalRequired === true;

    // A realm whose WRITABLE LDAP provider syncs registrations: the entry
    // is created first, with the password (kept only there).
    let entry: CreatedLdapEntry | null = null;
    if (this.ldapWrite) {
      try {
        entry = await this.ldapWrite.createEntry(
          realm.id,
          { username, email, firstName, lastName },
          password,
        );
      } catch (err) {
        this.logger.warn(
          `Registration of '${username}' not written to LDAP: ${(err as Error).message}`,
        );
        const message =
          err instanceof LdapOperationError &&
          err.code === LDAP_ENTRY_ALREADY_EXISTS
            ? serverText('msgAccountExists')
            : serverText('msgDirectoryUpdateFailed');
        return res.redirect(
          `/realms/${realm.name}/register?error=${encodeURIComponent(message)}${preserveFields}`,
        );
      }
    }

    // Create user
    const passwordHash = entry
      ? null
      : await this.crypto.hashPassword(password);
    let user;
    try {
      user = await this.prisma.user.create({
        data: {
          realmId: realm.id,
          username,
          email,
          firstName: firstName || undefined,
          lastName: lastName || undefined,
          enabled: !requiresApproval,
          passwordHash,
          passwordChangedAt: passwordHash ? new Date() : null,
          // The language picked on these pages, if any (as Keycloak does).
          locale: this.i18n?.chosenLocale(req, realm) ?? undefined,
          ...(entry
            ? {
                federationLink: entry.federationId,
                federationExternalId: entry.externalId,
              }
            : {}),
        },
      });
    } catch (error) {
      await entry?.undo();
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return res.redirect(
          `/realms/${realm.name}/register?error=${encodeURIComponent(serverText('msgAccountExists'))}${preserveFields}`,
        );
      }
      throw error;
    }

    // Record password history
    if (passwordHash && realm.passwordHistoryCount > 0) {
      await this.passwordPolicyService.recordHistory(
        user.id,
        realm.id,
        passwordHash,
        realm.passwordHistoryCount,
      );
    }

    // Save custom attribute values
    try {
      await this.customAttributesService.validateAndSaveRegistrationAttributes(
        realm,
        user.id,
        body,
      );
    } catch {
      // If attribute saving fails, clean up the user and redirect with error
      await this.prisma.user
        .delete({ where: { id: user.id } })
        .catch(() => undefined);
      await entry?.undo();
      return res.redirect(
        `/realms/${realm.name}/register?error=${encodeURIComponent(serverText('msgSaveAttributesFailed'))}${preserveFields}`,
      );
    }

    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.REGISTER,
      userId: user.id,
    });

    // Send verification email
    if (email) {
      try {
        const configured = await this.emailService.isConfigured(realm.name);
        if (configured) {
          const rawToken = await this.verificationService.createToken(
            user.id,
            'email_verification',
            86400,
          );
          const baseUrl = this.config.get<string>(
            'BASE_URL',
            'http://localhost:3000',
          );
          const verifyUrl = `${baseUrl}/realms/${realm.name}/verify-email?token=${rawToken}`;

          const fullRealm = await this.prisma.realm.findUnique({
            where: { name: realm.name },
          });
          if (fullRealm) {
            const locale = await this.themeEmail.localeFor(fullRealm, {
              locale: user.locale ?? null,
            });
            const subject = this.themeEmail.getSubject(
              fullRealm,
              'verifyEmailSubject',
              locale,
            );
            const html = this.themeEmail.renderEmail(
              fullRealm,
              'verify-email',
              { verifyUrl },
              locale,
            );
            await this.emailService.sendEmail(realm.name, email, subject, html);
          }
        }
      } catch {
        // Don't block registration if email fails
      }
    }

    let message: string;
    if (requiresApproval) {
      message = serverText('msgAccountCreatedPendingApproval');
    } else if (realm.requireEmailVerification) {
      message = serverText('msgAccountCreatedVerifyEmail');
    } else {
      message = serverText('msgAccountCreated');
    }
    const info = encodeURIComponent(message);
    res.redirect(`/realms/${realm.name}/login?info=${info}${oauthSuffix}`);
  }

  // ─── EMAIL VERIFICATION ─────────────────────────────────

  @Get('verify-email')
  async verifyEmail(
    @CurrentRealm() realm: Realm,
    @Query('token') token: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!token) {
      return this.themeRender.render(
        res,
        realm,
        'login',
        'verify-email',
        {
          pageTitle: serverText('pageTitleEmailVerification'),
          success: false,
          error: serverText('msgMissingVerificationToken'),
        },
        req,
      );
    }

    const result = await this.verificationService.validateToken(
      token,
      'email_verification',
      realm.id,
    );
    if (!result) {
      return this.themeRender.render(
        res,
        realm,
        'login',
        'verify-email',
        {
          pageTitle: serverText('pageTitleEmailVerification'),
          success: false,
          error: serverText('msgVerificationLinkInvalid'),
        },
        req,
      );
    }

    const verified = await this.prisma.user.update({
      where: { id: result.userId },
      data: { emailVerified: true },
    });
    // A proven address in an organization's verified domain makes the user
    // a member, where the organization auto-assigns members.
    await this.homeRealm.autoAssignUserByEmailDomain(realm.id, verified);

    this.themeRender.render(
      res,
      realm,
      'login',
      'verify-email',
      {
        pageTitle: serverText('pageTitleEmailVerification'),
        success: true,
      },
      req,
    );
  }

  // ─── FORGOT / RESET PASSWORD ────────────────────────────

  @Get('forgot-password')
  showForgotPasswordForm(
    @CurrentRealm() realm: Realm,
    @Query() query: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const csrfToken = this.setCsrfCookie(realm, res);
    // With captchaOnResetPassword the page always shows the widget.
    const captcha = realm.captchaOnResetPassword
      ? captchaProviderWidget(realm)
      : null;
    this.themeRender.render(
      res,
      realm,
      'login',
      'forgot-password',
      {
        pageTitle: serverText('pageTitleForgotPassword'),
        captcha,
        info: query['info'] ?? '',
        error: query['error'] ?? '',
        csrfToken,
      },
      req,
      captcha ? { cspSources: captchaCspSources(captcha.provider) } : undefined,
    );
  }

  @Post('forgot-password')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async handleForgotPassword(
    @CurrentRealm() realm: Realm,
    @Body() body: ForgotPasswordDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const email = body.email;
    const successMessage = encodeURIComponent(
      serverText('msgPasswordResetSent'),
    );

    // CAPTCHA (captchaOnResetPassword), before any account lookup. Its
    // answer never depends on the address, so it reveals nothing.
    if (realm.captchaOnResetPassword) {
      try {
        await this.captcha.verifyToken(realm, captchaTokenFrom(realm, body), {
          action: CAPTCHA_ACTION_RESET_PASSWORD,
          remoteIp: resolveClientIp(req),
          expectedHostname: this.hostedHostname(),
          unavailableMessage: RESET_CAPTCHA_UNAVAILABLE_MESSAGE,
        });
      } catch (err) {
        if (!(err instanceof HttpException)) throw err;
        return res.redirect(
          `/realms/${realm.name}/forgot-password?error=${encodeURIComponent(err.message)}`,
        );
      }
    }

    if (email) {
      const user = await this.prisma.user.findUnique({
        where: { realmId_email: { realmId: realm.id, email } },
      });

      if (user) {
        try {
          const configured = await this.emailService.isConfigured(realm.name);
          if (configured) {
            // At most one reset email a minute per user: the response is
            // the same either way, so this reveals nothing.
            const rawToken =
              await this.verificationService.createTokenUnlessRecent(
                user.id,
                'password_reset',
                3600,
              );
            if (rawToken === null) {
              return res.redirect(
                `/realms/${realm.name}/forgot-password?info=${successMessage}`,
              );
            }
            const baseUrl = this.config.get<string>(
              'BASE_URL',
              'http://localhost:3000',
            );
            const resetUrl = `${baseUrl}/realms/${realm.name}/reset-password?token=${rawToken}`;

            const fullRealm = await this.prisma.realm.findUnique({
              where: { name: realm.name },
            });
            if (fullRealm) {
              const locale = await this.themeEmail.localeFor(fullRealm, {
                locale: user.locale ?? null,
              });
              const subject = this.themeEmail.getSubject(
                fullRealm,
                'resetPasswordSubject',
                locale,
              );
              const html = this.themeEmail.renderEmail(
                fullRealm,
                'reset-password',
                { resetUrl },
                locale,
              );
              await this.emailService.sendEmail(
                realm.name,
                email,
                subject,
                html,
              );
            }
          }
        } catch {
          // Don't reveal email sending errors to the user
        }
      }
    }

    res.redirect(
      `/realms/${realm.name}/forgot-password?info=${successMessage}`,
    );
  }

  @Get('reset-password')
  async showResetPasswordForm(
    @CurrentRealm() realm: Realm,
    @Query('token') token: string,
    @Query('error') error: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!token) {
      return this.themeRender.render(
        res,
        realm,
        'login',
        'reset-password',
        {
          pageTitle: serverText('pageTitleResetPassword'),
          error: serverText('msgMissingResetToken'),
          token: '',
        },
        req,
      );
    }

    const tokenHash = this.crypto.sha256(token);
    const record = await this.prisma.verificationToken.findUnique({
      where: { tokenHash, user: { realmId: realm.id } },
    });

    if (
      !record ||
      record.type !== 'password_reset' ||
      record.expiresAt < new Date()
    ) {
      return this.themeRender.render(
        res,
        realm,
        'login',
        'reset-password',
        {
          pageTitle: serverText('pageTitleResetPassword'),
          error: serverText('msgResetLinkInvalid'),
          token: '',
        },
        req,
      );
    }

    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'login',
      'reset-password',
      {
        pageTitle: serverText('pageTitleResetPassword'),
        token,
        error: error ?? '',
        passwordMinLength: passwordInputMinLength(realm),
        csrfToken,
      },
      req,
    );
  }

  @Post('reset-password')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async handleResetPassword(
    @CurrentRealm() realm: Realm,
    @Body() body: ResetPasswordDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const token = body.token;
    const password = body.password;
    const confirmPassword = body.confirmPassword;

    if (!token || !password) {
      return res.redirect(
        `/realms/${realm.name}/reset-password?token=${token ?? ''}&error=${encodeURIComponent(serverText('msgMissingRequiredFields'))}`,
      );
    }

    if (password !== confirmPassword) {
      return res.redirect(
        `/realms/${realm.name}/reset-password?token=${token}&error=${encodeURIComponent(serverText('msgPasswordsMismatch'))}`,
      );
    }

    // Validate against password policy
    const validation = await this.passwordPolicyService.validate(
      realm,
      password,
    );
    if (!validation.valid) {
      return res.redirect(
        `/realms/${realm.name}/reset-password?token=${token}&error=${encodeURIComponent(validation.errors.join('. '))}`,
      );
    }

    // Password history applies to a reset as to any other change. Checked
    // before the link is used up, so the user can pick another password
    // with the same link.
    if (realm.passwordHistoryCount > 0) {
      const pending = await this.verificationService.peekToken(
        token,
        'password_reset',
        realm.id,
      );
      if (
        pending &&
        (await this.passwordPolicyService.checkHistory(
          pending.userId,
          realm.id,
          password,
          realm.passwordHistoryCount,
        ))
      ) {
        return res.redirect(
          `/realms/${realm.name}/reset-password?token=${encodeURIComponent(token)}&error=${encodeURIComponent(serverText('msgPasswordUsedRecently'))}`,
        );
      }
    }

    const result = await this.verificationService.validateToken(
      token,
      'password_reset',
      realm.id,
    );
    if (!result) {
      return res.redirect(
        `/realms/${realm.name}/reset-password?error=${encodeURIComponent(serverText('msgResetLinkInvalid'))}`,
      );
    }

    // The hash being replaced, for the password history.
    const previous = await this.prisma.user.findUnique({
      where: { id: result.userId },
      select: {
        id: true,
        username: true,
        federationLink: true,
        federationExternalId: true,
        passwordHash: true,
        passwordAlgorithm: true,
      },
    });

    // A user of a WRITABLE LDAP provider: the new password is set in LDAP,
    // never stored here. If LDAP refuses it, nothing changes (the link is
    // used up: the user asks for another).
    if (
      previous?.federationLink &&
      !previous.passwordHash &&
      this.ldapWrite &&
      (await this.ldapWrite.writableProvider(previous))
    ) {
      try {
        await this.ldapWrite.writePassword(previous, password);
      } catch (err) {
        this.logger.warn(
          `Password reset of user ${previous.id} not written to LDAP: ${(err as Error).message}`,
        );
        return res.redirect(
          `/realms/${realm.name}/forgot-password?error=${encodeURIComponent(serverText('msgDirectoryUpdateFailed'))}`,
        );
      }
      await this.sessions.revokeAllUserSessions(realm, previous.id);
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.PASSWORD_RESET,
        userId: previous.id,
      });
      const done = encodeURIComponent(serverText('msgPasswordResetDone'));
      return res.redirect(`/realms/${realm.name}/login?info=${done}`);
    }

    const passwordHash = await this.crypto.hashPassword(password);
    await this.prisma.user.update({
      where: { id: result.userId },
      data: { passwordHash, passwordChangedAt: new Date() },
    });

    // A reset means the old password may be known to someone else: end every
    // session that was opened with it (ASVS 5.0 V7.4.3). The person resetting
    // is not signed in, so there is no session of theirs to keep.
    await this.sessions.revokeAllUserSessions(realm, result.userId);

    // Record password history, with the replaced hash if it was not in it
    // yet (an imported password, say).
    if (previous) {
      await this.passwordPolicyService.recordHistory(
        result.userId,
        realm.id,
        passwordHash,
        realm.passwordHistoryCount,
        previous,
      );
    }

    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.PASSWORD_RESET,
      userId: result.userId,
    });

    const info = encodeURIComponent(serverText('msgPasswordResetDone'));
    res.redirect(`/realms/${realm.name}/login?info=${info}`);
  }
}
