import {
  Controller,
  Get,
  Post,
  Body,
  Req,
  Res,
  UseGuards,
  Logger,
  BadRequestException,
  NotFoundException,
  Param,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { ApiExcludeController, ApiResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Prisma, Realm, SamlServiceProvider, User } from '@prisma/client';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import {
  SamlIdpService,
  supportsSamlNameIdFormat,
  type SamlInboundRequest,
} from './saml-idp.service.js';
import { NAMEID_FORMATS } from '../identity-providers/saml-config.js';
import {
  SamlRequestError,
  parseRedirectQuery,
  type RedirectQuery,
} from './saml-request-verifier.js';
import { I18nService } from '../theme/i18n.service.js';
import { ThemeMessageService } from '../theme/theme-message.service.js';
import { ThemeService } from '../theme/theme.service.js';
import { escapeHtml, postBindingCsp } from './saml-messages.js';
import { SamlMetadataService } from './saml-metadata.service.js';
import { LoginService } from '../login/login.service.js';
import {
  DEVICE_REQUEST_COOKIE,
  SAML_REQUEST_COOKIE,
  SESSION_COOKIE,
} from '../authn-core/cookies.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { FlowRuntimeService } from '../auth-flow/flow-runtime.service.js';
import { StepUpService } from '../step-up/step-up.service.js';
import { UsageActivityRecorder } from '../usage/usage-activity.recorder.js';
import {
  SamlLogoutService,
  type SamlInboundLogout,
} from './saml-logout.service.js';

/** `PendingAction.type` of an AuthnRequest waiting for a sign-in. */
export const SAML_REQUEST_TYPE = 'saml_request';
/** How long an AuthnRequest waits for the user to sign in. */
const SAML_REQUEST_TTL_MS = 10 * 60 * 1000;

/** The browser's SSO session, when it may serve a SAML sign-in. */
interface BrowserSession {
  user: User;
  loginSessionId: string;
  createdAt: Date;
}

/** What a pending AuthnRequest needs to be answered after the sign-in. */
interface PendingSamlRequest {
  realmId: string;
  spId: string;
  /** Empty for IdP-initiated SSO: the response is unsolicited. */
  requestId: string;
  acsUrl: string;
  relayState: string;
  nameIdFormat?: string;
  freshAfter?: number;
  passive?: boolean;
}

@ApiExcludeController()
@Controller('realms/:realmName/protocol/saml')
@UseGuards(RealmGuard)
@Public()
export class SamlIdpController {
  private readonly logger = new Logger(SamlIdpController.name);

  constructor(
    private readonly samlIdpService: SamlIdpService,
    private readonly samlMetadataService: SamlMetadataService,
    private readonly loginService: LoginService,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly flowRuntime: FlowRuntimeService,
    private readonly stepUpService: StepUpService,
    private readonly usage: UsageActivityRecorder,
    private readonly logout: SamlLogoutService,
    private readonly i18n: I18nService,
    private readonly themes: ThemeService,
    private readonly messages: ThemeMessageService,
  ) {}

  // ─── SSO ENDPOINT (HTTP-Redirect binding) ──────────────

  @Get()
  @ApiResponse({
    status: 302,
    description:
      'Redirect to login page, or auto-POST SAMLResponse when already authenticated',
  })
  @ApiResponse({
    status: 400,
    description: 'Missing SAMLRequest, unknown SP, or invalid ACS URL',
  })
  async ssoRedirect(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // The query string as received: the Redirect-binding signature covers
    // its exact bytes, so it is not taken from Express's parsed copy.
    const url = req.originalUrl ?? req.url;
    const q = url.indexOf('?');
    let query: RedirectQuery;
    try {
      query = parseRedirectQuery(q < 0 ? '' : url.slice(q + 1));
    } catch (err) {
      throw new BadRequestException(
        err instanceof SamlRequestError
          ? err.publicMessage
          : 'Invalid SAMLRequest',
      );
    }
    // The SSO endpoint is the logout endpoint too (as published in the
    // metadata, and as in Keycloak): a LogoutRequest or LogoutResponse
    // goes to Single Logout.
    if (
      query.samlResponse !== undefined ||
      (query.samlRequest !== undefined &&
        (await this.samlIdpService.messageName(query.samlRequest)) ===
          'LogoutRequest')
    ) {
      return this.handleLogoutMessage(
        realm,
        { binding: 'redirect', query },
        req,
        res,
      );
    }
    return this.handleSsoRequest(
      realm,
      { binding: 'redirect', query },
      req,
      res,
    );
  }

  // ─── SSO ENDPOINT (HTTP-POST binding) ──────────────────

  @Post()
  @ApiResponse({
    status: 302,
    description:
      'Redirect to login page, or auto-POST SAMLResponse when already authenticated',
  })
  @ApiResponse({
    status: 400,
    description: 'Missing SAMLRequest, unknown SP, or invalid ACS URL',
  })
  async ssoPost(
    @CurrentRealm() realm: Realm,
    @Body('SAMLRequest') samlRequest: unknown,
    @Body('RelayState') relayState: unknown,
    @Body('SAMLResponse') samlResponse: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (
      (samlRequest !== undefined && typeof samlRequest !== 'string') ||
      (relayState !== undefined && typeof relayState !== 'string') ||
      (samlResponse !== undefined && typeof samlResponse !== 'string')
    ) {
      throw new BadRequestException('Invalid SAMLRequest');
    }
    if (
      samlResponse !== undefined ||
      (samlRequest !== undefined &&
        (await this.samlIdpService.messageName(samlRequest)) ===
          'LogoutRequest')
    ) {
      return this.handleLogoutMessage(
        realm,
        { binding: 'post', samlRequest, samlResponse, relayState },
        req,
        res,
      );
    }
    return this.handleSsoRequest(
      realm,
      { binding: 'post', samlRequest, relayState },
      req,
      res,
    );
  }

  // ─── RESUME AFTER SIGN-IN ──────────────────────────────

  /**
   * Where every sign-in without an OAuth client lands while an AuthnRequest
   * waits (password, second factor, MFA enrolment, passkey, a custom flow):
   * answers that request with the new session, once.
   */
  @Get('resume')
  @ApiResponse({
    status: 200,
    description: 'Auto-POST SAMLResponse for the pending AuthnRequest',
  })
  @ApiResponse({
    status: 302,
    description:
      'Back to the login page (no session yet) or the account page (nothing pending)',
  })
  async resume(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const token = (req.cookies as Record<string, string | undefined>)?.[
      SAML_REQUEST_COOKIE
    ];
    const pending = token ? await this.findPending(realm, token) : null;
    if (!pending) {
      this.clearSamlCookie(realm, res);
      return res.redirect(302, `/realms/${realm.name}/account`);
    }

    const session = await this.browserSession(realm, req);
    if (
      (!session ||
        session.createdAt.getTime() <= (pending.data.freshAfter ?? 0)) &&
      !pending.data.passive
    ) {
      // Not signed in (or not strongly enough): sign in first, then back here.
      return res.redirect(302, `/realms/${realm.name}/login?saml=1`);
    }

    // The service provider and its ACS URL are checked again: either may
    // have changed while the user signed in.
    const sp = await this.prisma.samlServiceProvider.findFirst({
      where: { id: pending.data.spId, realmId: realm.id },
    });
    if (!sp || !sp.enabled || !this.acsUrlAllowed(sp, pending.data.acsUrl)) {
      await this.deletePending(pending.id);
      this.clearSamlCookie(realm, res);
      throw new BadRequestException(
        'The SAML service provider of this sign-in is no longer available',
      );
    }
    // Single use: only one request answers the AuthnRequest.
    if (!(await this.deletePending(pending.id))) {
      this.clearSamlCookie(realm, res);
      return res.redirect(302, `/realms/${realm.name}/account`);
    }
    return this.answerRequest(realm, sp, pending.data, session, res);
  }

  // ─── IDP-INITIATED SSO ─────────────────────────────────

  /**
   * IdP-initiated SSO (Keycloak's `/protocol/saml/clients/{name}`): signs
   * the user in, then posts an unsolicited Response (no InResponseTo) to
   * the service provider's default ACS URL, with the `RelayState` of the
   * link or the provider's default. Only for a provider an admin turned it
   * on for: such a Response answers no request the provider made.
   */
  @Get('clients/:urlName')
  @ApiResponse({
    status: 200,
    description: 'Auto-POST of an unsolicited SAMLResponse',
  })
  @ApiResponse({
    status: 302,
    description: 'To the login page first, when not signed in',
  })
  @ApiResponse({
    status: 404,
    description: 'No service provider with IdP-initiated SSO by that name',
  })
  async idpInitiatedSso(
    @CurrentRealm() realm: Realm,
    @Param('urlName') urlName: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const sp = await this.samlIdpService.findSpByUrlName(realm, urlName);
    if (!sp || !sp.enabled || !sp.idpInitiatedSsoEnabled) {
      throw new NotFoundException(
        'No SAML service provider with IdP-initiated SSO by that name',
      );
    }
    const requested = (req.query as Record<string, unknown> | undefined)?.[
      'RelayState'
    ];
    if (
      requested !== undefined &&
      (typeof requested !== 'string' || requested.length > 1024)
    ) {
      throw new BadRequestException('Invalid RelayState');
    }
    const relayState = requested ?? sp.idpInitiatedSsoRelayState ?? '';

    const session = await this.browserSession(realm, req);
    if (session) {
      return this.completeSamlLogin(
        realm,
        sp,
        session,
        '',
        sp.acsUrl,
        relayState,
        res,
      );
    }
    return this.waitForSignIn(
      realm,
      {
        realmId: realm.id,
        spId: sp.id,
        requestId: '',
        acsUrl: sp.acsUrl,
        relayState,
      },
      res,
    );
  }

  // ─── SINGLE LOGOUT ────────────────────────────────────

  /**
   * Single Logout: a LogoutRequest or LogoutResponse (HTTP-Redirect), the
   * next step of a logout in progress (`?state=`), or, with neither, a
   * logout started here: the browser's session ends and every service
   * provider it signed in to is logged out.
   */
  @Get('logout')
  @ApiResponse({
    status: 302,
    description:
      'To the next service provider, back to the one that asked, or to the signed-out page',
  })
  @ApiResponse({ status: 400, description: 'Invalid logout message' })
  async logoutRedirect(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const url = req.originalUrl ?? req.url;
    const i = url.indexOf('?');
    let query: RedirectQuery;
    try {
      query = parseRedirectQuery(i < 0 ? '' : url.slice(i + 1));
    } catch (err) {
      throw new BadRequestException(
        err instanceof SamlRequestError
          ? err.publicMessage
          : 'Invalid SAML message',
      );
    }
    if (query.samlRequest !== undefined || query.samlResponse !== undefined) {
      return this.handleLogoutMessage(
        realm,
        { binding: 'redirect', query },
        req,
        res,
      );
    }
    const cookies = req.cookies as Record<string, string | undefined>;
    const state = (req.query as Record<string, unknown> | undefined)?.['state'];
    if (state !== undefined) {
      return this.logout.advance(realm, state, cookies, res);
    }
    const run = await this.logout.startIdpInitiated(
      realm,
      cookies?.[SESSION_COOKIE],
      res,
    );
    if (!run) {
      return res.redirect(302, `/realms/${realm.name}/login?signedOut=1`);
    }
    return this.logout.advance(realm, run.token, cookies, res, run.binding);
  }

  /** Single Logout, HTTP-POST binding. */
  @Post('logout')
  @ApiResponse({
    status: 303,
    description: 'On to the logout in this browser',
  })
  @ApiResponse({ status: 400, description: 'Invalid logout message' })
  async logoutPost(
    @CurrentRealm() realm: Realm,
    @Body('SAMLRequest') samlRequest: unknown,
    @Body('SAMLResponse') samlResponse: unknown,
    @Body('RelayState') relayState: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (
      (samlRequest !== undefined && typeof samlRequest !== 'string') ||
      (samlResponse !== undefined && typeof samlResponse !== 'string') ||
      (relayState !== undefined && typeof relayState !== 'string') ||
      (samlRequest === undefined) === (samlResponse === undefined)
    ) {
      throw new BadRequestException('Invalid SAML message');
    }
    return this.handleLogoutMessage(
      realm,
      { binding: 'post', samlRequest, samlResponse, relayState },
      req,
      res,
    );
  }

  // ─── IDP METADATA ─────────────────────────────────────

  @Get('descriptor')
  @ApiResponse({
    status: 200,
    description: 'IdP SAML metadata XML (EntityDescriptor)',
  })
  @ApiResponse({ status: 400, description: 'Realm not found' })
  async metadata(@CurrentRealm() realm: Realm, @Res() res: Response) {
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    const xml = await this.samlMetadataService.generateMetadata(realm, baseUrl);

    res.set('Content-Type', 'application/xml');
    res.send(xml);
  }

  @Get('certificate')
  async certificate(@CurrentRealm() realm: Realm, @Res() res: Response) {
    const certificate =
      await this.samlMetadataService.currentCertificate(realm);
    res.attachment('saml-signing-certificate.pem');
    res.set('Content-Type', 'application/x-pem-file');
    res.send(certificate.toString());
  }

  @Get('certificate/fingerprints')
  async fingerprints(@CurrentRealm() realm: Realm) {
    const certificate =
      await this.samlMetadataService.currentCertificate(realm);
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    return {
      metadataUrl: `${baseUrl}/realms/${realm.name}/protocol/saml/descriptor`,
      sha256: certificate.fingerprint256,
      sha1: certificate.fingerprint,
    };
  }

  // ─── PRIVATE ──────────────────────────────────────────

  private async handleSsoRequest(
    realm: Realm,
    inbound: SamlInboundRequest,
    req: Request,
    res: Response,
  ) {
    // Service provider, signature, IssueInstant and Destination. Every
    // field used below comes from what the SP signed, when it signs.
    const {
      sp,
      request: parsed,
      relayState,
    } = await this.samlIdpService.receiveAuthnRequest(realm, inbound);

    // Validate the ACS URL supplied in the AuthnRequest against the SP's
    // registered endpoints.  An attacker could craft a malicious AuthnRequest
    // with an arbitrary acsUrl to redirect the SAML response (and the bearer
    // assertion it contains) to a server they control.  We must therefore
    // reject any URL that does not exactly match either the SP's primary
    // acsUrl or one of its explicitly registered validRedirectUris.
    if (parsed.acsUrl !== null && !this.acsUrlAllowed(sp, parsed.acsUrl)) {
      throw new BadRequestException(
        'ACS URL in AuthnRequest does not match any registered endpoint for this service provider',
      );
    }

    // Last: a request is used up only once it has passed every other check.
    await this.samlIdpService.claimRequestId(sp, parsed);

    const nameIdFormat =
      parsed.nameIdPolicy && parsed.nameIdPolicy !== NAMEID_FORMATS.unspecified
        ? parsed.nameIdPolicy
        : undefined;
    const request: PendingSamlRequest = {
      realmId: realm.id,
      spId: sp.id,
      requestId: parsed.id,
      acsUrl: parsed.acsUrl ?? sp.acsUrl,
      relayState,
      nameIdFormat,
      passive: parsed.isPassive,
    };
    if (parsed.isPassive && parsed.forceAuthn) {
      return this.answerRequest(realm, sp, request, null, res);
    }
    if (
      !parsed.isPassive &&
      nameIdFormat &&
      !supportsSamlNameIdFormat(nameIdFormat)
    ) {
      return this.sendSamlError(realm, sp, request, 'InvalidNameIDPolicy', res);
    }
    if (parsed.forceAuthn) {
      // Like OIDC prompt=login, enter the hosted sign-in without SSO.
      // Resume may only use a session established after this request.
      request.freshAfter = Date.now();
      return this.waitForSignIn(realm, request, res);
    }
    const session = await this.browserSession(realm, req);
    if (session || (parsed.isPassive && inbound.binding === 'redirect')) {
      return this.answerRequest(realm, sp, request, session, res);
    }
    // A cross-site POST omits the Lax SSO cookie. A top-level GET can
    // check it for a passive request without sending the user to sign-in.
    return this.waitForSignIn(realm, request, res);
  }

  /**
   * A LogoutRequest or LogoutResponse, either binding. A Redirect-binding
   * message arrives in a top-level GET that carries the browser's cookies,
   * so the logout moves on at once; a POST from another site does not carry
   * them (Lax), so the browser is sent on with a GET first.
   */
  private async handleLogoutMessage(
    realm: Realm,
    inbound: SamlInboundLogout,
    req: Request,
    res: Response,
  ) {
    const isResponse =
      inbound.binding === 'redirect'
        ? inbound.query.samlResponse !== undefined
        : inbound.samlResponse !== undefined;
    const run = isResponse
      ? await this.logout.receiveLogoutResponse(realm, inbound)
      : await this.logout.receiveLogoutRequest(realm, inbound, res);
    if (inbound.binding === 'post') {
      return res.redirect(
        303,
        `/realms/${realm.name}/protocol/saml/logout?state=${run.token}`,
      );
    }
    return this.logout.advance(
      realm,
      run.token,
      req.cookies as Record<string, string | undefined>,
      res,
      run.binding,
    );
  }

  /**
   * Keeps a SAML sign-in waiting server-side (the browser holds only an
   * opaque token) and sends the browser to sign in; it comes back to
   * /resume.
   */
  private async waitForSignIn(
    realm: Realm,
    data: PendingSamlRequest,
    res: Response,
  ) {
    const token = this.crypto.generateSecret(32);
    await this.prisma.pendingAction.create({
      data: {
        tokenHash: this.crypto.sha256(token),
        type: SAML_REQUEST_TYPE,
        data: data as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + SAML_REQUEST_TTL_MS),
      },
    });
    res.cookie(SAML_REQUEST_COOKIE, token, {
      httpOnly: true,
      secure: true, // session/auth cookies must never traverse plain HTTP (localhost is a secure context)
      // Lax: the service provider sends the browser here from another site.
      sameSite: 'lax',
      maxAge: SAML_REQUEST_TTL_MS,
      path: `/realms/${realm.name}`,
    });
    if (data.passive) {
      return res.redirect(303, `/realms/${realm.name}/protocol/saml/resume`);
    }
    // The sign-in that follows is for this request: a device verification
    // this browser left waiting must not take it over. The newest request
    // wins, as when a device code is entered after this (DeviceController).
    res.clearCookie(DEVICE_REQUEST_COOKIE, { path: `/realms/${realm.name}` });

    // Redirect to login page
    const loginUrl = `/realms/${realm.name}/login?saml=1`;
    res.redirect(302, loginUrl);
  }

  /**
   * The browser's SSO session and its user, if it may serve a SAML request
   * of this realm. Where the realm is bound to a custom flow, the session
   * must be as strong as that flow requires of its user (as for an OAuth
   * client), and a misconfigured binding serves no one.
   */
  private async browserSession(
    realm: Realm,
    req: Request,
  ): Promise<BrowserSession | null> {
    const sessionToken = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (!sessionToken) return null;
    const user = await this.loginService.validateLoginSession(
      realm,
      sessionToken,
    );
    if (!user) return null;
    const loginSession = await this.loginService.findLoginSession(sessionToken);
    if (!loginSession) return null;
    const binding = await this.flowRuntime.resolveBinding(realm, null);
    if (binding.kind === 'legacy')
      return {
        user,
        loginSessionId: loginSession.id,
        createdAt: loginSession.createdAt,
      };
    if (binding.kind === 'misconfigured') return null;
    const sessionAcr =
      await this.stepUpService.getLoginSessionAcr(loginSession);
    const required = await this.flowRuntime.ssoRequiredAcr(
      realm,
      binding.flow,
      user,
      '',
    );
    return this.stepUpService.satisfiesAcr(sessionAcr, required)
      ? {
          user,
          loginSessionId: loginSession.id,
          createdAt: loginSession.createdAt,
        }
      : null;
  }

  private async findPending(
    realm: Realm,
    token: string,
  ): Promise<{ id: string; data: PendingSamlRequest } | null> {
    const row = await this.prisma.pendingAction.findUnique({
      where: { tokenHash: this.crypto.sha256(token) },
    });
    if (!row || row.type !== SAML_REQUEST_TYPE) return null;
    const data = row.data as unknown as PendingSamlRequest;
    if (data.realmId !== realm.id || row.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    return { id: row.id, data };
  }

  private async deletePending(id: string): Promise<boolean> {
    const { count } = await this.prisma.pendingAction.deleteMany({
      where: { id, type: SAML_REQUEST_TYPE },
    });
    return count === 1;
  }

  private acsUrlAllowed(sp: SamlServiceProvider, acsUrl: string): boolean {
    return (
      acsUrl === sp.acsUrl || (sp.validRedirectUris ?? []).includes(acsUrl)
    );
  }

  private clearSamlCookie(realm: Realm, res: Response): void {
    res.clearCookie(SAML_REQUEST_COOKIE, { path: `/realms/${realm.name}` });
  }

  private async answerRequest(
    realm: Realm,
    sp: SamlServiceProvider,
    request: PendingSamlRequest,
    session: BrowserSession | null,
    res: Response,
  ) {
    if (!session)
      return this.sendSamlError(realm, sp, request, 'NoPassive', res);
    const format = request.nameIdFormat;
    if (
      format &&
      (!supportsSamlNameIdFormat(format) ||
        (format === NAMEID_FORMATS.emailAddress &&
          sp.nameIdFormat === format &&
          !session.user.email))
    ) {
      return this.sendSamlError(realm, sp, request, 'InvalidNameIDPolicy', res);
    }
    return this.completeSamlLogin(
      realm,
      sp,
      session,
      request.requestId,
      request.acsUrl,
      request.relayState,
      res,
      format,
    );
  }

  private async sendSamlError(
    realm: Realm,
    sp: SamlServiceProvider,
    request: PendingSamlRequest,
    status: 'NoPassive' | 'InvalidNameIDPolicy',
    res: Response,
  ) {
    const response = await this.samlIdpService.issueSamlError(
      realm,
      sp,
      request.requestId,
      request.acsUrl,
      status,
    );
    this.postResponse(realm, request.acsUrl, request.relayState, response, res);
  }

  /**
   * After a successful login, call this to send the SAML Response
   * back to the SP via auto-submitting POST form.
   */
  private async completeSamlLogin(
    realm: Realm,
    sp: SamlServiceProvider,
    session: BrowserSession,
    /** Empty for an unsolicited (IdP-initiated) Response. */
    inResponseTo: string,
    acsUrl: string,
    relayState: string,
    res: Response,
    nameIdFormat?: string,
  ) {
    const { user, loginSessionId } = session;
    // One SessionIndex per session and service provider: what a
    // LogoutRequest from or to the provider names.
    const issued = await this.samlIdpService.issueSamlResponse(
      realm,
      sp,
      user,
      {
        inResponseTo: inResponseTo || null,
        acsUrl,
        nameIdFormat,
        sessionIndex: await this.logout.sessionIndexFor(loginSessionId, sp.id),
      },
    );
    await this.logout.recordParticipant(loginSessionId, sp, issued);
    const samlResponse = issued.samlResponse;

    // A SAML assertion for the user, also when it is served from an SSO
    // session established in an earlier month: the user is active this
    // month. At most one write per user per month; never throws.
    await this.usage.record(realm.id, user.id);

    this.postResponse(realm, acsUrl, relayState, samlResponse, res);
  }

  private postResponse(
    realm: Realm,
    acsUrl: string,
    relayState: string,
    samlResponse: string,
    res: Response,
  ) {
    this.clearSamlCookie(realm, res);
    const { locale } = this.i18n.resolveAndRemember(res.req, res, realm);
    const theme = this.themes.getRealmThemeName(realm, 'login');
    const messages = this.messages.getMessages(theme, 'login', locale);
    const defaults = this.messages.getMessages('idenplane', 'login', locale);
    const title = messages['pageTitleSignIn'] ?? defaults['pageTitleSignIn'];
    const continueLabel =
      messages['deviceContinue'] ?? defaults['deviceContinue'];
    const direction = this.i18n.isRtl(locale) ? 'rtl' : 'ltr';
    const nonce = randomBytes(16).toString('base64');
    const html = `<!DOCTYPE html>
<html lang="${escapeHtml(locale)}" dir="${direction}">
<head><title>${escapeHtml(title)}</title></head>
<body>
  <form id="saml" method="POST" action="${escapeHtml(acsUrl)}">
    <input type="hidden" name="SAMLResponse" value="${samlResponse}" />
    <input type="hidden" name="RelayState" value="${escapeHtml(relayState)}" />
    <noscript><button type="submit">${escapeHtml(continueLabel)}</button></noscript>
  </form>
  <script nonce="${nonce}">document.getElementById('saml').submit();</script>
</body>
</html>`;

    res.set('Content-Security-Policy', postBindingCsp(acsUrl, nonce));
    res.set('Content-Type', 'text/html');
    res.send(html);
  }
}
