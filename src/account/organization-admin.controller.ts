import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
  applyDecorators,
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
import { LoginService } from '../login/login.service.js';
import { CsrfService } from '../common/csrf/csrf.service.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import { attachLocaleUser } from '../theme/i18n.service.js';
import { serverText } from '../theme/server-messages.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';
import {
  OrganizationAdminPortalService,
  invitableRoles,
  normalizeDomain,
  type OrgAdminContext,
  type PortalResult,
} from '../organizations/organization-admin-portal.service.js';
import { OrganizationSsoPortalService } from '../organizations/organization-sso-portal.service.js';

/** Dates on these pages: unambiguous whatever the page language. */
function formatTime(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Every change: the per-IP rate limit of the realm. */
const Limited = () =>
  applyDecorators(UseGuards(RateLimitGuard), RateLimitByIp());

type Form = Record<string, string | undefined>;

/**
 * The organization admin portal: pages of the account console where an
 * organization's owners and admins manage it themselves — settings and
 * branding, the second-factor requirement, members and their roles,
 * invitations, verified domains and the organization's single sign-on
 * connection.
 *
 * As on the rest of the account console, the user is the one of the SSO
 * session cookie and every form carries the double-submit CSRF token. Each
 * request checks again that the realm has the portal on and that the user
 * is an owner or admin of the organization in the URL; anything else is
 * answered as if the organization did not exist.
 */
@ApiExcludeController()
@Controller('realms/:realmName/account/organizations')
@UseGuards(RealmGuard)
@Public()
export class OrganizationAdminController {
  constructor(
    private readonly loginService: LoginService,
    private readonly csrfService: CsrfService,
    private readonly themeRender: ThemeRenderService,
    private readonly portal: OrganizationAdminPortalService,
    private readonly sso: OrganizationSsoPortalService,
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

  private notices(req: Request) {
    const query = req.query as Record<string, unknown>;
    return {
      success: typeof query['success'] === 'string' ? query['success'] : '',
      error: typeof query['error'] === 'string' ? query['error'] : '',
    };
  }

  private base(realm: Realm): string {
    return `/realms/${realm.name}/account/organizations`;
  }

  /** An organization's page, from the organization row (not the URL). */
  private orgPath(ctx: OrgAdminContext, page = ''): string {
    return `/${encodeURIComponent(ctx.organization.slug)}${page}`;
  }

  /** Back to a portal page with the outcome as its notice. */
  private back(
    realm: Realm,
    res: Response,
    path: string,
    result: PortalResult,
    extra = '',
  ) {
    const notice = result.ok
      ? `success=${encodeURIComponent(result.message)}`
      : `error=${encodeURIComponent(result.error)}`;
    return res.redirect(`${this.base(realm)}${path}?${notice}${extra}`);
  }

  /**
   * The signed-in user and their organization `slug`, or the response
   * already sent: the sign-in page without a session, the organization
   * list (or a 404 while the realm has the portal off) otherwise.
   */
  private async context(
    realm: Realm,
    slug: string,
    req: Request,
    res: Response,
  ): Promise<{ ctx: OrgAdminContext; user: User } | null> {
    if (!realm.orgAdminPortalEnabled) throw new NotFoundException();
    const user = await this.getSessionUser(realm, req);
    if (!user) {
      res.redirect(`/realms/${realm.name}/login`);
      return null;
    }
    const access = await this.portal.access(realm, user.id, slug);
    if (!access) {
      res.redirect(
        `${this.base(realm)}?error=${encodeURIComponent(serverText('msgOrgAdminNotFound'))}`,
      );
      return null;
    }
    return {
      user,
      ctx: {
        realm,
        organization: access.organization,
        role: access.role,
        actor: { id: user.id, username: user.username },
        ipAddress: resolveClientIp(req),
      },
    };
  }

  /** A form post: CSRF first, then the session and the organization. */
  private async formContext(
    realm: Realm,
    slug: string,
    body: Form,
    req: Request,
    res: Response,
  ) {
    this.validateCsrf(realm, body, req);
    return this.context(realm, slug, req, res);
  }

  // ─── Pages ────────────────────────────────────────────────

  @Get()
  async list(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!realm.orgAdminPortalEnabled) throw new NotFoundException();
    const user = await this.getSessionUser(realm, req);
    if (!user) return res.redirect(`/realms/${realm.name}/login`);
    const organizations = await this.portal.administered(realm, user.id);
    const notices = this.notices(req);
    // One organization and nothing to say: straight to it.
    if (organizations.length === 1 && !notices.error && !notices.success) {
      return res.redirect(
        `${this.base(realm)}/${encodeURIComponent(organizations[0].organization.slug)}`,
      );
    }
    this.themeRender.render(
      res,
      realm,
      'account',
      'organizations',
      {
        pageTitle: serverText('pageTitleOrganizationAdmin'),
        organizations: organizations.map(({ organization, role }) => ({
          slug: organization.slug,
          name: organization.displayName ?? organization.name,
          role,
        })),
        ...notices,
      },
      req,
    );
  }

  @Get(':slug')
  async show(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.context(realm, slug, req, res);
    if (!found) return;
    const { ctx } = found;
    const org = ctx.organization;
    const [members, invitations, ssoView] = await Promise.all([
      this.portal.members(ctx),
      this.portal.pendingInvitations(ctx),
      this.sso.view(ctx),
    ]);
    const query = req.query as Record<string, unknown>;
    const pendingDomain = normalizeDomain(query['domain']);
    const isOwner = ctx.role === 'owner';
    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'account',
      'organization-admin',
      {
        pageTitle: serverText('pageTitleOrganizationAdmin'),
        slug: org.slug,
        orgName: org.displayName ?? org.name,
        role: ctx.role,
        isOwner,
        displayName: org.displayName ?? '',
        description: org.description ?? '',
        logoUrl: org.logoUrl ?? '',
        primaryColor: org.primaryColor ?? '',
        requireMfa: org.requireMfa,
        members: members.map((m) => ({
          userId: m.userId,
          username: m.username,
          email: m.email,
          name: m.name,
          role: m.role,
          self: m.self,
          joinedAt: formatTime(m.joinedAt),
          // An admin cannot change or remove an owner.
          canManage: isOwner || m.role !== 'owner',
        })),
        invitations: invitations.map((i) => ({
          id: i.id,
          email: i.email,
          role: i.role,
          expired: i.expired,
          expiresAt: formatTime(i.expiresAt),
        })),
        canInviteOwner: invitableRoles(ctx.role).includes('owner'),
        domains: org.verifiedDomains.map((d) => ({ name: d })),
        pendingDomain:
          pendingDomain && !org.verifiedDomains.includes(pendingDomain)
            ? this.portal.domainChallenge(org, pendingDomain)
            : null,
        sso: ssoView.connection
          ? {
              type: ssoView.connection.type,
              enabled: ssoView.connection.enabled,
            }
          : null,
        ...this.notices(req),
        csrfToken,
      },
      req,
    );
  }

  @Get(':slug/sso')
  async showSso(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.context(realm, slug, req, res);
    if (!found) return;
    const { ctx } = found;
    const view = await this.sso.view(ctx);
    const csrfToken = this.setCsrfCookie(realm, res);
    this.themeRender.render(
      res,
      realm,
      'account',
      'organization-sso',
      {
        pageTitle: serverText('pageTitleOrganizationSso'),
        slug: ctx.organization.slug,
        orgName: ctx.organization.displayName ?? ctx.organization.name,
        connection: view.connection,
        isOidc: view.connection?.type === 'oidc',
        isSaml: view.connection?.type === 'saml',
        otherConnections: view.otherConnections,
        sp: view.serviceProvider,
        ssoRedirect: view.ssoRedirect,
        hasVerifiedDomains: view.hasVerifiedDomains,
        ...this.notices(req),
        csrfToken,
      },
      req,
    );
  }

  // ─── Settings and security ────────────────────────────────

  @Post(':slug/settings')
  @Limited()
  async saveSettings(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.portal.updateSettings(found.ctx, body);
    return this.back(realm, res, this.orgPath(found.ctx), result);
  }

  @Post(':slug/mfa')
  @Limited()
  async saveMfa(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.portal.setRequireMfa(
      found.ctx,
      body['requireMfa'] === 'on',
    );
    return this.back(realm, res, this.orgPath(found.ctx), result);
  }

  // ─── Members ──────────────────────────────────────────────

  @Post(':slug/members/role')
  @Limited()
  async changeRole(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.portal.changeRole(
      found.ctx,
      body['userId'],
      body['role'],
    );
    return this.back(realm, res, this.orgPath(found.ctx), result);
  }

  @Post(':slug/members/remove')
  @Limited()
  async removeMember(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.portal.removeMember(found.ctx, body['userId']);
    // Someone who removed themselves cannot see the organization any more.
    if (result.ok && body['userId'] === found.user.id) {
      return this.back(realm, res, '', result);
    }
    return this.back(realm, res, this.orgPath(found.ctx), result);
  }

  // ─── Invitations ──────────────────────────────────────────

  @Post(':slug/invitations')
  @Limited()
  async invite(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.portal.invite(
      found.ctx,
      body['email'],
      body['role'],
    );
    return this.back(realm, res, this.orgPath(found.ctx), result);
  }

  @Post(':slug/invitations/revoke')
  @Limited()
  async revokeInvitation(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.portal.revokeInvitation(
      found.ctx,
      body['invitationId'],
    );
    return this.back(realm, res, this.orgPath(found.ctx), result);
  }

  // ─── Domains ──────────────────────────────────────────────

  /** Shows the DNS record to publish for a new domain (nothing is stored). */
  @Post(':slug/domains')
  @Limited()
  async addDomain(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const domain = normalizeDomain(body['domain']);
    if (!domain) {
      return this.back(realm, res, this.orgPath(found.ctx), {
        ok: false,
        error: serverText('msgOrgInvalidDomain'),
      });
    }
    return res.redirect(
      `${this.base(realm)}${this.orgPath(found.ctx)}?domain=${encodeURIComponent(domain)}#domains`,
    );
  }

  @Post(':slug/domains/verify')
  @Limited()
  async verifyDomain(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.portal.verifyDomain(found.ctx, body['domain']);
    const domain = normalizeDomain(body['domain']);
    // Not verified yet: the record stays on the page.
    const keep =
      !result.ok && domain ? `&domain=${encodeURIComponent(domain)}` : '';
    return this.back(realm, res, this.orgPath(found.ctx), result, keep);
  }

  @Post(':slug/domains/remove')
  @Limited()
  async removeDomain(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.portal.removeDomain(found.ctx, body['domain']);
    return this.back(realm, res, this.orgPath(found.ctx), result);
  }

  // ─── Single sign-on ───────────────────────────────────────

  @Post(':slug/sso/oidc')
  @Limited()
  async saveOidc(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.sso.saveOidc(found.ctx, body);
    return this.back(realm, res, this.orgPath(found.ctx, '/sso'), result);
  }

  @Post(':slug/sso/saml')
  @Limited()
  async saveSaml(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.sso.saveSaml(found.ctx, body);
    return this.back(realm, res, this.orgPath(found.ctx, '/sso'), result);
  }

  @Post(':slug/sso/test')
  @Limited()
  async testSso(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.sso.test(found.ctx);
    return this.back(realm, res, this.orgPath(found.ctx, '/sso'), result);
  }

  @Post(':slug/sso/enabled')
  @Limited()
  async setSsoEnabled(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.sso.setEnabled(
      found.ctx,
      body['enabled'] === 'on',
    );
    return this.back(realm, res, this.orgPath(found.ctx, '/sso'), result);
  }

  @Post(':slug/sso/delete')
  @Limited()
  async deleteSso(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.sso.remove(found.ctx);
    return this.back(realm, res, this.orgPath(found.ctx, '/sso'), result);
  }

  @Post(':slug/sso/redirect')
  @Limited()
  async setSsoRedirect(
    @CurrentRealm() realm: Realm,
    @Param('slug') slug: string,
    @Body() body: Form,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.formContext(realm, slug, body, req, res);
    if (!found) return;
    const result = await this.sso.setRedirect(
      found.ctx,
      body['ssoRedirect'] === 'on',
    );
    return this.back(realm, res, this.orgPath(found.ctx, '/sso'), result);
  }
}
