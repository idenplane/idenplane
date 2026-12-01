import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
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
  RateLimitGuard,
  RateLimitByIp,
} from '../rate-limit/rate-limit.guard.js';
import { LoginService } from '../login/login.service.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import { CsrfService } from '../common/csrf/csrf.service.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';
import {
  OrganizationsService,
  type InvitationCheck,
} from '../organizations/organizations.service.js';
import { serverText } from '../theme/server-messages.js';

/**
 * Holds the token of the invitation link the browser opened, while the
 * user signs in or registers: the account page sends them back here.
 */
export const ORG_INVITATION_COOKIE = 'IDENPLANE_ORG_INVITATION';

/** How long the opened link is remembered for signing in or registering. */
const ORG_INVITATION_COOKIE_MAX_AGE_MS = 60 * 60 * 1000;

const STATE_FLAGS: Record<InvitationCheck['status'], string> = {
  pending: 'isPending',
  invalid: 'isInvalid',
  accepted: 'isUsed',
  expired: 'isExpired',
  'wrong-email': 'isWrongEmail',
  'unverified-email': 'isUnverifiedEmail',
};

/**
 * The page behind the link in an organization invitation email. The
 * invited user signs in (or registers) with the invited address, then
 * accepts the invitation themselves; no admin call is needed.
 *
 * `GET …?token=` keeps the token in a cookie and drops it from the URL;
 * without a session the browser goes to the sign-in page, and the account
 * page brings the user back here afterwards.
 */
@ApiExcludeController()
@Controller('realms/:realmName/account/organization-invitation')
@UseGuards(RealmGuard)
@Public()
export class OrganizationInvitationController {
  constructor(
    private readonly loginService: LoginService,
    private readonly organizations: OrganizationsService,
    private readonly themeRender: ThemeRenderService,
    private readonly csrfService: CsrfService,
  ) {}

  private path(realm: Realm): string {
    return `/realms/${realm.name}/account/organization-invitation`;
  }

  private cookieOptions(realm: Realm) {
    return {
      httpOnly: true,
      secure: true,
      // Lax: the link is opened from an email, a cross-site navigation.
      sameSite: 'lax' as const,
      path: `/realms/${realm.name}`,
    };
  }

  private clearInvitationCookie(realm: Realm, res: Response): void {
    res.clearCookie(ORG_INVITATION_COOKIE, this.cookieOptions(realm));
  }

  private async sessionUser(realm: Realm, req: Request) {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    return token ? this.loginService.validateLoginSession(realm, token) : null;
  }

  private render(
    realm: Realm,
    req: Request,
    res: Response,
    status: InvitationCheck['status'] | 'joined' | 'declined',
    data: Record<string, unknown> = {},
  ): void {
    const flag =
      status === 'joined'
        ? 'isJoined'
        : status === 'declined'
          ? 'isDeclined'
          : STATE_FLAGS[status];
    this.themeRender.render(
      res,
      realm,
      'account',
      'organization-invitation',
      {
        pageTitle: serverText('pageTitleOrganizationInvitation'),
        [flag]: true,
        ...data,
      },
      req,
    );
  }

  @Get()
  async show(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const fromLink = (req.query as Record<string, unknown>)['token'];
    if (typeof fromLink === 'string' && fromLink) {
      res.cookie(ORG_INVITATION_COOKIE, fromLink, {
        ...this.cookieOptions(realm),
        maxAge: ORG_INVITATION_COOKIE_MAX_AGE_MS,
      });
      return res.redirect(302, this.path(realm));
    }

    const token = req.cookies?.[ORG_INVITATION_COOKIE] as string | undefined;
    if (!token) return this.render(realm, req, res, 'invalid');

    const user = await this.sessionUser(realm, req);
    if (!user) return res.redirect(302, `/realms/${realm.name}/login`);

    const check = await this.organizations.checkInvitation(realm, token, user);
    if (check.status !== 'pending') {
      // Nothing to do with it: the account page stops coming back here.
      this.clearInvitationCookie(realm, res);
      return this.render(realm, req, res, check.status);
    }

    const csrfToken = this.csrfService.generateToken();
    res.cookie(this.csrfService.cookieName(realm.name), csrfToken, {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: `/realms/${realm.name}`,
    });
    return this.render(realm, req, res, 'pending', {
      organizationName:
        check.organization.displayName ?? check.organization.name,
      role: check.invitation.role,
      csrfToken,
    });
  }

  @Post()
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async respond(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const cookies = req.cookies as Record<string, string | undefined>;
    if (
      !this.csrfService.validate(
        body['_csrf'],
        cookies?.[this.csrfService.cookieName(realm.name)],
      )
    ) {
      throw new ForbiddenException('Invalid or missing CSRF token');
    }
    const user = await this.sessionUser(realm, req);
    if (!user) return res.redirect(302, `/realms/${realm.name}/login`);

    const token = cookies?.[ORG_INVITATION_COOKIE];
    this.clearInvitationCookie(realm, res);
    if (!token) return this.render(realm, req, res, 'invalid');

    // Declining only forgets the opened link: the invitation stays valid
    // until it expires or an admin revokes it.
    if (body['action'] === 'decline') {
      return this.render(realm, req, res, 'declined');
    }

    const result = await this.organizations.acceptInvitationAsUser(
      realm,
      token,
      user,
    );
    if (result.status !== 'pending') {
      return this.render(realm, req, res, result.status);
    }
    return this.render(realm, req, res, 'joined', {
      organizationName:
        result.organization.displayName ?? result.organization.name,
    });
  }
}
