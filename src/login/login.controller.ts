import { MCP_WRITE, MCP_DESCRIPTIONS } from '../mcp/mcp-config.js';
import { emailEquals, writeWithUniqueEmail } from '../users/user-email.js';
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
  UseFilters,
  UseGuards,
  Query,
  Body,
  Req,
  Res,
  BadRequestException,
  ConflictException,
  HttpException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isEmail, isUUID } from 'class-validator';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Prisma, type Client, type Realm, type User } from '@prisma/client';
import {
  MFA_CHALLENGE_COOKIE,
  MFA_ENROLLMENT_COOKIE,
  SESSION_COOKIE,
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
import { HostedMfaErrorFilter } from './hosted-mfa-error.filter.js';
import { OAuthService } from '../oauth/oauth.service.js';
import { ConsentService } from '../consent/consent.service.js';
import {
  EMAIL_VERIFICATION_TTL_SECONDS,
  PASSWORD_RESET_TTL_SECONDS,
  VerificationService,
} from '../verification/verification.service.js';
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
import {
  CustomAttributesService,
  registrationAttributeValue,
} from '../custom-attributes/custom-attributes.service.js';
import {
  PrimaryAuthGatesService,
  type PasswordChangeResume,
} from './primary-auth-gates.service.js';
import { SecondFactorVerifier } from './second-factor-verifier.service.js';
import {
  CsrfService,
  HostedCsrfException,
} from '../common/csrf/csrf.service.js';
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
import { RegistrationService } from '../registration/registration.service.js';
import { findUserByEmail } from './login-identifier.js';
import { mfaRestartParams, sendMfaFailure } from './hosted-oauth.js';
import { describeScopes } from '../consent/scope-descriptions.js';

/** The second-factor page's forms, in the order one is picked by default. */
const MAIL_RESUME_COOKIE = 'IDENPLANE_MAIL_RESUME';
const MAIL_RESUME_MAX_LENGTH = 3800;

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
    private readonly registration: RegistrationService,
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

  private oauthParams(fields: Record<string, unknown>) {
    return pickOAuthParams(fields ?? {}, loginFormParamKeys());
  }

  private hostedUrl(
    realm: Realm,
    page: string,
    fields: Record<string, string> = {},
  ): string {
    const query = new URLSearchParams(fields).toString();
    return `/realms/${realm.name}/${page}${query ? `?${query}` : ''}`;
  }

  /**
   * The mail URL carries an opaque reference. The OAuth request stays in
   * the browser that asked for the email, including its PKCE parameters.
   */
  private rememberEmailOAuth(
    realm: Realm,
    fields: Record<string, unknown>,
    res: Response,
    ttlSeconds: number,
  ): string {
    const oauth = this.oauthParams(fields);
    if (!oauth.client_id) return '';
    const resume = randomUUID();
    const query = new URLSearchParams(oauth);
    const value = this.crypto.encrypt(
      `mail-resume:${realm.id}:${resume}:${query.toString()}`,
    );
    if (encodeURIComponent(value).length > MAIL_RESUME_MAX_LENGTH) return '';
    res.cookie(MAIL_RESUME_COOKIE, value, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: `/realms/${realm.name}`,
      maxAge: ttlSeconds * 1000,
    });
    return `&resume=${encodeURIComponent(resume)}`;
  }

  private emailResume(req: Request): Record<string, string> {
    const resume = req.query?.['resume'];
    return typeof resume === 'string' && isUUID(resume, '4') ? { resume } : {};
  }

  private emailOAuth(
    realm: Realm,
    req: Request,
    res?: Response,
  ): Record<string, string> {
    const { resume } = this.emailResume(req);
    const cookie: unknown = req.cookies?.[MAIL_RESUME_COOKIE];
    if (
      !resume ||
      typeof cookie !== 'string' ||
      cookie.length > MAIL_RESUME_MAX_LENGTH
    ) {
      return {};
    }
    const prefix = `mail-resume:${realm.id}:${resume}:`;
    const opened = this.crypto.open(cookie);
    if (!opened?.plaintext.startsWith(prefix)) return {};
    if (res) {
      res.clearCookie(MAIL_RESUME_COOKIE, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: `/realms/${realm.name}`,
      });
    }
    const query = new URLSearchParams(opened.plaintext.slice(prefix.length));
    return this.oauthParams(Object.fromEntries(query));
  }

  // ─── LOGIN ──────────────────────────────────────────────

  @Get('login')
  async showLoginForm(
    @CurrentRealm() realm: Realm,
    @Query() query: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (query['signedOut'] === '1') {
      query = { ...query, info: serverText('msgSignedOut') };
    }
    // A retry URL can be opened again over HTTPS or with a new cookie.
    if (
      query['missing_cookie'] === '1' &&
      query['error'] === serverText('msgFormExpired') &&
      req.protocol === 'http' &&
      req.cookies?.[this.csrfService.cookieName(realm.name)] === undefined
    ) {
      query = { ...query, error: serverText('msgFormExpiredHttp') };
    }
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

    const csrfToken = this.csrfService.formToken(realm.name, req, res);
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
        forgotPasswordUrl: this.hostedUrl(
          realm,
          'forgot-password',
          this.oauthParams(query),
        ),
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
    this.csrfService.assertValid(
      realm.name,
      body,
      req,
      '/login',
      this.oauthParams(body as unknown as Record<string, unknown>),
    );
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
        username: body.username,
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
        username: body.username,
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
    this.csrfService.assertValid(realm.name, body, req, '/login');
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
    this.csrfService.assertValid(realm.name, body, req, '/login');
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
    this.csrfService.assertValid(realm.name, body, req, '/login');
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
    this.csrfService.assertValid(realm.name, body, req, '/login');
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
  @UseFilters(HostedMfaErrorFilter)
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
    const current = await this.currentMfaChallenge(realm, req);
    if (!current) return this.restartMfa(realm, req, res);
    const { challenge } = current;

    // Offer the factors this user actually has. SMS needs a provider to be
    // deliverable, email codes a verified address and email delivery;
    // without them, a user with only that factor falls back to recovery
    // codes.
    const factors = await this.mfaService.getEnrolledFactors(challenge.userId);
    const hasTotp = factors.includes('totp');
    const phone =
      factors.includes('sms') && SmsOtpService.canDeliver(realm)
        ? await this.smsOtp.getEnrolledPhone(challenge.userId)
        : null;
    const maskedPhone = phone ? SmsOtpService.maskPhone(phone) : '';
    let maskedEmail = '';
    if (factors.includes('email') && this.emailOtp) {
      const user = await this.loginService.findUserById(challenge.userId);
      if (user?.email && (await this.emailOtp.canDeliver(realm, user))) {
        maskedEmail = EmailOtpService.maskEmail(user.email);
      }
    }
    const hasSms = !!maskedPhone;
    const hasEmail = !!maskedEmail;
    const hasWebAuthn =
      factors.includes('webauthn') &&
      !!this.webAuthn &&
      webAuthnCountsAsSecondFactor(realm);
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

    const csrfToken = this.csrfService.formToken(realm.name, req, res);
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

  private restartMfa(
    realm: Realm,
    req: Request,
    res: Response,
    error = serverText('msgMfaSessionExpired'),
  ) {
    res.clearCookie(MFA_CHALLENGE_COOKIE, { path: `/realms/${realm.name}` });
    return res.redirect(
      this.hostedUrl(realm, 'login', { ...mfaRestartParams(req), error }),
    );
  }

  private retryMfa(
    realm: Realm,
    res: Response,
    notice: Record<string, string>,
  ) {
    return res.redirect(this.hostedUrl(realm, 'totp', notice));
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
  @UseFilters(HostedMfaErrorFilter)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async sendTotpEmail(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/totp', {
      method: 'email',
    });
    const current = await this.currentMfaChallenge(realm, req);
    if (!current) {
      return this.restartMfa(realm, req, res);
    }
    const { challengeToken, challenge } = current;
    const user = await this.loginService.findUserById(challenge.userId);
    if (
      !user ||
      !this.emailOtp ||
      !(await this.mfaService.isEmailEnabled(user.id))
    ) {
      return this.retryMfa(realm, res, {
        error: serverText('msgEmailCodeUnavailable'),
      });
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
      return this.retryMfa(realm, res, {
        method: 'email',
        info: serverText('msgCodeSentTo', sent.maskedEmail),
      });
    } catch (err) {
      if (err instanceof EmailOtpError) {
        return this.retryMfa(realm, res, {
          method: 'email',
          error: err.message,
        });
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
    this.csrfService.assertValid(realm.name, body, req);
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
  @UseFilters(HostedMfaErrorFilter)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async sendTotpSms(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/totp', {
      method: 'sms',
    });
    if (await this.flowRuntime.sendSmsCode(realm, req, res)) return;
    const challengeToken = (
      req.cookies as Record<string, string | undefined>
    )?.[MFA_CHALLENGE_COOKIE];
    const challenge = challengeToken
      ? await this.mfaService.getMfaChallenge(challengeToken)
      : null;
    if (!challengeToken || !challenge || challenge.realmId !== realm.id) {
      return this.restartMfa(realm, req, res);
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
      return this.retryMfa(realm, res, {
        method: 'sms',
        info: serverText('msgCodeSentTo', sent.maskedPhone),
      });
    } catch (err) {
      if (err instanceof SmsOtpError) {
        return this.retryMfa(realm, res, { method: 'sms', error: err.message });
      }
      throw err;
    }
  }

  @Post('totp')
  @UseFilters(HostedMfaErrorFilter)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async handleTotp(
    @CurrentRealm() realm: Realm,
    @Body() body: TotpDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const method = body.smsCode
      ? 'sms'
      : body.emailCode
        ? 'email'
        : body.webauthnResponse
          ? 'webauthn'
          : '';
    this.csrfService.assertValid(
      realm.name,
      body,
      req,
      '/totp',
      method ? { method } : {},
    );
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
      return this.restartMfa(realm, req, res);
    }

    // Validate challenge and track attempt count (does not consume the challenge)
    const challenge =
      await this.mfaService.validateMfaChallengeWithAttemptCheck(
        challengeToken,
      );
    if (!challenge) {
      return this.restartMfa(
        realm,
        req,
        res,
        serverText('msgMfaSessionExpiredOrAttempts'),
      );
    }

    // Ensure the challenge was issued for this realm (prevents cross-realm token reuse)
    if (challenge.realmId !== realm.id) {
      this.logger.warn(
        `MFA cross-realm token use attempt: challenge realm ${challenge.realmId} used against realm ${realm.id}`,
      );
      return this.restartMfa(realm, req, res);
    }

    // Rate limit, the factor itself, and the failure record and event.
    const webauthn = body.webauthnResponse
      ? parseWebAuthnAnswer(body.webauthnResponse)
      : undefined;
    const clientId = challenge.oauthParams?.['client_id'] ?? challenge.clientId;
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
      clientId,
    );
    if (!result.ok && result.reason === 'rate_limited') {
      return this.retryMfa(realm, res, {
        error: serverText('msgTooManyFailedAttemptsLater'),
        method,
      });
    }
    if (!result.ok) {
      const errorMsg = result.tooManyAttempts
        ? serverText('msgTooManyFailedAttemptsLater')
        : serverText('msgInvalidCodeTryAgain');
      return this.retryMfa(realm, res, { error: errorMsg, method });
    }

    // MFA verified — claim the challenge and clear the cookie. Losing the
    // claim means a parallel request with the same code already signed in.
    const claimed = await this.mfaService.consumeMfaChallenge(challengeToken);
    res.clearCookie(MFA_CHALLENGE_COOKIE, {
      path: `/realms/${realm.name}`,
    });
    if (!claimed) {
      return this.restartMfa(realm, req, res);
    }

    // Reset TOTP failure tracking on successful verification
    await this.secondFactorVerifier.recordSuccess(
      realm,
      challenge.userId,
      result.factor,
      resolveClientIp(req),
      clientId,
    );

    // MFA verified — complete login
    const user = await this.loginService.findUserById(challenge.userId);
    if (!user?.enabled) {
      return sendMfaFailure(
        realm,
        res,
        this.themeRender,
        this.oauthService,
        challenge.oauthParams,
      );
    }

    return this.loginFlow.completeMfa(
      realm,
      user,
      challenge,
      result.factor,
      req,
      res,
    );
  }

  @Post('mfa-enrollment/cancel')
  @UseFilters(HostedMfaErrorFilter)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async cancelMfaEnrollment(
    @CurrentRealm() realm: Realm,
    @Body() body: CsrfOnlyDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/account/totp-setup');
    const token = (req.cookies as Record<string, string | undefined>)?.[
      MFA_ENROLLMENT_COOKIE
    ];
    const enrollment = token
      ? await this.mfaService.cancelMfaEnrollment(token, realm.id)
      : null;
    if (!enrollment) return res.redirect(`/realms/${realm.name}/login`);

    res.clearCookie(MFA_ENROLLMENT_COOKIE, { path: `/realms/${realm.name}` });
    if (
      enrollment.authnTxnId &&
      !(await this.flowRuntime.cancelEnrolment(realm, enrollment, req, res))
    ) {
      return res.redirect(`/realms/${realm.name}/login`);
    }
    return this.loginFlow.denyMfaAuthorization(realm, enrollment, res);
  }

  /**
   * Finish a sign-in that was paused for required-MFA enrolment. Reached from
   * the "Continue" button on the recovery-codes page once TOTP is active: the
   * user has now proven the first factor and the new authenticator. Resume
   * the pending login or step up the existing session for the original request.
   */
  @Post('mfa-enrollment/continue')
  @UseFilters(HostedMfaErrorFilter)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async continueAfterMfaEnrollment(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/account/totp-setup');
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

    res.clearCookie(MFA_ENROLLMENT_COOKIE, { path: `/realms/${realm.name}` });
    const user = await this.loginService.findUserById(enrollment.userId);
    if (
      !user ||
      !user.enabled ||
      !(await this.mfaService.isMfaEnabled(user.id))
    ) {
      return sendMfaFailure(
        realm,
        res,
        this.themeRender,
        this.oauthService,
        enrollment.oauthParams,
      );
    }

    return this.loginFlow.completeMfa(
      realm,
      user,
      enrollment,
      enrollment.factor,
      req,
      res,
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

    const csrfToken = this.csrfService.formToken(realm.name, req, res);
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
    this.csrfService.assertValid(realm.name, body, req, '/change-password', {
      token: body.token ?? '',
    });
    const token = body.token;
    const currentPassword = body.currentPassword;
    const newPassword = body.newPassword;
    const confirmPassword = body.confirmPassword;

    const redirectBase = this.hostedUrl(realm, 'change-password', {
      token: token ?? '',
    });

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
      const oauth = await this.primaryAuthGates.passwordChangeRestartParams(
        token,
        realm.id,
      );
      return res.redirect(
        this.hostedUrl(realm, 'login', {
          ...oauth,
          error: serverText('msgChangePasswordSessionExpired'),
        }),
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: record.userId },
    });
    if (
      !user?.enabled ||
      !user.passwordHash ||
      (user.passwordChangeRequired && user.federationLink)
    ) {
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgUserNotFound'))}`,
      );
    }

    // Verify current password
    const { valid } = await this.passwords.check(user, currentPassword);
    if (!valid) {
      return res.redirect(
        `${redirectBase}&error=${encodeURIComponent(serverText('msgCurrentPasswordIncorrect'))}`,
      );
    }

    if (user.passwordChangeRequired && newPassword === currentPassword) {
      return res.redirect(
        `${redirectBase}&error=${encodeURIComponent(serverText('msgPasswordUsedRecently'))}`,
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

    const passwordHash = await this.crypto.hashPassword(newPassword);
    const passwordChangedAt = new Date();
    const changed = await this.prisma.$transaction(async (tx) => {
      // A concurrent reset or submission must not replace a newer password.
      const { count } = await tx.user.updateMany({
        where: {
          id: user.id,
          enabled: true,
          passwordHash: user.passwordHash,
          passwordChangedAt: user.passwordChangedAt,
          passwordChangeRequired: user.passwordChangeRequired,
        },
        data: {
          passwordHash,
          passwordChangedAt,
          passwordChangeRequired: null,
        },
      });
      if (!count) return false;
      await tx.verificationToken.deleteMany({ where: { id: record.id } });
      return true;
    });
    if (!changed) {
      return res.redirect(
        `${redirectBase}&error=${encodeURIComponent(serverText('msgChangePasswordSessionExpired'))}`,
      );
    }

    // Record history, with the replaced hash if it was not in it yet.
    await this.passwordPolicyService.recordHistory(
      user.id,
      realm.id,
      passwordHash,
      realm.passwordHistoryCount,
      user,
    );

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
    if (
      !resume ||
      !updated?.enabled ||
      updated.passwordChangeRequired ||
      updated.passwordChangedAt?.getTime() !== passwordChangedAt.getTime()
    ) {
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
    const user = await this.consentUser(realm, req);
    const consentReq =
      user && typeof reqId === 'string'
        ? await this.consentService.getConsentRequest(
            reqId,
            realm.name,
            user.id,
          )
        : null;
    if (!consentReq) return this.consentExpired(realm, req, res);

    if (
      consentReq.mcpRedirectHost &&
      (await this.oauthService.mcpAccess(
        consentReq.userId,
        consentReq.satisfiedAcr,
      )) !== 'allowed'
    ) {
      return this.mcpConsentDenied(realm, req, res);
    }
    // Themes without connector-specific markup still show plain descriptions.
    const scopeDescriptions = describeScopes(
      consentReq.scopes,
      consentReq.mcpRedirectHost ? MCP_DESCRIPTIONS : undefined,
    );

    const csrfToken = this.csrfService.formToken(realm.name, req, res);
    this.themeRender.render(
      res,
      realm,
      'login',
      'consent',
      {
        pageTitle: serverText('pageTitleGrantAccess'),
        clientName: consentReq.clientName,
        ...(consentReq.mcpRedirectHost && {
          mcpRedirectHost: consentReq.mcpRedirectHost,
          mcpScopes: consentReq.scopes.map((scope) =>
            scope === MCP_WRITE ? 'mcpScopeWrite' : 'mcpScopeRead',
          ),
        }),
        scopes: scopeDescriptions,
        authReqId: reqId,
        error: req.query?.['error'] ?? '',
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
    this.csrfService.assertValid(
      realm.name,
      body,
      req,
      '/consent',
      typeof body['auth_req_id'] === 'string'
        ? { req: body['auth_req_id'] }
        : {},
    );
    const reqId = body['auth_req_id'];
    const action = body['action'];
    if (
      typeof reqId !== 'string' ||
      (action !== 'grant' && action !== 'deny')
    ) {
      return this.consentExpired(realm, req, res);
    }
    const user = await this.consentUser(realm, req);
    if (!user) return this.consentExpired(realm, req, res);
    const consentReq = await this.consentService.getConsentRequest(
      reqId,
      realm.name,
      user.id,
      true,
    );
    if (!consentReq) return this.consentExpired(realm, req, res);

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

    if (
      consentReq.mcpRedirectHost &&
      (await this.oauthService.mcpAccess(user.id, consentReq.satisfiedAcr)) !==
        'allowed'
    ) {
      return this.mcpConsentDenied(realm, req, res);
    }
    await this.consentService.grantConsent(
      realm.id,
      consentReq.userId,
      consentReq.clientId,
      consentReq.scopes,
      undefined,
      consentReq.mcpRedirectHost
        ? { metadata: { redirectHost: consentReq.mcpRedirectHost } }
        : undefined,
    );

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

  private mcpConsentDenied(realm: Realm, req: Request, res: Response) {
    res.status(403);
    this.themeRender.render(
      res,
      realm,
      'login',
      'consent',
      {
        pageTitle: serverText('pageTitleAccessDenied'),
        mcpDenied: true,
      },
      req,
    );
  }

  private consentUser(realm: Realm, req: Request) {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    return typeof token === 'string' && token
      ? this.loginService.validateLoginSession(realm, token)
      : null;
  }

  private consentExpired(realm: Realm, req: Request, res: Response): void {
    res.status(400);
    this.themeRender.render(
      res,
      realm,
      'login',
      'error',
      {
        pageTitle: serverText('pageTitleGrantAccess'),
        errorTitle: serverText('pageTitleGrantAccess'),
        errorMessage: serverText('msgConsentExpired'),
      },
      req,
    );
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

    return this.renderRegistration(realm, query, req, res);
  }

  private async renderRegistration(
    realm: Realm,
    query: Record<string, string>,
    req: Request,
    res: Response,
    fields: Record<string, unknown> = {},
  ) {
    res.setHeader('Cache-Control', 'no-store');
    const textField = (name: string) => {
      const value = fields[name];
      return typeof value === 'string' ? value : '';
    };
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

    const csrfToken = this.csrfService.formToken(realm.name, req, res);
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
        username: textField('username'),
        email: textField('email'),
        firstName: textField('firstName'),
        lastName: textField('lastName'),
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
        formUrl: this.hostedUrl(realm, 'register', this.oauthParams(query)),
        termsAccepted: !!textField('terms_accepted'),
        customAttributes: customAttributes.map((a) => {
          const raw = fields[`attr_${a.name}`];
          const value = typeof raw === 'string' ? raw : '';
          // A multi-select's options have their own selected state.
          const selected = Array.isArray(raw)
            ? raw
            : value.split(',').map((item) => item.trim());
          const options = Array.isArray(a.options)
            ? a.options.filter((option) => typeof option === 'string')
            : [];
          return {
            name: a.name,
            displayName: a.displayName,
            type: a.type,
            required: a.required,
            options,
            multiOptions:
              a.type === 'multi-select'
                ? options.map((option) => ({
                    value: option,
                    selected: selected.includes(option),
                  }))
                : [],
            value,
          };
        }),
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
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!realm.registrationAllowed) {
      return res.redirect(
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgRegistrationNotAllowed'))}`,
      );
    }

    const fields = (name: string) => {
      const value = body?.[name];
      return typeof value === 'string' ? value : '';
    };
    const username = fields('username').trim();
    const email = fields('email').trim();
    const firstName = fields('firstName').trim();
    const lastName = fields('lastName').trim();
    const password = fields('password');
    const confirmPassword = fields('confirmPassword');
    const oauth = this.oauthParams(body ?? {});
    const reject = (error: string, status = 400) => {
      res.status(status);
      return this.renderRegistration(
        realm,
        { ...oauth, error },
        req,
        res,
        body ?? {},
      );
    };
    try {
      this.csrfService.assertValid(realm.name, body, req, '/register', oauth);
    } catch (err) {
      if (!(err instanceof HostedCsrfException)) throw err;
      // This response contains the fields the user typed. Rotate the token
      // without putting those fields in a redirect URL.
      this.csrfService.refreshFormToken(realm.name, req, res);
      return reject(serverText('msgFormExpired'), 403);
    }

    if (!username || username.length < 2) {
      return reject(serverText('msgUsernameTooShort'));
    }

    const htmlPattern = /[<>]/;
    if (
      htmlPattern.test(username) ||
      htmlPattern.test(firstName) ||
      htmlPattern.test(lastName)
    ) {
      return reject(serverText('msgNoHtmlInFields'));
    }

    if (!email) {
      return reject(serverText('msgEmailRequired'));
    }

    if (!isEmail(email)) return reject(serverText('msgEmailChangeInvalid'));

    // Check allowed email domains
    if (realm.allowedEmailDomains.length > 0) {
      const domain = emailDomain(email) ?? '';
      const allowed = realm.allowedEmailDomains.map((d: string) =>
        d.toLowerCase(),
      );
      if (!allowed.includes(domain)) {
        return reject(
          serverText('msgEmailDomainNotAllowed', allowed.join(', ')),
        );
      }
    }

    // Terms of service acceptance
    if (realm.termsOfServiceUrl && !fields('terms_accepted')) {
      return reject(serverText('msgAcceptTerms'));
    }

    if (!password) {
      return reject(serverText('msgPasswordRequired'));
    }

    if (password !== confirmPassword) {
      return reject(serverText('msgPasswordsMismatch'));
    }

    // Validate against password policy
    const validation = await this.passwordPolicyService.validate(
      realm,
      password,
    );
    if (!validation.valid) {
      return reject(validation.errors.join('. '));
    }

    // Validate required custom attributes before creating the user
    const registrationAttributes =
      await this.customAttributesService.getRegistrationAttributes(realm.id);
    for (const attr of registrationAttributes) {
      const value = registrationAttributeValue(
        attr.type,
        body[`attr_${attr.name}`],
      );
      if (attr.required && !value) {
        return reject(serverText('msgFieldRequired', attr.displayName));
      }
    }

    // CAPTCHA, before any account lookup or write. The token field follows
    // the realm's provider, never whichever field the request happens to send.
    if (realm.captchaEnabled) {
      const tokenField = isCaptchaProvider(realm.captchaProvider)
        ? CAPTCHA_TOKEN_FIELD[realm.captchaProvider]
        : undefined;
      const token = tokenField ? fields(tokenField) : undefined;
      try {
        await this.captcha.verifyForRealm(realm, token, {
          action: 'register',
          remoteIp: resolveClientIp(req),
          expectedHostname: this.hostedHostname(),
        });
      } catch (err) {
        if (!(err instanceof HttpException)) throw err;
        return reject(err.message, err.getStatus());
      }
    }

    // Check for duplicate username or email — use a generic message to prevent enumeration
    const existingByUsername = await this.prisma.user.findUnique({
      where: { realmId_username: { realmId: realm.id, username } },
    });
    const existingByEmail = await this.prisma.user.findFirst({
      where: {
        realmId: realm.id,
        email: emailEquals(email),
      },
    });
    if (existingByUsername || existingByEmail) {
      return reject(serverText('msgAccountExists'));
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
        return reject(message);
      }
    }

    // Create user
    const passwordHash = entry
      ? null
      : await this.crypto.hashPassword(password);
    let user;
    try {
      user = await writeWithUniqueEmail(
        this.prisma,
        realm.id,
        email,
        () => new ConflictException(serverText('msgAccountExists')),
        (db) =>
          db.user.create({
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
          }),
      );
    } catch (error) {
      await entry?.undo();
      if (
        error instanceof ConflictException ||
        (error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002')
      ) {
        return reject(serverText('msgAccountExists'));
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
      // If attribute saving fails, clean up the user before showing the form again.
      await this.prisma.user
        .delete({ where: { id: user.id } })
        .catch(() => undefined);
      await entry?.undo();
      return reject(serverText('msgSaveAttributesFailed'));
    }

    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.REGISTER,
      userId: user.id,
    });

    let emailSent = false;
    try {
      const linkSuffix = this.rememberEmailOAuth(
        realm,
        oauth,
        res,
        EMAIL_VERIFICATION_TTL_SECONDS,
      );
      emailSent = await this.registration.sendVerificationEmail(
        realm,
        user.id,
        email,
        { linkSuffix },
      );
    } catch {
      // Registration succeeds even when email delivery fails.
    }

    let message: string;
    if (requiresApproval) {
      message = serverText('msgAccountCreatedPendingApproval');
    } else if (realm.requireEmailVerification) {
      message = serverText(
        emailSent
          ? 'msgAccountCreatedVerifyEmail'
          : 'msgAccountCreatedAwaitingVerification',
      );
    } else {
      message = serverText('msgAccountCreated');
    }
    res.redirect(this.hostedUrl(realm, 'login', { info: message, ...oauth }));
  }

  // ─── EMAIL VERIFICATION ─────────────────────────────────

  @Get('verify-email')
  async showVerifyEmail(
    @CurrentRealm() realm: Realm,
    @Query() query: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    const token = typeof query['token'] === 'string' ? query['token'] : '';
    const status = token
      ? await this.verificationService.emailVerificationStatus(token, realm.id)
      : 'invalid';
    const verificationRequired = query['required'] === '1';
    const oauth = token ? this.emailOAuth(realm, req) : this.oauthParams(query);
    const success =
      query['success'] === '1' &&
      req.cookies?.['IDENPLANE_EMAIL_CONFIRMED'] === '1';
    const pending = status === 'pending';
    const verified = status === 'verified';
    const resend = !success && !pending && !verified;
    const emailConfigured =
      !verificationRequired ||
      (await this.emailService.isConfigured(realm.name));
    this.themeRender.render(
      res,
      realm,
      'login',
      'verify-email',
      {
        pageTitle: serverText('pageTitleEmailVerification'),
        success,
        verified,
        pending,
        resend,
        token,
        info: query['sent'] === '1' ? serverText('msgVerificationResent') : '',
        error:
          query['error'] ||
          (resend && query['sent'] !== '1'
            ? serverText(
                verificationRequired
                  ? emailConfigured
                    ? 'msgVerifyEmailFirst'
                    : 'msgEmailAwaitsAdministrator'
                  : 'msgVerificationLinkInvalid',
              )
            : ''),
        csrfToken:
          pending || resend
            ? this.csrfService.formToken(realm.name, req, res)
            : '',
        loginUrl: this.hostedUrl(realm, 'login', oauth),
        confirmUrl: this.hostedUrl(
          realm,
          'verify-email',
          this.emailResume(req),
        ),
        resendUrl: this.hostedUrl(realm, 'resend-verification', oauth),
      },
      req,
    );
  }

  @Post('verify-email')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async confirmVerifyEmail(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const token = typeof body?.['token'] === 'string' ? body['token'] : '';
    const link = { token, ...this.emailResume(req) };
    this.csrfService.assertValid(realm.name, body, req, '/verify-email', link);
    const result = token
      ? await this.registration.verifyEmail(realm, token)
      : null;
    if (!result?.success) {
      return res.redirect(303, this.hostedUrl(realm, 'verify-email', link));
    }
    res.cookie('IDENPLANE_EMAIL_CONFIRMED', '1', {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: `/realms/${realm.name}/verify-email`,
      maxAge: 5 * 60_000,
    });
    return res.redirect(
      303,
      this.hostedUrl(realm, 'verify-email', {
        success: '1',
        ...this.emailOAuth(realm, req, res),
      }),
    );
  }

  @Post('resend-verification')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async resendVerification(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const oauth = this.oauthParams(req.query);
    this.csrfService.assertValid(realm.name, body, req, '/verify-email', oauth);
    const email =
      typeof body?.['email'] === 'string' ? body['email'].trim() : '';
    const linkSuffix = this.rememberEmailOAuth(
      realm,
      oauth,
      res,
      EMAIL_VERIFICATION_TTL_SECONDS,
    );
    if (isEmail(email))
      await this.registration.resendVerificationEmail(realm, email, linkSuffix);
    return res.redirect(
      303,
      this.hostedUrl(realm, 'verify-email', { ...oauth, sent: '1' }),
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
    const csrfToken = this.csrfService.formToken(realm.name, req, res);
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
        loginUrl: this.hostedUrl(realm, 'login', this.oauthParams(query)),
        formUrl: this.hostedUrl(
          realm,
          'forgot-password',
          this.oauthParams(query),
        ),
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
    const oauth = {
      ...this.oauthParams(req.query),
      ...this.oauthParams(body as unknown as Record<string, unknown>),
    };
    this.csrfService.assertValid(
      realm.name,
      body,
      req,
      '/forgot-password',
      oauth,
    );
    const email = body.email;
    const sent = this.hostedUrl(realm, 'forgot-password', {
      ...oauth,
      info: serverText('msgPasswordResetSent'),
    });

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
          this.hostedUrl(realm, 'forgot-password', {
            ...oauth,
            error: err.message,
          }),
        );
      }
    }

    const linkSuffix = this.rememberEmailOAuth(
      realm,
      oauth,
      res,
      PASSWORD_RESET_TTL_SECONDS,
    );
    if (email) {
      const user = await findUserByEmail(this.prisma, realm.id, email);

      if (user?.email) {
        try {
          const configured = await this.emailService.isConfigured(realm.name);
          if (configured) {
            // At most one reset email a minute per user: the response is
            // the same either way, so this reveals nothing.
            const rawToken = await this.verificationService.createEmailToken(
              user.id,
              user.email,
              'password_reset',
              PASSWORD_RESET_TTL_SECONDS,
              60,
            );
            if (rawToken === null) {
              return res.redirect(sent);
            }
            const baseUrl = this.config.get<string>(
              'BASE_URL',
              'http://localhost:3000',
            );
            const resetUrl = `${baseUrl}/realms/${realm.name}/reset-password?token=${rawToken}${linkSuffix}`;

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
                user.email,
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

    res.redirect(sent);
  }

  @Get('reset-password')
  async showResetPasswordForm(
    @CurrentRealm() realm: Realm,
    @Query('token') token: string,
    @Query('error') error: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    const oauth = this.emailOAuth(realm, req);
    const links = {
      loginUrl: this.hostedUrl(realm, 'login', oauth),
      forgotPasswordUrl: this.hostedUrl(realm, 'forgot-password', oauth),
      formUrl: this.hostedUrl(realm, 'reset-password', this.emailResume(req)),
    };
    if (typeof token !== 'string' || !token) {
      return this.themeRender.render(
        res,
        realm,
        'login',
        'reset-password',
        {
          pageTitle: serverText('pageTitleResetPassword'),
          error: error || serverText('msgMissingResetToken'),
          ...links,
          token: '',
        },
        req,
      );
    }

    if (
      !(await this.verificationService.peekToken(
        token,
        'password_reset',
        realm.id,
      ))
    ) {
      return this.themeRender.render(
        res,
        realm,
        'login',
        'reset-password',
        {
          pageTitle: serverText('pageTitleResetPassword'),
          error: serverText('msgResetLinkInvalid'),
          ...links,
          token: '',
        },
        req,
      );
    }

    const csrfToken = this.csrfService.formToken(realm.name, req, res);
    this.themeRender.render(
      res,
      realm,
      'login',
      'reset-password',
      {
        pageTitle: serverText('pageTitleResetPassword'),
        token,
        error: error ?? '',
        ...links,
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
    this.csrfService.assertValid(realm.name, body, req, '/reset-password', {
      ...this.emailResume(req),
      token: body.token,
    });
    const token = body.token;
    const oauth = this.emailOAuth(realm, req);
    const retry = (error: string) =>
      res.redirect(
        this.hostedUrl(realm, 'reset-password', {
          ...this.emailResume(req),
          token: token ?? '',
          error,
        }),
      );
    const finish = () =>
      res.redirect(
        this.hostedUrl(realm, 'login', {
          ...this.emailOAuth(realm, req, res),
          info: serverText('msgPasswordResetDone'),
        }),
      );
    const password = body.password;
    const confirmPassword = body.confirmPassword;

    if (!token || !password) {
      return retry(serverText('msgMissingRequiredFields'));
    }

    if (password !== confirmPassword) {
      return retry(serverText('msgPasswordsMismatch'));
    }

    // Validate against password policy
    const validation = await this.passwordPolicyService.validate(
      realm,
      password,
    );
    if (!validation.valid) {
      return retry(validation.errors.join('. '));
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
        return retry(serverText('msgPasswordUsedRecently'));
      }
    }

    const invalidLink = () =>
      res.redirect(
        this.hostedUrl(realm, 'reset-password', {
          ...this.emailResume(req),
          error: serverText('msgResetLinkInvalid'),
        }),
      );
    const result = await this.verificationService.validateToken(
      token,
      'password_reset',
      realm.id,
    );
    if (!result?.email) return invalidLink();

    // The address could change after the token was claimed. Only the
    // address in that claim can be marked verified.
    const where = { id: result.userId, email: result.email };
    // The hash being replaced, for the password history.
    const previous = await this.prisma.user.findUnique({
      where,
      select: {
        id: true,
        username: true,
        federationLink: true,
        federationExternalId: true,
        passwordHash: true,
        passwordAlgorithm: true,
      },
    });

    if (!previous) return invalidLink();

    // A user of a WRITABLE LDAP provider: the new password is set in LDAP,
    // never stored here. If LDAP refuses it, nothing changes (the link is
    // used up: the user asks for another).
    if (
      previous.federationLink &&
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
          this.hostedUrl(realm, 'forgot-password', {
            ...oauth,
            error: serverText('msgDirectoryUpdateFailed'),
          }),
        );
      }
      const [verified] = await this.prisma.user.updateManyAndReturn({
        where,
        data: { emailVerified: true, passwordChangeRequired: null },
      });
      await this.sessions.revokeAllUserSessions(realm, previous.id);
      if (!verified) return invalidLink();
      await this.homeRealm.autoAssignUserByEmailDomain(realm.id, verified);
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.PASSWORD_RESET,
        userId: previous.id,
      });
      return finish();
    }

    const passwordHash = await this.crypto.hashPassword(password);
    const [verified] = await this.prisma.user.updateManyAndReturn({
      where,
      data: {
        passwordHash,
        passwordChangedAt: new Date(),
        passwordChangeRequired: null,
        emailVerified: true,
      },
    });
    if (!verified) return invalidLink();

    // A reset means the old password may be known to someone else: end every
    // session that was opened with it (ASVS 5.0 V7.4.3). The person resetting
    // is not signed in, so there is no session of theirs to keep.
    await this.sessions.revokeAllUserSessions(realm, result.userId);
    await this.homeRealm.autoAssignUserByEmailDomain(realm.id, verified);

    // Record password history, with the replaced hash if it was not in it
    // yet (an imported password, say).
    await this.passwordPolicyService.recordHistory(
      result.userId,
      realm.id,
      passwordHash,
      realm.passwordHistoryCount,
      previous,
    );

    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.PASSWORD_RESET,
      userId: result.userId,
    });

    return finish();
  }
}
