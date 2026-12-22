import {
  Controller,
  Get,
  Logger,
  Optional,
  Post,
  Query,
  Body,
  Req,
  Res,
  UseGuards,
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Realm } from '@prisma/client';
import { StepUpService } from './step-up.service.js';
import { ACR_MFA, ACR_WEBAUTHN, ACR_PASSWORD } from '../authn-core/acr.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  MfaService,
  emailOtpBinding,
  webAuthnCountsAsSecondFactor,
  webAuthnMfaBinding,
  type SecondFactorInput,
} from '../mfa/mfa.service.js';
import { amrOfSecondFactor } from '../authn-core/auth-context.js';
import {
  EmailOtpError,
  EmailOtpService,
} from '../auth-flow/email-otp.service.js';
import { parseWebAuthnAnswer } from '../login/webauthn-answer.js';
import { SmsOtpService, SmsOtpError } from '../sms/sms-otp.service.js';
import { LoginService } from '../login/login.service.js';
import { serverText } from '../theme/server-messages.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { WebAuthnService } from '../webauthn/webauthn.service.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';
import {
  LoginCaptchaService,
  LoginCaptchaUnavailableException,
  captchaTokenFrom,
  hostedPageHostname,
} from '../captcha/login-captcha.service.js';
import { captchaProviderWidget } from '../captcha/captcha-config.js';

@ApiTags('Step-Up Authentication')
@Controller('realms/:realmName/step-up')
@UseGuards(RealmGuard)
@Public()
export class StepUpController {
  private readonly logger = new Logger(StepUpController.name);

  constructor(
    private readonly stepUpService: StepUpService,
    private readonly prisma: PrismaService,
    private readonly mfaService: MfaService,
    private readonly loginService: LoginService,
    private readonly crypto: CryptoService,
    private readonly webAuthnService: WebAuthnService,
    private readonly bruteForceService: BruteForceService,
    private readonly smsOtp: SmsOtpService,
    private readonly loginCaptcha: LoginCaptchaService,
    @Optional() private readonly emailOtp?: EmailOtpService,
  ) {}

  /**
   * GET /realms/:realm/step-up/challenge?acr=...&client_id=...
   *
   * Initiates a step-up flow for the current SSO session.  Returns the
   * challenge type and, when the required level is MFA, an mfa_token to be
   * used with the verify endpoint.
   *
   * The session token is read from the `IDENPLANE_SESSION` cookie rather than a
   * query parameter.  Passing security-sensitive tokens in the URL exposes
   * them in server access logs, browser history, and HTTP Referer headers.
   */
  @Get('challenge')
  @ApiOperation({
    operationId: 'StepUpController_challenge',
    summary: 'Initiate step-up authentication challenge',
    description:
      'For JSON clients. Start browser sign-in at the authorization endpoint, which handles hosted verification and enrolment.',
  })
  @ApiQuery({ name: 'acr', required: true, description: 'Required ACR value' })
  @ApiQuery({
    name: 'client_id',
    required: true,
    description: 'OAuth client_id',
  })
  @ApiResponse({
    status: 200,
    description: 'Challenge details (type, mfa_token) or satisfied status',
  })
  @ApiResponse({
    status: 400,
    description:
      'Bad request — missing parameters, unsupported ACR, or MFA not enrolled',
  })
  @ApiResponse({ status: 401, description: 'Invalid or expired session token' })
  async getChallenge(
    @CurrentRealm() realm: Realm,
    @Query('acr') requiredAcr: string,
    @Query('client_id') clientId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // Older /auth redirects carried a relative continuation. Only restart
    // at this realm's authorization endpoint, which validates the request
    // and derives the requirement again. Never follow a supplied URL.
    const resume = req.query['continue'];
    if (
      resume !== undefined ||
      req.headers.accept?.includes('text/html') ||
      req.headers['sec-fetch-mode'] === 'navigate'
    ) {
      const path = `/realms/${realm.name}/protocol/openid-connect/auth`;
      if (typeof resume === 'string' && resume.startsWith(`${path}?`)) {
        const params = new URLSearchParams(resume.slice(path.length + 1));
        if (clientId && params.get('client_id') === clientId) {
          return res.redirect(302, `${path}?${params.toString()}`);
        }
      }
      // The hosted login page explains the failure and offers a way on.
      return res.redirect(
        302,
        `/realms/${realm.name}/login?error=${encodeURIComponent(serverText('msgStrongerSignInRequired'))}`,
      );
    }
    res.json(await this.challenge(realm, requiredAcr, clientId, req));
  }

  async challenge(
    realm: Realm,
    requiredAcr: string,
    clientId: string,
    req: Request,
  ) {
    // Read the session token from the HttpOnly cookie so it is never exposed
    // in URLs (access logs, browser history, Referer headers).
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment,@typescript-eslint/no-unsafe-member-access -- express Request.cookies typed as any
    const sessionToken: string | undefined = (req as any).cookies?.[
      SESSION_COOKIE
    ];

    if (!requiredAcr || !clientId || !sessionToken) {
      throw new BadRequestException(
        'acr and client_id are required; session must be provided via the IDENPLANE_SESSION cookie',
      );
    }

    // Validate the SSO session
    const user = await this.loginService.validateLoginSession(
      realm,
      sessionToken,
    );
    if (!user) {
      throw new UnauthorizedException('Invalid or expired session');
    }

    // Look up the login session record to get its ID
    const loginSession = await this.getLoginSessionByToken(sessionToken);
    if (!loginSession) {
      throw new UnauthorizedException('Session not found');
    }

    // Check if already satisfied (cached)
    const alreadySatisfied = await this.stepUpService.isStepUpCached(
      loginSession.id,
      requiredAcr,
    );
    if (alreadySatisfied) {
      return { status: 'satisfied', acr: requiredAcr };
    }

    // Determine what the user needs to do
    if (requiredAcr === ACR_MFA) {
      const mfaEnabled = await this.mfaService.isMfaEnabled(user.id);
      if (!mfaEnabled) {
        throw new BadRequestException(
          'MFA is not set up for this account. Please enroll in MFA first.',
        );
      }
      const mfaToken = await this.mfaService.createMfaChallenge(
        user.id,
        realm.id,
      );
      const methods = await this.availableMethods(realm, user.id);
      // A passkey or security key answers with an assertion of these
      // options, bound to the MFA token.
      const webauthnOptions = methods.includes('webauthn')
        ? await this.webAuthnService.generateAuthenticationOptions(
            realm,
            user.id,
            webAuthnMfaBinding('step_up', mfaToken),
          )
        : undefined;
      return {
        status: 'challenge_required',
        // Kept for existing clients: the preferred factor. `methods` lists
        // every factor the user can answer with ('sms' needs POST /sms
        // first, 'email' POST /email).
        challenge_type: methods[0],
        methods,
        acr: requiredAcr,
        mfa_token: mfaToken,
        ...(webauthnOptions ? { webauthn_options: webauthnOptions } : {}),
      };
    }

    if (requiredAcr === ACR_WEBAUTHN) {
      const hasCredentials = await this.webAuthnService.hasCredentials(
        user.id,
        realm.id,
      );
      if (!hasCredentials) {
        throw new BadRequestException(
          'No WebAuthn credentials registered for this account. Please register a passkey first.',
        );
      }

      // Generate a proper server-side challenge and allowCredentials list.
      // The challenge is stored in PendingAction (5-minute TTL) and consumed
      // during POST /verify so it cannot be replayed.
      const options = await this.webAuthnService.generateAuthenticationOptions(
        realm,
        user.id,
      );

      return {
        status: 'challenge_required',
        challenge_type: 'webauthn',
        acr: requiredAcr,
        webauthn_options: options,
      };
    }

    if (requiredAcr === ACR_PASSWORD) {
      // After failed sign-ins (captchaOnLogin) the password must come with
      // a CAPTCHA answer: the widget to render, as the sign-in page does.
      const captcha = await this.passwordCaptcha(
        realm,
        resolveClientIp(req),
        user.id,
      );
      return {
        status: 'challenge_required',
        challenge_type: 'password',
        acr: requiredAcr,
        ...(captcha ? { captcha } : {}),
      };
    }

    throw new BadRequestException(`Unsupported ACR value: ${requiredAcr}`);
  }

  /**
   * POST /realms/:realm/step-up/sms
   *
   * Texts a code for an MFA step-up challenge to the session user's enrolled
   * phone. The code only answers that challenge (`mfa_token`).
   */
  @Post('sms')
  @ApiOperation({ summary: 'Send an SMS code for an MFA step-up challenge' })
  @ApiResponse({
    status: 201,
    description: 'Code sent; returns the masked number',
  })
  @ApiResponse({
    status: 400,
    description: 'SMS not available, or too many codes requested',
  })
  @ApiResponse({ status: 401, description: 'Invalid session or MFA token' })
  async sendSms(
    @CurrentRealm() realm: Realm,
    @Body() body: { mfa_token?: string },
    @Req() req: Request,
  ) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment,@typescript-eslint/no-unsafe-member-access -- express Request.cookies typed as any
    const sessionToken: string | undefined = (req as any).cookies?.[
      SESSION_COOKIE
    ];
    const mfaToken = body?.mfa_token;
    if (!sessionToken || !mfaToken) {
      throw new BadRequestException(
        'mfa_token is required; session must be provided via the IDENPLANE_SESSION cookie',
      );
    }
    const user = await this.loginService.validateLoginSession(
      realm,
      sessionToken,
    );
    if (!user) {
      throw new UnauthorizedException('Invalid or expired session');
    }
    const challenge = await this.mfaService.getMfaChallenge(mfaToken);
    if (
      !challenge ||
      challenge.userId !== user.id ||
      challenge.realmId !== realm.id
    ) {
      throw new UnauthorizedException('Invalid or expired MFA token');
    }

    try {
      const sent = await this.smsOtp.sendCode({
        realm,
        userId: user.id,
        purpose: 'step_up',
        binding: mfaToken,
        ip: resolveClientIp(req),
      });
      return {
        status: 'sent',
        masked_phone: sent.maskedPhone,
        expires_at: sent.expiresAt.toISOString(),
        resend_available_at: sent.resendAvailableAt.toISOString(),
      };
    } catch (err) {
      if (err instanceof SmsOtpError) {
        throw new BadRequestException({
          error: err.code,
          message: err.message,
          ...(err.retryAfterSeconds
            ? { retry_after: err.retryAfterSeconds }
            : {}),
        });
      }
      throw err;
    }
  }

  /**
   * POST /realms/:realm/step-up/email
   *
   * Emails a code for an MFA step-up challenge to the session user, when
   * they turned email codes on. The code only answers that challenge
   * (`mfa_token`).
   */
  @Post('email')
  @ApiOperation({ summary: 'Email a code for an MFA step-up challenge' })
  @ApiResponse({
    status: 201,
    description: 'Code sent; returns the masked address',
  })
  @ApiResponse({
    status: 400,
    description: 'Email codes not available, or too many codes requested',
  })
  @ApiResponse({ status: 401, description: 'Invalid session or MFA token' })
  async sendEmail(
    @CurrentRealm() realm: Realm,
    @Body() body: { mfa_token?: string },
    @Req() req: Request,
  ) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment,@typescript-eslint/no-unsafe-member-access -- express Request.cookies typed as any
    const sessionToken: string | undefined = (req as any).cookies?.[
      SESSION_COOKIE
    ];
    const mfaToken = body?.mfa_token;
    if (!sessionToken || !mfaToken) {
      throw new BadRequestException(
        'mfa_token is required; session must be provided via the IDENPLANE_SESSION cookie',
      );
    }
    const user = await this.loginService.validateLoginSession(
      realm,
      sessionToken,
    );
    if (!user) {
      throw new UnauthorizedException('Invalid or expired session');
    }
    const challenge = await this.mfaService.getMfaChallenge(mfaToken);
    if (
      !challenge ||
      challenge.userId !== user.id ||
      challenge.realmId !== realm.id
    ) {
      throw new UnauthorizedException('Invalid or expired MFA token');
    }
    if (!this.emailOtp || !(await this.mfaService.isEmailEnabled(user.id))) {
      throw new BadRequestException({
        error: 'unavailable',
        message: 'Email codes are not set up for this account',
      });
    }
    try {
      const sent = await this.emailOtp.send({
        realm,
        user,
        binding: emailOtpBinding('step_up', mfaToken),
      });
      return {
        status: 'sent',
        masked_email: sent.maskedEmail,
        expires_at: sent.expiresAt.toISOString(),
      };
    } catch (err) {
      if (err instanceof EmailOtpError) {
        throw new BadRequestException({
          error: err.code,
          message: err.message,
        });
      }
      throw err;
    }
  }

  /** Second factors the user can answer a challenge with right now. */
  private async availableMethods(
    realm: Realm,
    userId: string,
  ): Promise<string[]> {
    const factors = await this.mfaService.getEnrolledFactors(userId);
    const methods: string[] = [];
    if (factors.includes('totp')) methods.push('totp');
    if (factors.includes('webauthn') && webAuthnCountsAsSecondFactor(realm)) {
      methods.push('webauthn');
    }
    if (factors.includes('sms') && SmsOtpService.canDeliver(realm)) {
      methods.push('sms');
    }
    if (factors.includes('email') && this.emailOtp) {
      const user = await this.loginService.findUserById(userId);
      if (user && (await this.emailOtp.canDeliver(realm, user))) {
        methods.push('email');
      }
    }
    methods.push('recovery');
    return methods;
  }

  /**
   * The second-factor answer of an MFA step-up: an authenticator or
   * recovery code (`otp`), a texted or emailed code (`method` sms/email
   * with `otp`), or a passkey or security key (`method` webauthn with the
   * assertion fields). Null when the body holds no answer at all.
   */
  private static stepUpAnswer(
    realm: Realm,
    body: {
      otp?: string;
      method?: string;
      id?: string;
      rawId?: string;
      response?: unknown;
      type?: string;
    },
    mfaToken: string,
  ): SecondFactorInput | null {
    if (body.method === 'webauthn') {
      const response = parseWebAuthnAnswer(
        JSON.stringify({
          id: body.id,
          rawId: body.rawId,
          response: body.response,
          type: body.type,
        }),
      );
      if (!response) return null;
      return {
        method: 'webauthn',
        realm,
        response,
        binding: webAuthnMfaBinding('step_up', mfaToken),
      };
    }
    if (!body.otp) return null;
    if (body.method === 'sms') {
      return {
        method: 'sms',
        code: body.otp,
        realmId: realm.id,
        purpose: 'step_up',
        binding: mfaToken,
      };
    }
    if (body.method === 'email') {
      return {
        method: 'email',
        code: body.otp,
        realmId: realm.id,
        binding: emailOtpBinding('step_up', mfaToken),
      };
    }
    return { method: 'otp', code: body.otp };
  }

  /**
   * POST /realms/:realm/step-up/verify
   *
   * Completes a step-up verification.  Accepts TOTP/OTP codes for MFA
   * step-ups.  On success, records the step-up against the session and
   * returns the new ACR level.
   */
  @Post('verify')
  @ApiOperation({ summary: 'Complete step-up verification' })
  @ApiResponse({
    status: 201,
    description: 'Step-up verified; returns new ACR level and AMR',
  })
  @ApiResponse({
    status: 400,
    description:
      'Bad request — missing parameters, unsupported ACR, or client not found',
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid session, expired MFA token, or wrong credential',
  })
  async verify(
    @CurrentRealm() realm: Realm,
    @Body()
    body: {
      acr: string;
      client_id: string;
      mfa_token?: string;
      otp?: string;
      /**
       * 'sms' or 'email' when `otp` is a texted or emailed code, 'webauthn'
       * for a passkey or security key (the assertion fields below);
       * otherwise `otp` is an authenticator or recovery code.
       */
      method?: string;
      password?: string;
      /**
       * The CAPTCHA answer of a password step-up, when the challenge asked
       * for one (`captcha`). The provider's own form field
       * (`g-recaptcha-response` / `h-captcha-response`) is read too.
       */
      captcha_token?: string;
      // WebAuthn assertion fields (AuthenticationResponseJSON shape)
      id?: string;
      rawId?: string;
      response?: {
        authenticatorData?: string;
        clientDataJSON?: string;
        signature?: string;
        userHandle?: string;
      };
      type?: string;
    },
    @Req() req: Request,
  ) {
    // Read the session token from the HttpOnly cookie — never from the request
    // body.  Accepting it in the body would allow it to be transmitted in URLs
    // or plain-text POST bodies, exposing it in server logs and browser history.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment,@typescript-eslint/no-unsafe-member-access -- express Request.cookies typed as any
    const session_token: string | undefined = (req as any).cookies?.[
      SESSION_COOKIE
    ];
    const { acr, client_id, mfa_token, password } = body;

    if (!session_token || !acr || !client_id) {
      throw new BadRequestException(
        'acr and client_id are required; session must be provided via the IDENPLANE_SESSION cookie',
      );
    }

    // Validate the SSO session
    const user = await this.loginService.validateLoginSession(
      realm,
      session_token,
    );
    if (!user) {
      throw new UnauthorizedException('Invalid or expired session');
    }

    // Look up the login session record to get its ID
    const loginSession = await this.getLoginSessionByToken(session_token);
    if (!loginSession) {
      throw new UnauthorizedException('Session not found');
    }

    // Look up the client to obtain the cache duration
    const client = await this.prisma.client.findUnique({
      where: { realmId_clientId: { realmId: realm.id, clientId: client_id } },
      select: { stepUpCacheDuration: true, requiredAcr: true },
    });
    if (!client) {
      throw new BadRequestException('Client not found');
    }

    const cacheDuration = client.stepUpCacheDuration ?? 900;

    // ── MFA / TOTP step-up ─────────────────────────────────────────────────
    if (acr === ACR_MFA) {
      const answer = mfa_token
        ? StepUpController.stepUpAnswer(realm, body, mfa_token)
        : null;
      if (!mfa_token || !answer) {
        throw new BadRequestException(
          body.method === 'webauthn'
            ? 'mfa_token and a full AuthenticationResponseJSON (id, rawId, response, type) are required for a WebAuthn MFA step-up'
            : 'mfa_token and otp are required for MFA step-up',
        );
      }

      const challenge =
        await this.mfaService.validateMfaChallengeWithAttemptCheck(mfa_token);
      if (!challenge) {
        throw new UnauthorizedException('Invalid or expired MFA token');
      }

      // Ensure this challenge belongs to the session user
      if (challenge.userId !== user.id) {
        throw new UnauthorizedException(
          'MFA token does not match session user',
        );
      }

      // Ensure the challenge was issued for this realm (prevents cross-realm token reuse)
      if (challenge.realmId !== realm.id) {
        this.logger.warn(
          `MFA cross-realm token use attempt: challenge realm ${challenge.realmId} used against realm ${realm.id}`,
        );
        throw new UnauthorizedException('Invalid or expired MFA token');
      }

      // Check TOTP rate limit before processing
      const rateLimitCheck = await this.bruteForceService.checkTotpRateLimit(
        realm,
        challenge.userId,
      );
      if (rateLimitCheck.blocked) {
        this.logger.warn(
          `TOTP rate limit exceeded for user ${challenge.userId} in realm ${realm.id}`,
        );
        throw new UnauthorizedException(
          'Too many failed attempts. Please try again later.',
        );
      }

      const { verified, factor } = await this.mfaService.verifySecondFactor(
        challenge.userId,
        answer,
      );
      if (!verified) {
        await this.bruteForceService.recordTotpFailure(
          realm,
          challenge.userId,
          resolveClientIp(req),
        );
        throw new UnauthorizedException('Invalid OTP code');
      }

      // Claim the MFA challenge; a parallel request may have won it
      if (!(await this.mfaService.consumeMfaChallenge(mfa_token))) {
        throw new UnauthorizedException('Invalid or expired MFA token');
      }

      // Reset TOTP failure tracking on successful verification
      await this.bruteForceService.resetTotpFailures(
        realm.id,
        challenge.userId,
      );

      // Record the step-up
      await this.stepUpService.recordStepUp(
        loginSession.id,
        ACR_MFA,
        cacheDuration,
      );

      return {
        status: 'success',
        acr: ACR_MFA,
        // RFC 8176 vocabulary: 'otp' for an authenticator, emailed or
        // recovery code, 'sms' for a
        // texted code, 'hwk' for a passkey or security key. The session
        // already proved 'pwd'.
        amr: ['pwd', amrOfSecondFactor(factor)],
      };
    }

    // ── Password re-authentication step-up ────────────────────────────────
    if (acr === ACR_PASSWORD) {
      if (!password) {
        throw new BadRequestException(
          'password is required for password step-up',
        );
      }

      const ip = resolveClientIp(req);
      let verified;
      try {
        verified = await this.loginService.validateCredentials(
          realm,
          user.username,
          password,
          ip,
          {
            // After failed sign-ins (captchaOnLogin), a CAPTCHA before the
            // password, as on the sign-in page. A missing or wrong one gets
            // the answer a wrong password gets and is not counted as one.
            beforePasswordCheck: () =>
              this.loginCaptcha.enforce(
                realm,
                ip,
                user.id,
                body.captcha_token ?? captchaTokenFrom(realm, body),
                hostedPageHostname(),
              ),
          },
        );
      } catch (err) {
        // Fails closed when the CAPTCHA cannot be verified.
        if (err instanceof LoginCaptchaUnavailableException) throw err;
        throw await this.invalidPassword(realm, ip, user.id);
      }

      if (verified.passwordChangeRequired) {
        throw new UnauthorizedException(
          'Change your temporary password before using password step-up',
        );
      }

      await this.stepUpService.recordStepUp(
        loginSession.id,
        ACR_PASSWORD,
        cacheDuration,
      );

      return {
        status: 'success',
        acr: ACR_PASSWORD,
        amr: ['pwd'],
      };
    }

    // ── WebAuthn step-up ───────────────────────────────────────────────────
    if (acr === ACR_WEBAUTHN) {
      // Expect a complete AuthenticationResponseJSON produced by the browser's
      // navigator.credentials.get() call.  The required top-level fields are:
      //   id, rawId, response.authenticatorData, response.clientDataJSON,
      //   response.signature, and type === 'public-key'.
      const {
        id,
        rawId,
        response: assertionResponse,
        type,
      } = body as {
        id?: string;
        rawId?: string;
        response?: {
          authenticatorData?: string;
          clientDataJSON?: string;
          signature?: string;
          userHandle?: string;
        };
        type?: string;
      };

      if (!id || !rawId || !assertionResponse || type !== 'public-key') {
        throw new BadRequestException(
          'WebAuthn step-up requires a full AuthenticationResponseJSON: id, rawId, response, and type must be provided',
        );
      }

      const { authenticatorData, clientDataJSON, signature } =
        assertionResponse;
      if (!authenticatorData || !clientDataJSON || !signature) {
        throw new BadRequestException(
          'WebAuthn step-up requires a full assertion response: authenticatorData, clientDataJSON, and signature must be provided',
        );
      }

      // Delegate to WebAuthnService which calls verifyAuthenticationResponse()
      // from @simplewebauthn/server.  It retrieves and consumes the stored
      // challenge from PendingAction, verifies the RP ID hash in
      // authenticatorData, and validates the signature against the stored
      // public key — preventing replay attacks and credential stuffing.
      let verifiedUser: { id: string };
      try {
        const result = await this.webAuthnService.verifyAuthentication(realm, {
          id,
          rawId,
          response: {
            authenticatorData,
            clientDataJSON,
            signature,
            userHandle: assertionResponse.userHandle,
          },
          type: 'public-key',
          clientExtensionResults: {},
        });
        verifiedUser = result.user;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        throw new UnauthorizedException(
          'WebAuthn verification failed: ' + message,
        );
      }

      // Confirm the verified passkey actually belongs to the session's user.
      if (verifiedUser.id !== user.id) {
        throw new UnauthorizedException(
          'WebAuthn credential does not belong to the session user',
        );
      }

      await this.stepUpService.recordStepUp(
        loginSession.id,
        ACR_WEBAUTHN,
        cacheDuration,
      );

      return {
        status: 'success',
        acr: ACR_WEBAUTHN,
        amr: ['hwk'],
      };
    }

    throw new BadRequestException(`Unsupported ACR value: ${acr}`);
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  /**
   * The CAPTCHA a password step-up must answer (captchaOnLogin), or null
   * while none is required: the provider, its site key and the field the
   * answer may be posted in (`captcha_token` is always accepted).
   */
  private async passwordCaptcha(
    realm: Realm,
    ip: string,
    userId: string,
  ): Promise<{
    provider: string;
    site_key: string;
    script_url: string;
    token_field: string;
  } | null> {
    if (!realm.captchaOnLogin) return null;
    const widget = captchaProviderWidget(realm);
    if (!widget) return null;
    if (!(await this.loginCaptcha.isRequired(realm, ip, userId))) return null;
    return {
      provider: widget.provider,
      site_key: widget.siteKey,
      script_url: widget.scriptUrl,
      token_field: widget.tokenField,
    };
  }

  /**
   * "Invalid password" (401). When the next attempt must come with a
   * CAPTCHA answer (captchaOnLogin), it says so (`captcha_required`) and
   * carries the widget to render (`captcha`), as the sign-in page then
   * shows it.
   */
  private async invalidPassword(
    realm: Realm,
    ip: string,
    userId: string,
  ): Promise<UnauthorizedException> {
    let captcha: Awaited<ReturnType<StepUpController['passwordCaptcha']>> =
      null;
    try {
      captcha = await this.passwordCaptcha(realm, ip, userId);
    } catch (err) {
      // Only a hint: the next attempt checks again.
      this.logger.warn(
        `Could not tell whether step-up needs a CAPTCHA in realm "${realm.name}": ${(err as Error).message}`,
      );
    }
    return captcha
      ? new UnauthorizedException({
          statusCode: 401,
          message: 'Invalid password',
          error: 'Unauthorized',
          captcha_required: true,
          captcha,
        })
      : new UnauthorizedException('Invalid password');
  }

  private async getLoginSessionByToken(sessionToken: string) {
    const tokenHash = this.crypto.sha256(sessionToken);
    return this.prisma.loginSession.findUnique({ where: { tokenHash } });
  }
}
