import { mcpKind } from '../mcp/mcp-config.js';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpException,
  Optional,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Realm } from '@prisma/client';
import {
  authorizationResponse,
  sendAuthorizationResponse,
} from './authorization-response.js';
import {
  AuthorizationRequestError,
  OAuthService,
  type SatisfiedAuthContext,
} from './oauth.service.js';
import { RequestObjectService } from './request-object.service.js';
import { LoginFlowService } from '../login/login-flow.service.js';
import { MfaService } from '../mfa/mfa.service.js';
import { WebAuthnService } from '../webauthn/webauthn.service.js';
import { LoginService } from '../login/login.service.js';
import { I18nService } from '../theme/i18n.service.js';
import { checkRememberedConsent } from '../consent/consent-preferences.js';
import { ConsentService } from '../consent/consent.service.js';
import { StepUpService } from '../step-up/step-up.service.js';
import {
  ACR_MFA,
  ACR_WEBAUTHN,
  amrForSessionAcr,
  resolveRequiredAcr,
} from '../authn-core/acr.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';
import {
  pickOAuthParams,
  type AuthorizeParams,
} from '../authn-core/oauth-params.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import { FlowRuntimeService } from '../auth-flow/flow-runtime.service.js';
import {
  UNMET_AUTHENTICATION_REQUIREMENTS,
  isEnforceAcrOnFreshLoginEnabled,
  relayParamKeys,
} from '../authn-core/acr-enforcement.js';
import {
  acrFromClaimsParam,
  essentialAcrFromClaimsParam,
} from '../authn-core/flow-assurance.js';
import { serverText } from '../theme/server-messages.js';
import {
  PushedAuthorizationService,
  requiresPushedAuthorizationRequests,
} from './par.service.js';

/**
 * Why the `prompt` of an authorization request is invalid, or `undefined`.
 * `none` cannot be combined with other values (OIDC Core §3.1.2.1).
 */
export function promptProblem(prompt: string | undefined): string | undefined {
  const prompts = (prompt ?? '').split(/\s+/).filter(Boolean);
  return prompts.includes('none') && prompts.length !== 1
    ? 'prompt=none cannot be combined with other prompt values'
    : undefined;
}

/**
 * Whether a sign-in at `authenticatedAt` is older than the request's
 * `max_age` (seconds). An invalid max_age is ignored, as before.
 */
export function sessionTooOld(
  maxAge: string | undefined,
  authenticatedAt: Date | undefined,
  now = Date.now(),
): boolean {
  if (maxAge === undefined || !/^\d+$/.test(maxAge)) return false;
  if (!authenticatedAt) return true;
  return now - authenticatedAt.getTime() > Number(maxAge) * 1000;
}

/**
 * Keeps only string parameters, as a query string would carry. A repeated
 * `resource` (RFC 8707 §2) is the exception: its values are kept, joined by
 * spaces, as the hosted forms carry them (a URI has no spaces).
 */
export function stringParams(
  body: Record<string, unknown>,
): Record<string, string> {
  const params = Object.create(null) as Record<string, string>;
  for (const [key, value] of Object.entries(body ?? {})) {
    if (typeof value === 'string') params[key] = value;
    else if (
      key === 'resource' &&
      Array.isArray(value) &&
      value.every((v) => typeof v === 'string')
    ) {
      params[key] = value.join(' ');
    }
  }
  return params;
}

@ApiTags('OAuth')
@Controller('realms/:realmName/protocol/openid-connect')
@UseGuards(RealmGuard)
@Public()
export class OAuthController {
  constructor(
    private readonly oauthService: OAuthService,
    private readonly loginService: LoginService,
    private readonly consentService: ConsentService,
    private readonly stepUpService: StepUpService,
    private readonly themeRender: ThemeRenderService,
    private readonly flowRuntime: FlowRuntimeService,
    private readonly requestObjects: RequestObjectService,
    private readonly loginFlow: LoginFlowService,
    private readonly mfa: MfaService,
    private readonly webAuthn: WebAuthnService,
    @Optional() private readonly i18n?: I18nService,
    @Optional() private readonly par?: PushedAuthorizationService,
  ) {}

  @Get('auth')
  @ApiOperation({ summary: 'Authorization endpoint (code flow)' })
  @ApiResponse({
    status: 302,
    description:
      'Redirect to login page or redirect_uri with authorization code',
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid request — missing or invalid OAuth parameters',
  })
  async authorize(
    @CurrentRealm() realm: Realm,
    @Query() query: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // A repeated `resource` (RFC 8707 §2): its values, space-separated.
    const sent = stringParams(query);
    let params = sent;
    try {
      if (Object.keys(query ?? {}).some((name) => !Object.hasOwn(sent, name))) {
        throw new BadRequestException(serverText('msgRequestNotProcessed'));
      }
      const hasRequest = sent['request'] !== undefined;
      if (hasRequest && sent['request_uri'] !== undefined) {
        throw new AuthorizationRequestError(
          'invalid_request',
          'Send either request or request_uri',
        );
      }
      const pushed = await this.pushedRequest(realm, sent);
      const signed = hasRequest
        ? await this.requestObjects.fromAuthorizationEndpoint(
            realm,
            sent['client_id'],
            sent['request'],
          )
        : null;
      params = pushed ?? signed ?? sent;
      // OIDC ui_locales: the application's choice of language is kept in the
      // locale cookie, so the login page this redirects to (and every form
      // post after it) is in that language.
      if (this.i18n && typeof params['ui_locales'] === 'string') {
        this.i18n.rememberLocale(
          req,
          res,
          realm,
          this.i18n.resolveLocale(
            {
              query: { ui_locales: params['ui_locales'] },
            } as unknown as Request,
            realm,
          ),
        );
      }
      await this.authorizeInternal(
        realm,
        params,
        req,
        res,
        pushed !== null,
        signed !== null,
      );
    } catch (err) {
      // A failed request object cannot supply an error callback or state.
      // For validation errors use only a callback registered to the client.
      if (
        err instanceof AuthorizationRequestError &&
        (err.useCallback || err.oauthError === 'invalid_request_object') &&
        (await this.tryRedirectValidationError(realm, params, res, err))
      ) {
        return;
      }
      // The authorize endpoint is reached by the end-user's browser, so a
      // validation failure (bad client_id / redirect_uri / response_type / PKCE)
      // must render a themed error page rather than leak a raw JSON exception.
      // These failures occur before a trusted redirect_uri is established, so a
      // page (not a redirect) is the safe choice.
      const status = err instanceof HttpException ? err.getStatus() : 400;
      res.status(status);
      this.themeRender.render(
        res,
        realm,
        'login',
        'error',
        {
          pageTitle: serverText('pageTitleRequestError'),
          errorTitle: serverText('errorTitleCannotComplete'),
          errorMessage: this.describeAuthError(err),
          backUrl: `/realms/${realm.name}/login`,
        },
        req,
      );
    }
  }

  /**
   * OIDC Core §3.1.2.1: the authorization endpoint MUST accept POST with the
   * parameters form-encoded in the body, and treat them like a GET's query.
   */
  @Post('auth')
  @ApiOperation({ summary: 'Authorization endpoint (code flow, POST)' })
  @ApiResponse({
    status: 302,
    description:
      'Redirect to login page or redirect_uri with authorization code',
  })
  async authorizePost(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    return this.authorize(realm, body, req, res);
  }

  private async tryRedirectValidationError(
    realm: Realm,
    params: Record<string, unknown>,
    res: Response,
    error: AuthorizationRequestError,
  ): Promise<boolean> {
    const { client_id: clientId, redirect_uri: redirectUri, state } = params;
    if (typeof redirectUri !== 'string' || !URL.canParse(redirectUri)) {
      return false;
    }
    try {
      await this.oauthService.validateClientRedirect(
        realm,
        clientId,
        redirectUri,
      );
    } catch (err) {
      if (err instanceof HttpException) return false;
      throw err;
    }
    this.redirectWithError(
      res,
      realm,
      {
        redirect_uri: redirectUri,
        state: typeof state === 'string' ? state : undefined,
        response_mode:
          error.useCallback === 'requested' &&
          typeof params['response_mode'] === 'string'
            ? params['response_mode']
            : undefined,
      },
      error.oauthError,
      error.message,
    );
    return true;
  }

  /**
   * RFC 9126 §4: a `request_uri` the PAR endpoint issued stands for the
   * parameters its client pushed; returns them, or `null` when the request
   * has no `request_uri`. Only request_uris of the PAR endpoint are
   * accepted; one pointing anywhere else is never fetched.
   *
   * The request_uri must come with the `client_id` that pushed it, and is
   * used up here. Every other parameter sent next to it is ignored, as
   * RFC 9126 §4 allows: what the client pushed (and authenticated) is what
   * the request is, whatever the browser adds.
   *
   * An unknown, expired, used or other client's request_uri is refused with
   * an error page: there is no redirect_uri to trust yet.
   */
  private async pushedRequest(
    realm: Realm,
    query: Record<string, string>,
  ): Promise<Record<string, string> | null> {
    const requestUri = query['request_uri'];
    if (requestUri === undefined) return null;
    const clientId = query['client_id'];
    const pushed =
      typeof requestUri === 'string' && typeof clientId === 'string'
        ? await this.par?.consume(realm, clientId, requestUri)
        : null;
    if (!pushed) {
      throw new BadRequestException(serverText('msgSignInRequestExpired'));
    }
    return pushed;
  }

  private async authorizeInternal(
    realm: Realm,
    query: Record<string, string>,
    req: Request,
    res: Response,
    fromPushedRequest: boolean,
    fromSignedRequest: boolean,
  ) {
    // Validate OAuth params (client_id, redirect_uri, etc.) early
    const client = await this.oauthService.validateAuthRequest(
      realm,
      query as unknown as AuthorizeParams,
    );

    const pushed = requiresPushedAuthorizationRequests(realm, client);
    const signed = client.requireSignedRequestObject === true;
    // A hosted continuation can return with the parameters of a live grant.
    // A by-value request cannot stand in for PAR where PAR is required.
    const signedParams =
      signed && !fromSignedRequest
        ? await this.par?.signedGrantParams(realm, query, pushed)
        : undefined;
    const hasPushedRequest =
      fromPushedRequest ||
      (!fromSignedRequest &&
        (signed
          ? Boolean(signedParams)
          : pushed &&
            (await this.par?.hasGrant(realm, query, { pushed, signed }))));
    if (
      (pushed && !hasPushedRequest) ||
      (signed && !fromSignedRequest && !signedParams)
    ) {
      return this.redirectWithError(
        res,
        realm,
        query,
        'invalid_request',
        pushed && !hasPushedRequest
          ? 'Pushed authorization requests are required for this client'
          : 'A signed authorization request object is required for this client',
      );
    }

    if (signedParams) query = signedParams;

    // A scope the client may not have, or a resource the realm does not
    // serve, is refused before anyone signs in (RFC 6749 §4.1.2.1,
    // RFC 8707 §2).
    const targets = await this.oauthService.checkTargets(realm, client, query);
    if (targets.error !== undefined) {
      return this.redirectWithError(
        res,
        realm,
        query,
        targets.error,
        targets.description,
      );
    }

    const connector = mcpKind(client) === 'connector';
    const prompts = (query['prompt'] ?? '').split(/\s+/).filter(Boolean);
    const silent = prompts.includes('none');
    const badPrompt = promptProblem(query['prompt']);
    if (badPrompt) {
      return this.redirectWithError(
        res,
        realm,
        query,
        'invalid_request',
        badPrompt,
      );
    }

    if (fromSignedRequest && signed) {
      await this.par?.recordSignedRequestGrant(realm, query);
    }

    // A login bound to a custom flow runs it; a misconfigured binding fails
    // closed, before any SSO session can answer for it. (Without
    // AUTH_FLOW_RUNTIME_ENABLED or the realm switch this is always legacy,
    // decided without a database read.)
    const flowBinding = await this.flowRuntime.resolveBinding(realm, client);
    if (flowBinding.kind === 'misconfigured') {
      throw new ServiceUnavailableException(
        FlowRuntimeService.misconfiguredMessage,
      );
    }
    const boundFlow = flowBinding.kind === 'bound' ? flowBinding.flow : null;

    // Check for existing SSO session cookie
    const sessionCookie = (req.cookies as Record<string, string>)?.[
      SESSION_COOKIE
    ];
    if (sessionCookie) {
      const loginSession = await this.loginService.sessionForAuthorization(
        realm,
        sessionCookie,
      );
      if (loginSession) {
        const { user } = loginSession;
        // prompt=select_account asks the user to choose the account (OIDC
        // Core §3.1.2.1). As in Keycloak, which has a single account per
        // browser, that is the sign-in page: the session is not reused
        // silently, and signing in there may switch to another account.
        if (prompts.includes('login') || prompts.includes('select_account')) {
          if (boundFlow) {
            return this.flowRuntime.beginFromAuthorize(
              realm,
              boundFlow,
              query,
              req,
              res,
            );
          }
          return this.handlePromptLogin(res, realm.name, query);
        }

        // OIDC Core §3.1.2.1 max_age: a sign-in older than this many seconds
        // must be repeated (silently impossible, so login_required).
        if (sessionTooOld(query['max_age'], loginSession.createdAt)) {
          if (silent) {
            return this.redirectWithError(
              res,
              realm,
              query,
              'login_required',
              'The sign-in is older than max_age',
            );
          }
          if (boundFlow) {
            return this.flowRuntime.beginFromAuthorize(
              realm,
              boundFlow,
              query,
              req,
              res,
            );
          }
          return this.handlePromptLogin(res, realm.name, query);
        }

        // Resolve the ACR actually satisfied by the existing SSO session so it
        // can be reflected in any code issued silently below.
        const sessionAcr =
          await this.stepUpService.getLoginSessionAcr(loginSession);

        // A weak SSO session needs the hosted challenge (or enrolment),
        // even if the connector did not ask for a particular ACR.
        if (
          connector &&
          (await this.oauthService.mcpAccess(user.id, sessionAcr)) === 'mfa'
        ) {
          if (silent)
            return this.redirectWithError(
              res,
              realm,
              query,
              'interaction_required',
              'Administrator MFA is required',
            );
          if (boundFlow)
            return this.flowRuntime.beginFromAuthorize(
              realm,
              boundFlow,
              query,
              req,
              res,
            );
          return this.handlePromptLogin(res, realm.name, query);
        }

        // A client bound to a flow is only served by a session at least as
        // strong as that flow requires of this user (its conditions evaluated
        // for them). A weaker session signs in again through the flow.
        if (
          boundFlow &&
          !this.stepUpService.satisfiesAcr(
            sessionAcr,
            await this.flowRuntime.ssoRequiredAcr(
              realm,
              boundFlow,
              user,
              client.clientId,
            ),
          )
        ) {
          if (silent) {
            return this.redirectWithError(
              res,
              realm,
              query,
              'interaction_required',
              'Additional authentication is required',
            );
          }
          return this.flowRuntime.beginFromAuthorize(
            realm,
            boundFlow,
            query,
            req,
            res,
          );
        }

        // Keep the server's floor separate from voluntary preferences.
        // An unavailable preference must never mask a mandatory MFA step.
        const enforceAcr = isEnforceAcrOnFreshLoginEnabled();
        const essential = enforceAcr
          ? essentialAcrFromClaimsParam(query['claims'])
          : null;
        if (essential?.kind === 'unsupported') {
          return this.redirectWithError(
            res,
            realm,
            query,
            UNMET_AUTHENTICATION_REQUIREMENTS,
            'The requested authentication level is not supported',
          );
        }
        const risk = await this.stepUpService.getRiskRequiredAcr(
          realm.id,
          user.id,
        );
        // A password session can predate a realm or membership requirement.
        // Apply it as a mandatory step-up just like the client's requiredAcr.
        const policyRequiresMfa =
          !this.stepUpService.satisfiesAcr(sessionAcr, ACR_MFA) &&
          (await this.mfa.isMfaPolicyRequired(realm, user.id));
        const mandatory = resolveRequiredAcr(
          client.requiredAcr,
          risk,
          essential?.acr,
          policyRequiresMfa ? ACR_MFA : null,
        );
        const target = resolveRequiredAcr(
          mandatory,
          query['acr_values']?.split(/\s+/).find(Boolean),
          enforceAcr ? acrFromClaimsParam(query['claims']) : null,
        );

        if (target && !this.stepUpService.satisfiesAcr(sessionAcr, target)) {
          const required =
            !!mandatory &&
            !this.stepUpService.satisfiesAcr(sessionAcr, mandatory);
          const passkey =
            target === ACR_WEBAUTHN &&
            realm.webAuthnEnabled &&
            (await this.webAuthn.hasCredentials(user.id, realm.id));
          const enrolled = !passkey && (await this.mfa.isMfaEnabled(user.id));

          // A voluntary request alone never forces enrolment, even with
          // prompt=none. Continue through normal consent at the actual ACR.
          if (required || passkey || (target === ACR_MFA && enrolled)) {
            if (silent) {
              return this.redirectWithError(
                res,
                realm,
                query,
                'interaction_required',
                'Additional authentication is required',
              );
            }
            if (mandatory === ACR_WEBAUTHN && !passkey) {
              return this.redirectWithError(
                res,
                realm,
                query,
                UNMET_AUTHENTICATION_REQUIREMENTS,
                'The requested authentication level cannot be met by this sign-in',
              );
            }
            if (boundFlow) {
              return this.flowRuntime.beginFromAuthorize(
                realm,
                boundFlow,
                query,
                req,
                res,
              );
            }
            if (passkey) {
              return this.handlePromptLogin(res, realm.name, query);
            }
            // Store only the hosted authorization parameters. An explicitly
            // empty state must still be echoed in the response.
            const pending = pickOAuthParams(query, relayParamKeys());
            if (query['state'] === '') pending['state'] = '';
            return this.loginFlow.startMfa(
              realm,
              user,
              pending,
              {
                enrolled,
                primaryAmr: loginSession.amr.length
                  ? loginSession.amr
                  : amrForSessionAcr(sessionAcr),
                stepUpSessionId: loginSession.id,
              },
              res,
            );
          }
        }

        // Derive the satisfied auth context for any code issued via silent SSO.
        // The session ACR is authoritative; the amr is derived from it: an
        // MFA-or-stronger session implies the second factor was performed.
        // When the session is still at the level it was established with, the
        // methods recorded at sign-in are exact; otherwise derive them.
        const ssoAuthContext: SatisfiedAuthContext = {
          authTime: loginSession.createdAt,
          acr: sessionAcr,
          amr:
            loginSession.amr.length && loginSession.satisfiedAcr === sessionAcr
              ? loginSession.amr
              : amrForSessionAcr(sessionAcr),
        };

        const forceConsent = connector || prompts.includes('consent');
        const managed = client.requireConsent || forceConsent;
        const declines = managed
          ? undefined
          : await this.consentService.authorizationDeclines(
              realm.id,
              user.id,
              client.id,
            );
        if (managed || declines) {
          const { effective, approved } = await checkRememberedConsent(
            this.consentService,
            this.oauthService,
            {
              realm,
              client,
              userId: user.id,
              params: query,
              resolved: targets.scope,
              force: forceConsent,
              declines,
            },
          );

          if (!approved) {
            if (silent) {
              return this.redirectWithError(
                res,
                realm,
                query,
                'consent_required',
                'User consent is required',
              );
            }
            const reqId = await this.consentService.storeConsentRequest({
              userId: user.id,
              clientId: client.id,
              clientName: client.name ?? client.clientId,
              ...(connector && {
                mcpRedirectHost: new URL(query['redirect_uri']).host,
              }),
              realmName: realm.name,
              scopes: effective,
              oauthParams: query,
              satisfiedAcr: ssoAuthContext.acr,
              amr: ssoAuthContext.amr,
              authTime: ssoAuthContext.authTime?.toISOString(),
            });
            return res.redirect(
              302,
              `/realms/${realm.name}/consent?req=${reqId}`,
            );
          }
          if (effective.length && !approved.length)
            return this.redirectWithError(
              res,
              realm,
              query,
              'access_denied',
              'User denied the consent request',
            );
          ssoAuthContext.approvedScopes = approved;
        }

        // SSO: user already logged in and consent is granted, issue code
        // directly — carrying the session's satisfied acr/amr.
        const result = await this.oauthService.authorizeWithUser(
          realm,
          user,
          query as unknown as AuthorizeParams,
          ssoAuthContext,
        );
        return sendAuthorizationResponse(res, realm, this.themeRender, result);
      }
    }

    if (silent) {
      return this.redirectWithError(
        res,
        realm,
        query,
        'login_required',
        'User is not authenticated',
      );
    }

    if (boundFlow) {
      return this.flowRuntime.beginFromAuthorize(
        realm,
        boundFlow,
        query,
        req,
        res,
      );
    }

    // No valid session: redirect to login page with OAuth params.
    // Only relay params from the explicit allowlist to prevent open-redirect
    // and parameter-injection attacks via arbitrary query string forwarding.
    const OAUTH_PARAM_ALLOWLIST = new Set<string>(relayParamKeys());
    const loginParams = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value && OAUTH_PARAM_ALLOWLIST.has(key)) loginParams.set(key, value);
    }
    res.redirect(302, `/realms/${realm.name}/login?${loginParams.toString()}`);
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private describeAuthError(err: unknown): string {
    if (err instanceof HttpException) {
      const response = err.getResponse();
      if (typeof response === 'string') {
        return response;
      }
      if (response && typeof response === 'object' && 'message' in response) {
        const message: unknown = response.message;
        if (typeof message === 'string') {
          return message;
        }
        if (Array.isArray(message)) {
          return message.join(', ');
        }
      }
      return err.message;
    }
    return serverText('msgRequestNotProcessed');
  }

  private redirectWithError(
    res: Response,
    realm: Realm,
    query: Record<string, string | undefined>,
    error: string,
    errorDescription: string,
  ): void {
    sendAuthorizationResponse(
      res,
      realm,
      this.themeRender,
      authorizationResponse(
        query['redirect_uri']!,
        query['response_mode'],
        { error, error_description: errorDescription },
        query['state'],
      ),
    );
  }

  private handlePromptLogin(
    res: Response,
    realm: string,
    query: Record<string, string>,
  ): void {
    const loginParams = new URLSearchParams();
    const allowlist = new Set<string>(relayParamKeys());
    for (const [key, value] of Object.entries(query)) {
      if (value && allowlist.has(key)) loginParams.set(key, value);
    }
    res.redirect(302, `/realms/${realm}/login?${loginParams.toString()}`);
  }
}
