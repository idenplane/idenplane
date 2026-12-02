import {
  Controller,
  Get,
  Param,
  Query,
  Req,
  Res,
  UseGuards,
  Logger,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Realm, User } from '@prisma/client';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import {
  RateLimitGuard,
  RateLimitByIp,
} from '../rate-limit/rate-limit.guard.js';
import { AuthService } from '../auth/auth.service.js';
import { TokensService } from '../tokens/tokens.service.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import { serverText } from '../theme/server-messages.js';
import {
  ProxyAuthService,
  PROXY_SESSION_COOKIE,
  PROXY_PKCE_COOKIE,
  PROXY_LOGIN_HEADER,
  STATE_TTL_MS,
  type ProxyApplicationWithClient,
} from './proxy-auth.service.js';

/**
 * Forward-auth endpoints — the reverse proxy's side of #1314.
 *
 * Excluded from Swagger: these are called by Traefik / nginx / Caddy, not by
 * API consumers, and their contract is the proxy's, not ours.
 *
 * Authentication is NOT reimplemented here. `start` hands the browser to the
 * ordinary OAuth authorize endpoint and `callback` redeems the resulting code
 * through the ordinary token grant, so MFA, step-up, SSO, consent, brute-force
 * protection and risk assessment all apply exactly as they do for any other
 * client — without this module knowing they exist.
 *
 * Rate limiting is applied PER METHOD, not on the class, and `verify` is
 * deliberately left out of it.
 *
 * `verify` is called by the proxy on every single request to the protected
 * application, and the IP the guard sees is the proxy's — with TRUSTED_PROXIES
 * unset, resolveClientIp returns the socket address, which is the same for all
 * of that traffic. ipRateLimitPerMinute defaults to 20, so a class-level
 * @RateLimitByIp() would throttle the entire protected application to 20
 * requests a minute: an outage, not a defence. Loading one dashboard makes more
 * requests than that.
 *
 * The login-flow endpoints are a different shape — a handful of requests per
 * user per session — so they keep the per-IP limit. Volume control for `verify`
 * belongs at the proxy, which is the only layer that still sees real client IPs.
 */
@ApiExcludeController()
@Controller('realms/:realmName/proxy/:slug')
@UseGuards(RealmGuard, RateLimitGuard)
export class ProxyAuthController {
  private readonly logger = new Logger(ProxyAuthController.name);

  constructor(
    private readonly proxyAuth: ProxyAuthService,
    private readonly authService: AuthService,
    private readonly tokensService: TokensService,
    private readonly prisma: PrismaService,
    private readonly themeRender: ThemeRenderService,
  ) {}

  /**
   * The endpoint the proxy calls before every request.
   *
   * 200 — session valid and the application's access rules (roles,
   *       groups) let the user in; identity is in the configured headers.
   * 302 — browser navigation with no session (Traefik, Caddy): to the
   *       absolute start URL, which the proxy passes to the browser. With a
   *       session the access rules refuse: to the `forbidden` page.
   * 403 — a session the access rules refuse, for everything that does not
   *       get the 302 above (XHR, API clients, nginx `auth_request`).
   * 401 — everything else with no session: XHR, fetch and API clients, so a
   *       background request gets a status its caller can act on instead of
   *       an HTML login page; and every request from nginx `auth_request`,
   *       which turns any status but 2xx/401/403 into a 500. The start URL is
   *       in the X-Idenplane-Login header for nginx to redirect to.
   */
  @Get('verify')
  @Public()
  async verify(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const app = await this.requireApp(realm, slug);

    const token = req.cookies?.[PROXY_SESSION_COOKIE] as string | undefined;
    const user = await this.proxyAuth.validateSession(app, token);

    if (user) {
      if (!(await this.proxyAuth.hasAccess(app, user))) {
        // Signed in, but not allowed: sending the browser back through login
        // would only sign the same user in again. A browser gets a page that
        // says so; anything else (and nginx, see isNginxAuthRequest) a 403.
        // No identity headers: the upstream never sees this user.
        if (!this.wantsHtml(req) || this.isNginxAuthRequest(req)) {
          res.status(403).end();
        } else {
          res.redirect(302, this.proxyAuth.forbiddenUrl(realm.name, app.slug));
        }
        return;
      }

      const headers = await this.proxyAuth.buildIdentityHeaders(app, user);
      for (const [name, value] of Object.entries(headers)) {
        res.setHeader(name, value);
      }
      res.status(200).end();
      return;
    }

    const loginUrl = this.proxyAuth.startUrl(
      realm.name,
      app.slug,
      this.proxyAuth.reconstructOriginalUrl(req),
    );

    if (!this.wantsHtml(req) || this.isNginxAuthRequest(req)) {
      res.setHeader(PROXY_LOGIN_HEADER, loginUrl);
      res.status(401).end();
      return;
    }

    res.redirect(302, loginUrl);
  }

  /**
   * The page `verify` sends a signed-in browser to when the application's
   * access rules refuse the user. Served from Idenplane's origin, like the
   * login page, so the theme's styles load. It only explains: the decision
   * was made by `verify`, and nothing here reads the session.
   */
  @Get('forbidden')
  @Public()
  @RateLimitByIp()
  async forbidden(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.requireApp(realm, slug);
    res.status(403);
    this.themeRender.render(
      res,
      realm,
      'login',
      'error',
      {
        pageTitle: serverText('pageTitleAccessDenied'),
        errorTitle: serverText('errorTitleNoAppAccess'),
        errorMessage: serverText('msgNoAppAccess'),
      },
      req,
    );
  }

  /**
   * Begin the handshake: remember where to go back to, then hand off to the
   * normal authorize endpoint.
   */
  @Get('start')
  @Public()
  @RateLimitByIp()
  async start(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Query('rd') rd: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const app = await this.requireApp(realm, slug);

    // `rd` arrives from a header the proxy set, which a client can forge if the
    // proxy does not strip it. The allowlist is what makes that harmless, so a
    // miss is a hard failure rather than a silent fallback to some default.
    const returnUrl = this.proxyAuth.resolveReturnUrl(
      app,
      rd ?? this.proxyAuth.reconstructOriginalUrl(req),
    );

    if (!returnUrl) {
      throw new BadRequestException(
        "The requested URL is not in this proxy application's allowed redirect URIs",
      );
    }

    const pkce = this.proxyAuth.newPkce();
    res.cookie(PROXY_PKCE_COOKIE, pkce.verifier, {
      httpOnly: true,
      secure: true,
      // Lax: the browser comes back to the callback by a top-level redirect
      // from the login page, which Strict would strip the cookie from.
      sameSite: 'lax',
      path: this.proxyAuth.callbackPath(realm.name, app.slug),
      maxAge: STATE_TTL_MS,
    });

    const params = new URLSearchParams({
      client_id: app.client.clientId,
      redirect_uri: this.proxyAuth.callbackUrl(realm.name, app.slug),
      response_type: 'code',
      scope: 'openid profile email',
      state: this.proxyAuth.encodeState(app, returnUrl),
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
    });

    res.redirect(302, this.proxyAuth.authorizeUrl(realm.name, params));
  }

  /**
   * Finish the handshake: redeem the code, mint the proxy session, and put the
   * browser back where it started.
   */
  @Get('callback')
  @Public()
  @RateLimitByIp()
  async callback(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const app = await this.requireApp(realm, slug);

    // State first: it is the CSRF and open-redirect defence, and checking it
    // before spending the single-use code means a replayed callback cannot
    // burn a legitimate code.
    const returnUrl = this.proxyAuth.decodeState(app, state);
    if (!returnUrl) {
      throw new BadRequestException('Invalid or expired proxy login state');
    }
    if (!code) {
      throw new BadRequestException('Missing authorization code');
    }

    // The verifier only exists in the browser that called `start`. Without
    // it the code can't be redeemed, so a callback link opened anywhere else
    // fails here instead of signing that browser in.
    const codeVerifier = req.cookies?.[PROXY_PKCE_COOKIE] as string | undefined;
    const callbackPath = this.proxyAuth.callbackPath(realm.name, app.slug);
    res.clearCookie(PROXY_PKCE_COOKIE, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: callbackPath,
    });
    if (!codeVerifier) {
      throw new BadRequestException(
        'This sign-in was started in another browser or has expired. Open the application again to sign in.',
      );
    }

    const ip = resolveClientIp(req);
    const userAgent = req.headers['user-agent'];

    // Redeem through the ordinary authorization-code grant so the code's
    // single-use, PKCE and expiry handling stay in one place. No client
    // secret: Idenplane is this client, and PKCE binds the code instead.
    const tokens =
      await this.authService.redeemAuthorizationCodeForServerClient(
        realm,
        {
          code,
          clientId: app.client.clientId,
          redirectUri: this.proxyAuth.callbackUrl(realm.name, app.slug),
          codeVerifier,
        },
        ip,
        userAgent,
      );

    const user = await this.resolveUserFromAccessToken(
      realm,
      tokens.access_token,
    );
    if (!user) {
      throw new BadRequestException('Could not resolve the authenticated user');
    }

    const sessionToken = await this.proxyAuth.createSession(
      app,
      user,
      ip,
      userAgent,
    );

    res.cookie(PROXY_SESSION_COOKIE, sessionToken, {
      httpOnly: true,
      secure: true,
      // Lax, not Strict: the browser arrives here via a cross-site redirect
      // from the proxied application, and Strict would withhold the cookie on
      // that first navigation — producing an endless login loop.
      sameSite: 'lax',
      domain: app.cookieDomain,
      path: '/',
      maxAge: app.cookieTtl * 1000,
    });

    res.redirect(302, returnUrl);
  }

  /**
   * Drop the proxy session. Does not touch the SSO session.
   *
   * Takes no return-URL parameter on purpose: see
   * ProxyAuthService.signOutDestination. Nothing from the request reaches the
   * redirect.
   */
  @Get('sign-out')
  @Public()
  @RateLimitByIp()
  async signOut(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const app = await this.requireApp(realm, slug);

    await this.proxyAuth.revokeSession(
      req.cookies?.[PROXY_SESSION_COOKIE] as string | undefined,
    );

    res.clearCookie(PROXY_SESSION_COOKIE, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      domain: app.cookieDomain,
      path: '/',
    });

    res.redirect(302, this.proxyAuth.signOutDestination(realm, app));
  }

  // ─── helpers ──────────────────────────────────────────────

  private async requireApp(
    realm: Realm,
    slug: string,
  ): Promise<ProxyApplicationWithClient> {
    const app = await this.proxyAuth.findBySlug(realm, slug);
    if (!app || !app.enabled) {
      throw new NotFoundException(`Proxy application '${slug}' not found`);
    }
    return app;
  }

  /**
   * A browser navigation gets a redirect; anything else gets a 401. Keyed on
   * `Accept` because that is the only signal a proxy reliably forwards — an
   * XHR asking for JSON should not be answered with a login page.
   */
  private wantsHtml(req: Request): boolean {
    const accept = req.headers['accept'];
    return typeof accept === 'string' && accept.includes('text/html');
  }

  /**
   * nginx `auth_request`, identified by the X-Original-URL header its
   * documented config sets (Traefik and Caddy send X-Forwarded-* instead).
   * It forwards the browser's Accept header, so without this a browser
   * request through nginx would get a 302, which auth_request turns into a 500.
   */
  private isNginxAuthRequest(req: Request): boolean {
    return typeof req.headers['x-original-url'] === 'string';
  }

  /**
   * Resolve the freshly issued access token back to its user.
   *
   * Goes through the ordinary introspection path rather than decoding the JWT
   * here: that path already verifies the signature, honours the revocation
   * blacklist, checks the session still exists and rejects disabled users. A
   * local decode would quietly skip all four.
   */
  private async resolveUserFromAccessToken(
    realm: Realm,
    accessToken: string,
  ): Promise<User | null> {
    const introspection = await this.tokensService.introspect(
      realm,
      accessToken,
    );

    const sub =
      introspection.active && typeof introspection.sub === 'string'
        ? introspection.sub
        : null;
    if (!sub) return null;

    return this.prisma.user.findFirst({
      where: { id: sub, realmId: realm.id },
    });
  }
}
