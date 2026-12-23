import { mcpKind } from '../mcp/mcp-config.js';
import {
  rememberMfaRestart,
  sendMfaFailure,
  validatedMfaRequest,
} from './hosted-oauth.js';
import { Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Realm, User } from '@prisma/client';
import { OAuthService } from '../oauth/oauth.service.js';
import { EventsService } from '../events/events.service.js';
import { LoginEventType } from '../events/event-types.js';
import { loginEventDetails } from '../events/login-event-details.js';
import { MfaService, MFA_ENROLLMENT_TTL_SECONDS } from '../mfa/mfa.service.js';
import type { PendingMfa, VerifiedFactor } from '../mfa/mfa.service.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { ACR_MFA, ACR_PASSWORD, satisfiesAcr } from '../authn-core/acr.js';
import {
  amrForFactor,
  amrWithOtp,
  type AuthContext,
} from '../authn-core/auth-context.js';
import {
  MFA_CHALLENGE_COOKIE,
  MFA_ENROLLMENT_COOKIE,
  SESSION_COOKIE,
} from '../authn-core/cookies.js';
import type { AuthorizeParams } from '../authn-core/oauth-params.js';
import {
  UNMET_AUTHENTICATION_REQUIREMENTS,
  isEnforceAcrOnFreshLoginEnabled,
} from '../authn-core/acr-enforcement.js';
import { essentialAcrFromClaimsParam } from '../authn-core/flow-assurance.js';
import { LoginService } from './login.service.js';
import { StepUpService } from '../step-up/step-up.service.js';
import { SessionIssuer } from './session-issuer.service.js';
import { PostAuthService, authorizationError } from './post-auth.service.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import type { AuthorizationFormPost } from '../oauth/authorization-response.js';
import { serverText } from '../theme/server-messages.js';

export { MFA_CHALLENGE_COOKIE };

/**
 * What happens after a user has proven who they are with a first factor
 * (a password, or a federated login at an external identity provider).
 *
 * Every first-factor path goes through here so they all apply the same
 * realm policy — the TOTP challenge, required-MFA enrolment — and finish the
 * same way: an SSO session that records how it was established, the login
 * event, the consent screen and the authorization code. Keeping this in one
 * place is what stops a second sign-in path from silently skipping MFA.
 */
@Injectable()
export class LoginFlowService {
  constructor(
    private readonly oauthService: OAuthService,
    private readonly eventsService: EventsService,
    private readonly mfaService: MfaService,
    private readonly sessionIssuer: SessionIssuer,
    private readonly postAuth: PostAuthService,
    private readonly themeRender: ThemeRenderService,
    private readonly loginService: LoginService,
    private readonly stepUpService: StepUpService,
  ) {}

  /** Both a fresh sign-in and a validated SSO session use the hosted pages. */
  async startMfa(
    realm: Realm,
    user: User,
    oauthParams: Record<string, string>,
    options: {
      enrolled: boolean;
      primaryAmr: string[];
      rememberMe?: boolean;
      stepUpSessionId?: string;
    },
    res: Response,
  ): Promise<void> {
    const {
      enrolled,
      primaryAmr,
      rememberMe = false,
      stepUpSessionId,
    } = options;
    let token: string;
    try {
      token = enrolled
        ? await this.mfaService.createMfaChallenge(
            user.id,
            realm.id,
            oauthParams,
            undefined,
            primaryAmr,
            rememberMe,
            stepUpSessionId,
          )
        : await this.mfaService.createMfaEnrollment({
            userId: user.id,
            realmId: realm.id,
            oauthParams,
            primaryAmr,
            rememberMe,
            stepUpSessionId,
          });
    } catch {
      return sendMfaFailure(
        realm,
        res,
        this.themeRender,
        this.oauthService,
        oauthParams,
      );
    }

    // No new SSO session until the factor is verified. The short-lived
    // cookie points to the pending authorization request on the server.
    res.cookie(enrolled ? MFA_CHALLENGE_COOKIE : MFA_ENROLLMENT_COOKIE, token, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: (enrolled ? 5 * 60 : MFA_ENROLLMENT_TTL_SECONDS) * 1000,
      path: `/realms/${realm.name}`,
    });
    if (enrolled) {
      rememberMfaRestart(realm.name, oauthParams, res);
      return res.redirect(`/realms/${realm.name}/totp`);
    }
    return res.redirect(
      `/realms/${realm.name}/account/totp-setup?info=${encodeURIComponent(serverText('msgMfaSetupRequired'))}`,
    );
  }

  async continueAfterPrimaryAuth(
    realm: Realm,
    user: User,
    oauthParams: Record<string, string>,
    options: { primaryAmr: string[]; rememberMe?: boolean },
    req: Request,
    res: Response,
  ): Promise<void> {
    // A client that requires MFA (or stronger) makes MFA required for this
    // sign-in, exactly like a realm that requires it: enrolled users answer a
    // challenge, others enrol first.
    const client = oauthParams['client_id']
      ? await this.oauthService.validateAuthRequest(
          realm,
          oauthParams as unknown as AuthorizeParams,
        )
      : null;
    // Where the login is bound to a custom flow, a built-in path (a
    // federated sign-in) may not finish it: refuse now, before any second
    // factor is challenged or consumed. No-op without the runtime switch.
    await this.sessionIssuer.assertBuiltInSignInAllowed(realm, client);
    // A password with any second factor reaches MFA at most: a client that
    // requires more (a passkey) cannot be satisfied on this path at all.
    if (client?.requiredAcr && !satisfiesAcr(ACR_MFA, client.requiredAcr)) {
      return this.sendBrowserResult(
        realm,
        res,
        authorizationError(
          oauthParams,
          UNMET_AUTHENTICATION_REQUIREMENTS,
          'This application requires signing in with a passkey',
        ),
      );
    }
    // With ENFORCE_ACR_ON_FRESH_LOGIN, an `acr` the request asks for as an
    // Essential Claim is mandatory, like the client's own requirement: a
    // level this path cannot reach (a passkey, an unknown value) ends with
    // unmet_authentication_requirements, MFA makes the second factor (or
    // its enrolment) required.
    const essential =
      client && isEnforceAcrOnFreshLoginEnabled()
        ? essentialAcrFromClaimsParam(oauthParams['claims'])
        : null;
    if (
      essential &&
      (essential.kind === 'unsupported' ||
        !satisfiesAcr(ACR_MFA, essential.acr))
    ) {
      return this.sendBrowserResult(
        realm,
        res,
        authorizationError(
          oauthParams,
          UNMET_AUTHENTICATION_REQUIREMENTS,
          'The requested authentication level cannot be met by this sign-in',
        ),
      );
    }
    const essentialRequiresMfa =
      essential?.kind === 'acr' && satisfiesAcr(essential.acr, ACR_MFA);
    const clientRequiresMfa =
      !!client?.requiredAcr && satisfiesAcr(client.requiredAcr, ACR_MFA);
    const mfaRequired =
      clientRequiresMfa ||
      (client &&
        mcpKind(client) === 'connector' &&
        (await this.oauthService.mcpAccess(user.id)) === 'mfa') ||
      essentialRequiresMfa ||
      (await this.mfaService.isMfaRequired(realm, user.id));
    const mfaEnabled = await this.mfaService.isMfaEnabled(user.id);

    if (mfaEnabled || mfaRequired) {
      return this.startMfa(
        realm,
        user,
        oauthParams,
        {
          ...options,
          enrolled: mfaEnabled,
        },
        res,
      );
    }

    // No second factor needed.
    return this.completeLogin(
      realm,
      user,
      oauthParams,
      req,
      res,
      { acr: ACR_PASSWORD, amr: options.primaryAmr },
      { rememberMe: options.rememberMe },
    );
  }

  /** Only the stored request can supply the callback, response mode and state. */
  async denyMfaAuthorization(
    realm: Realm,
    pending: PendingMfa,
    res: Response,
  ): Promise<void> {
    const params = await validatedMfaRequest(
      realm,
      this.oauthService,
      pending.oauthParams,
    );
    if (!params) return res.redirect(`/realms/${realm.name}/login`);
    this.sendBrowserResult(
      realm,
      res,
      authorizationError(
        params,
        'access_denied',
        'User cancelled MFA enrolment',
      ),
    );
  }

  /** Finish a verified factor without turning a step-up into a new login. */
  async completeMfa(
    realm: Realm,
    user: User,
    pending: PendingMfa,
    factor: VerifiedFactor | undefined,
    req: Request,
    res: Response,
  ): Promise<void> {
    const { oauthParams = {}, stepUpSessionId, rememberMe } = pending;
    const context = {
      acr: ACR_MFA,
      amr: amrForFactor(pending.primaryAmr, factor),
    };
    const fail = () =>
      sendMfaFailure(
        realm,
        res,
        this.themeRender,
        this.oauthService,
        oauthParams,
      );
    try {
      if (!stepUpSessionId) {
        return await this.completeLogin(
          realm,
          user,
          oauthParams,
          req,
          res,
          context,
          { rememberMe },
        );
      }
      const session = await this.loginService.validateStepUpSession(
        realm,
        (req.cookies as Record<string, string>)?.[SESSION_COOKIE],
        stepUpSessionId,
        user.id,
      );
      if (!session) return fail();

      const client = await this.oauthService.validateAuthRequest(
        realm,
        oauthParams as unknown as AuthorizeParams,
      );
      await this.sessionIssuer.assertBuiltInSignInAllowed(realm, client);
      const risk = await this.stepUpService.getRiskRequiredAcr(
        realm.id,
        user.id,
      );
      if (risk && !satisfiesAcr(context.acr, risk)) return fail();
      await this.stepUpService.recordStepUp(
        session.id,
        context.acr,
        client.stepUpCacheDuration,
      );
      const result = await this.postAuth.continueAuthorization(
        realm,
        user,
        client,
        oauthParams,
        { ...context, authTime: session.createdAt },
        req,
      );
      this.sendBrowserResult(realm, res, result);
    } catch {
      return fail();
    }
  }

  /**
   * Create the SSO session at the level that was actually satisfied, then
   * continue the OAuth request: account page, consent screen or code.
   */
  async completeLogin(
    realm: Realm,
    user: User,
    oauthParams: Record<string, string>,
    req: Request,
    res: Response,
    authContext: AuthContext = {},
    options: { rememberMe?: boolean } = {},
  ): Promise<void> {
    if (user.passwordChangeRequired && authContext.amr?.includes('pwd')) {
      const query = new URLSearchParams(oauthParams);
      query.set('error', serverText('msgTemporaryPasswordChangeRequired'));
      res.redirect(`/realms/${realm.name}/login?${query.toString()}`);
      return;
    }
    const result = await this.finishLogin(
      realm,
      user,
      oauthParams,
      req,
      res,
      authContext,
      options,
    );
    this.sendBrowserResult(realm, res, result);
  }

  private sendBrowserResult(
    realm: Realm,
    res: Response,
    result: string | AuthorizationFormPost,
  ): void {
    if (typeof result === 'string') res.redirect(302, result);
    else this.themeRender.renderAuthorizationForm(res, realm, result);
  }

  /**
   * What `completeLogin` does, returning the redirect or form response: for the passkey sign-in, whose script reads JSON. Every
   * built-in sign-in that ends in a session finishes here, so the cookie,
   * the event and the decisions after it are the same for all of them.
   */
  async finishLogin(
    realm: Realm,
    user: User,
    oauthParams: Record<string, string>,
    req: Request,
    res: Response,
    authContext: AuthContext = {},
    options: { rememberMe?: boolean } = {},
  ): Promise<string | AuthorizationFormPost> {
    // Validate OAuth request (including redirect_uri) BEFORE creating session
    let client;
    if (oauthParams['client_id']) {
      client = await this.oauthService.validateAuthRequest(
        realm,
        oauthParams as unknown as AuthorizeParams,
      );
    }

    // One auth_time for the session and the code issued now, so silent SSO
    // later reports the same value (OIDC Core 2, prompt=none).
    authContext = {
      ...authContext,
      authTime: authContext.authTime ?? new Date(),
    };

    // Session fixation: any session the browser already holds is replaced.
    await this.sessionIssuer.issue(realm, user, authContext, req, res, {
      rememberMe: options.rememberMe,
      client,
    });

    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.LOGIN,
      userId: user.id,
      clientId: oauthParams['client_id'],
      ipAddress: resolveClientIp(req),
      details: loginEventDetails(authContext),
    });

    // Account page (or a pending SAML request), client policy, consent
    // screen or authorization code.
    return this.postAuth.continueAuthorization(
      realm,
      user,
      client,
      oauthParams,
      authContext,
      req,
    );
  }

  /** The methods to record once TOTP completes a sign-in (RFC 8176). */
  static amrWithOtp(primaryAmr: string[] | undefined): string[] {
    return amrWithOtp(primaryAmr);
  }

  /**
   * RFC 8176 methods after a second factor: `sms` for a texted code, `otp`
   * for an authenticator or recovery code.
   */
  static amrForFactor(
    primaryAmr: string[] | undefined,
    factor: VerifiedFactor | undefined,
  ): string[] {
    return amrForFactor(primaryAmr, factor);
  }
}
