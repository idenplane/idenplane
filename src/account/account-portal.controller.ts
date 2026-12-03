import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Optional,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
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
import { LoginService } from '../login/login.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { PasswordVerificationService } from '../crypto/password-verification.service.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';
import { CsrfService } from '../common/csrf/csrf.service.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import { attachLocaleUser } from '../theme/i18n.service.js';
import { serverText } from '../theme/server-messages.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { isPrivateIp } from '../common/utils/private-ip.util.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';
import { SamlBrokerLogoutService } from '../broker/saml/saml-broker-logout.service.js';
import {
  AccountPortalService,
  type RequestContext,
} from './account-portal.service.js';
import { AccountLauncherService } from './account-launcher.service.js';
import {
  ACCOUNT_LINK_COOKIE,
  BrokerService,
} from '../broker/broker.service.js';

/** How long the provider may take before the link must start again. */
const ACCOUNT_LINK_TTL_MS = 10 * 60 * 1000;

/** Dates on these pages: unambiguous whatever the page language. */
function formatTime(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * The account console pages for a signed-in user's sessions, applications
 * (consents), the applications they may open, email address and linked
 * identity provider accounts.
 *
 * As on the rest of the account console: the user is the one of the SSO
 * session cookie, every form carries the double-submit CSRF token, and a
 * change that could take the account over (the email address, unlinking a
 * sign-in method) asks for the current password, counted towards the
 * realm's lockout like a sign-in.
 */
@ApiExcludeController()
@Controller('realms/:realmName/account')
@UseGuards(RealmGuard)
@Public()
export class AccountPortalController {
  constructor(
    private readonly loginService: LoginService,
    private readonly crypto: CryptoService,
    private readonly passwords: PasswordVerificationService,
    private readonly bruteForce: BruteForceService,
    private readonly csrfService: CsrfService,
    private readonly themeRender: ThemeRenderService,
    private readonly portal: AccountPortalService,
    private readonly launcher: AccountLauncherService,
    private readonly broker: BrokerService,
    @Optional() private readonly samlBrokerLogout?: SamlBrokerLogoutService,
  ) {}

  // ─── Shared ───────────────────────────────────────────────

  private async getSessionUser(realm: Realm, req: Request) {
    const sessionToken = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (!sessionToken) return null;
    const user = await this.loginService.validateLoginSession(
      realm,
      sessionToken,
    );
    if (user) attachLocaleUser(req, user);
    return user;
  }

  /** The hash of this browser's SSO session token (its `LoginSession`). */
  private currentTokenHash(req: Request): string | undefined {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    return token ? this.crypto.sha256(token) : undefined;
  }

  private setCsrfCookie(realm: Realm, res: Response): string {
    const token = this.csrfService.generateToken();
    res.cookie(this.csrfService.cookieName(realm.name), token, {
      httpOnly: true,
      secure: true,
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

  /**
   * The current password, checked like a sign-in (see AccountController):
   * refused without a check while the account is locked, a wrong one is a
   * login failure, a right one clears the failures. Returns the error to
   * show, or null.
   */
  private async passwordError(
    realm: Realm,
    user: User,
    password: string | undefined,
    req: Request,
  ): Promise<string | null> {
    if (this.bruteForce.checkLocked(realm, user).locked) {
      return serverText('msgAccountLockedAttempts');
    }
    if (!password) return serverText('msgPasswordIncorrect');
    let valid: boolean;
    if (user.passwordHash) {
      valid = await this.passwords.verifyUserPassword(user, password);
    } else if (await this.portal.directoryManaged(user)) {
      // A user of a WRITABLE LDAP provider: checked with a bind as them.
      valid = await this.portal.verifyDirectoryPassword(user, password);
    } else {
      return serverText('msgPasswordIncorrect');
    }
    if (!valid) {
      await this.bruteForce.recordFailure(realm, user.id, resolveClientIp(req));
      return serverText('msgPasswordIncorrect');
    }
    await this.bruteForce.resetFailures(realm.id, user.id);
    return null;
  }

  private context(req: Request): RequestContext {
    return {
      ipAddress: resolveClientIp(req),
      userAgent: req.headers?.['user-agent'],
    };
  }

  private back(
    realm: Realm,
    res: Response,
    page: string,
    kind: 'success' | 'error',
    message: string,
  ) {
    return res.redirect(
      `/realms/${realm.name}/account/${page}?${kind}=${encodeURIComponent(message)}`,
    );
  }

  private toLogin(realm: Realm, res: Response) {
    return res.redirect(`/realms/${realm.name}/login`);
  }

  private notices(req: Request) {
    const query = req.query as Record<string, string | undefined>;
    return {
      success: typeof query['success'] === 'string' ? query['success'] : '',
      error: typeof query['error'] === 'string' ? query['error'] : '',
    };
  }

  // ─── Sessions ─────────────────────────────────────────────

  @Get('sessions')
  async showSessions(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const user = await this.getSessionUser(realm, req);
    if (!user) return this.toLogin(realm, res);

    const sessions = await this.portal.listSessions(
      realm,
      user.id,
      this.currentTokenHash(req),
    );
    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'account',
      'sessions',
      {
        pageTitle: serverText('pageTitleSessions'),
        sessions: sessions.map((s) => ({
          id: s.id,
          type: s.type,
          current: s.current,
          browser: s.browser ?? '',
          os: s.os ?? '',
          // A private address (a proxy, the office network) says nothing
          // to the user, and the page does not disclose it.
          ipAddress:
            s.ipAddress && !isPrivateIp(s.ipAddress) ? s.ipAddress : '',
          privateNetwork: !!s.ipAddress && isPrivateIp(s.ipAddress),
          location: s.location ?? '',
          clientName: s.clientName ?? '',
          offline: s.offline,
          createdAt: formatTime(s.createdAt),
          lastActiveAt: formatTime(s.lastActiveAt),
        })),
        hasOtherSessions: sessions.some((s) => !s.current),
        ...this.notices(req),
        csrfToken,
      },
      req,
    );
  }

  @Post('sessions/sign-out')
  async signOutSession(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const user = await this.getSessionUser(realm, req);
    if (!user) return this.toLogin(realm, res);

    // Read before the session can end: the SAML identity provider it came
    // from, to log out of too when this is the browser's own session.
    const upstream = await this.samlBrokerLogout?.upstreamOf(
      realm,
      req.cookies?.[SESSION_COOKIE] as string | undefined,
    );
    const outcome = await this.portal.signOutSession(
      realm,
      user.id,
      String(body['sessionId'] ?? ''),
      String(body['type'] ?? ''),
      this.currentTokenHash(req),
      this.context(req),
    );
    if (outcome === 'current') {
      // This browser's own session: it is signed out now.
      res.clearCookie(SESSION_COOKIE, {
        httpOnly: true,
        secure: true,
        sameSite: 'strict',
        path: `/realms/${realm.name}`,
      });
      const signedOut = `/realms/${realm.name}/login?signedOut=1`;
      if (
        upstream &&
        (await this.samlBrokerLogout?.startLogout(
          realm,
          upstream,
          signedOut,
          res,
        ))
      ) {
        return;
      }
      return res.redirect(signedOut);
    }
    if (outcome === 'not_found') {
      return this.back(
        realm,
        res,
        'sessions',
        'error',
        serverText('msgSessionNotFound'),
      );
    }
    return this.back(
      realm,
      res,
      'sessions',
      'success',
      serverText('msgSessionSignedOut'),
    );
  }

  @Post('sessions/sign-out-others')
  async signOutOtherSessions(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const user = await this.getSessionUser(realm, req);
    if (!user) return this.toLogin(realm, res);

    await this.portal.signOutOtherSessions(
      realm,
      user.id,
      this.currentTokenHash(req),
      this.context(req),
    );
    return this.back(
      realm,
      res,
      'sessions',
      'success',
      serverText('msgOtherSessionsSignedOut'),
    );
  }

  // ─── Applications ─────────────────────────────────────────

  @Get('applications')
  async showApplications(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const user = await this.getSessionUser(realm, req);
    if (!user) return this.toLogin(realm, res);

    const applications = await this.portal.listApplications(realm, user.id);
    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'account',
      'applications',
      {
        pageTitle: serverText('pageTitleApplications'),
        applications: applications.map((a) => ({
          id: a.id,
          name: a.name,
          description: a.description ?? '',
          scopeList: a.scopes.join(', '),
          grantedAt: formatTime(a.grantedAt),
        })),
        ...this.notices(req),
        csrfToken,
      },
      req,
    );
  }

  @Post('applications/revoke')
  async revokeApplication(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const user = await this.getSessionUser(realm, req);
    if (!user) return this.toLogin(realm, res);

    const name = await this.portal.revokeApplication(
      realm,
      user.id,
      String(body['clientId'] ?? ''),
      this.context(req),
    );
    if (name === null) {
      return this.back(
        realm,
        res,
        'applications',
        'error',
        serverText('msgApplicationNotFound'),
      );
    }
    return this.back(
      realm,
      res,
      'applications',
      'success',
      serverText('msgApplicationRevoked', name),
    );
  }

  // ─── My applications ──────────────────────────────────────

  /**
   * The applications the user may open: forward-auth applications whose
   * access rules let them in, and clients with a home URL, each as a link.
   */
  @Get('my-applications')
  async showMyApplications(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const user = await this.getSessionUser(realm, req);
    if (!user) return this.toLogin(realm, res);

    const applications = await this.launcher.listApplications(realm, user);
    this.themeRender.render(
      res,
      realm,
      'account',
      'my-applications',
      {
        pageTitle: serverText('pageTitleMyApplications'),
        applications: applications.map((a) => ({
          name: a.name,
          description: a.description ?? '',
          url: a.url,
        })),
      },
      req,
    );
  }

  // ─── Email address ────────────────────────────────────────

  @Get('email')
  async showEmail(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const user = await this.getSessionUser(realm, req);
    if (!user) return this.toLogin(realm, res);

    const pending = await this.portal.pendingEmailChange(user.id);
    const blocked = await this.portal.emailChangeBlocked(user);
    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'account',
      'email',
      {
        pageTitle: serverText('pageTitleChangeEmail'),
        email: user.email ?? '',
        emailVerified: user.emailVerified,
        // Shown instead of the form, in the page language.
        message: blocked ?? '',
        canChange: !blocked,
        usernameIsEmail:
          !!user.email &&
          user.username.toLowerCase() === user.email.toLowerCase(),
        pendingEmail: pending?.email ?? '',
        pendingExpiresAt: pending ? formatTime(pending.expiresAt) : '',
        ...this.notices(req),
        csrfToken,
      },
      req,
    );
  }

  @Post('email')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async requestEmailChange(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const user = await this.getSessionUser(realm, req);
    if (!user) return this.toLogin(realm, res);

    const fail = (message: string) =>
      this.back(realm, res, 'email', 'error', message);
    const blocked = await this.portal.emailChangeBlocked(user);
    if (blocked) return fail(blocked);
    const checked = this.portal.checkNewEmail(realm, user, body['email']);
    if ('error' in checked) return fail(checked.error);
    const passwordError = await this.passwordError(
      realm,
      user,
      body['currentPassword'],
      req,
    );
    if (passwordError) return fail(passwordError);

    const result = await this.portal.requestEmailChange(
      realm,
      user,
      checked.email,
      this.context(req),
    );
    if (!result.ok) return fail(result.error);
    return this.back(
      realm,
      res,
      'email',
      'success',
      serverText('msgEmailChangeSent', checked.email),
    );
  }

  /**
   * The link from the confirmation email. It may be opened in another
   * browser, signed in or not: the token alone proves the new address is
   * the user's.
   */
  @Get('email/confirm')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async confirmEmailChange(
    @CurrentRealm() realm: Realm,
    @Query('token') token: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const result = await this.portal.confirmEmailChange(
      realm,
      typeof token === 'string' ? token : undefined,
      this.context(req),
    );
    const message = result.ok
      ? serverText('msgEmailChanged', result.email)
      : result.error;
    const kind = result.ok ? 'success' : 'error';
    const user = await this.getSessionUser(realm, req);
    if (user && (!result.ok || user.id === result.userId)) {
      return this.back(realm, res, 'email', kind, message);
    }
    // Not signed in here (or as someone else): the sign-in page says it.
    return res.redirect(
      `/realms/${realm.name}/login?${result.ok ? 'info' : 'error'}=${encodeURIComponent(message)}`,
    );
  }

  // ─── Linked accounts ──────────────────────────────────────

  @Get('linked-accounts')
  async showLinkedAccounts(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const user = await this.getSessionUser(realm, req);
    if (!user) return this.toLogin(realm, res);

    const [links, providers] = await Promise.all([
      this.portal.listLinkedAccounts(realm, user),
      this.portal.listLinkableProviders(realm, user),
    ]);
    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'account',
      'linked-accounts',
      {
        pageTitle: serverText('pageTitleLinkedAccounts'),
        links: links.map((l) => ({
          id: l.id,
          provider: l.provider,
          externalUsername: l.externalUsername ?? '',
          linkedAt: formatTime(l.linkedAt),
          canUnlink: l.canUnlink,
        })),
        providers,
        requirePassword: !!user.passwordHash,
        ...this.notices(req),
        csrfToken,
      },
      req,
    );
  }

  /**
   * Starts linking an account at an identity provider (Keycloak's account
   * linking): with the CSRF token and, for a user with a password, the
   * password, as for unlinking. The browser goes to the provider; its
   * callback links the account it vouches for only in this browser (the
   * link cookie) and while this session is still the user's.
   */
  @Post('linked-accounts/link')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async linkAccount(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const user = await this.getSessionUser(realm, req);
    const sessionHash = this.currentTokenHash(req);
    if (!user || !sessionHash) return this.toLogin(realm, res);

    const fail = (message: string) =>
      this.back(realm, res, 'linked-accounts', 'error', message);
    const alias = typeof body['alias'] === 'string' ? body['alias'] : '';
    const providers = await this.portal.listLinkableProviders(realm, user);
    if (!providers.some((p) => p.alias === alias)) {
      return fail(serverText('msgIdentityProviderUnavailable'));
    }
    if (user.passwordHash) {
      const passwordError = await this.passwordError(
        realm,
        user,
        body['currentPassword'],
        req,
      );
      if (passwordError) return fail(passwordError);
    }

    // A random handle binding the link to this browser; only its hash
    // travels in the provider's state.
    const binding = randomBytes(32).toString('base64url');
    let providerUrl: string;
    try {
      providerUrl = await this.broker.initiateAccountLink(realm, alias, {
        userId: user.id,
        session: sessionHash,
        nonce: this.crypto.sha256(binding),
      });
    } catch {
      return fail(serverText('msgIdentityProviderUnavailable'));
    }
    res.cookie(ACCOUNT_LINK_COOKIE, binding, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: `/realms/${realm.name}/broker/${alias}`,
      maxAge: ACCOUNT_LINK_TTL_MS,
    });
    return res.redirect(providerUrl);
  }

  @Post('linked-accounts/unlink')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async unlinkAccount(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    const user = await this.getSessionUser(realm, req);
    if (!user) return this.toLogin(realm, res);

    const fail = (message: string) =>
      this.back(realm, res, 'linked-accounts', 'error', message);
    // With a password, it confirms the change; without one, the remaining
    // sign-in method (a passkey or another link) is checked below.
    if (user.passwordHash) {
      const passwordError = await this.passwordError(
        realm,
        user,
        body['currentPassword'],
        req,
      );
      if (passwordError) return fail(passwordError);
    }
    const result = await this.portal.unlinkAccount(
      realm,
      user,
      String(body['linkId'] ?? ''),
      this.context(req),
    );
    if (!result.ok) {
      return fail(
        serverText(
          result.reason === 'last'
            ? 'msgCannotUnlinkLast'
            : 'msgLinkedAccountNotFound',
        ),
      );
    }
    return this.back(
      realm,
      res,
      'linked-accounts',
      'success',
      serverText('msgAccountUnlinked', result.provider),
    );
  }
}
