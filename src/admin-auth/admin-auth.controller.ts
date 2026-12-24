import { remoteEnabled } from '../mcp/mcp-config.js';
import {
  Controller,
  Post,
  Get,
  Body,
  ForbiddenException,
  Req,
  Res,
  UnauthorizedException,
  HttpCode,
  Header,
  HttpStatus,
  UseGuards,
  Logger,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { Public } from '../common/decorators/public.decorator.js';
import { AdminAuthService } from './admin-auth.service.js';
import { RateLimitGuard } from '../rate-limit/rate-limit.guard.js';
import { PASSWORD_RULES } from '../password-policy/password-policy.service.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { AdminLoginDto } from './dto/login.dto.js';
import { AdminChangePasswordDto } from './dto/change-password.dto.js';
import { AdminApiKeyLoginDto } from './dto/api-key-login.dto.js';
import {
  AdminMfaCodeDto,
  AdminMfaLoginDto,
  AdminMfaPasskeyLoginDto,
  AdminMfaTokenDto,
  AdminPasskeyAssertionDto,
} from './dto/mfa.dto.js';
import {
  AdminMfaExempt,
  AdminScope,
} from '../common/decorators/admin-access.decorator.js';
import {
  AdminPrincipalService,
  type AuthenticatedAdmin,
} from '../admin-rbac/admin-principal.service.js';
import {
  REALM_ADMIN,
  SUPER_ADMIN,
  VIEW_ONLY,
  type AdminPrincipal,
} from '../admin-rbac/admin-access-policy.js';
import {
  ADMIN_PERMISSIONS,
  READ_ONLY_PERMISSIONS,
  REALM_ADMIN_PERMISSIONS,
  delegatedPermissions,
  impliedPermissions,
} from '../admin-rbac/admin-permissions.js';
import { AdminMfaService } from '../admin-mfa/admin-mfa.service.js';
import { assertRecentAdminMfa } from '../admin-mfa/recent-admin-mfa.js';
import { ACR_MFA, ACR_PASSWORD, satisfiesAcr } from '../authn-core/acr.js';
import {
  ADMIN_RT_COOKIE,
  bearerTokenOf,
  setAdminSessionCookie,
} from './admin-session-cookie.js';

type AdminRequest = Request & {
  adminUser?: AuthenticatedAdmin;
  adminPrincipal?: AdminPrincipal;
};

/** Who am I describes the client and scope, without the actor chain. */
function delegationOf({ delegated }: AdminPrincipal) {
  if (!delegated) return {};
  const { scope, clientId } = delegated;
  return { delegated: { scope, clientId } };
}

@ApiTags('Admin Auth')
@Controller('admin/auth')
@ApiSecurity('admin-api-key')
export class AdminAuthController {
  private readonly logger = new Logger(AdminAuthController.name);

  constructor(
    private readonly adminAuthService: AdminAuthService,
    private readonly config: ConfigService,
    private readonly principals: AdminPrincipalService,
    private readonly adminMfa: AdminMfaService,
  ) {}

  @Get('demo-info')
  @Public()
  @ApiOperation({
    summary: 'Demo-mode login hint',
    description:
      'Returns the demo credentials so the login page can prefill them, ' +
      'but only when DEMO_MODE=true. On normal self-hosted installs this ' +
      'returns { demo: false } and exposes nothing.',
  })
  @ApiResponse({ status: 200, description: 'Demo info' })
  getDemoInfo() {
    if (this.config.get<string>('DEMO_MODE') !== 'true') {
      return { demo: false };
    }
    // No fallback password: without ADMIN_PASSWORD the first admin got a
    // generated one, which is never handed out here.
    const password = this.config.get<string>('ADMIN_PASSWORD');
    return {
      demo: true,
      username: this.config.get<string>('ADMIN_USER', 'admin'),
      ...(password ? { password } : {}),
    };
  }

  @Post('login')
  @Public()
  @UseGuards(RateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin login',
    description:
      'With a second factor set up, returns `{ mfa_required, mfa_token, methods }` ' +
      'and no token: finish with POST /admin/auth/login/mfa or /login/passkey. ' +
      'Without one, returns the token; `mfa_enrolment_required` means MFA is ' +
      'required for every admin and the token only reaches enrolment.',
  })
  @ApiResponse({ status: 200, description: 'Token, or the second step' })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  async login(
    @Body() body: AdminLoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ip = resolveClientIp(req);

    const { rateLimitHeaders, ...result } = await this.adminAuthService.login(
      body.username,
      body.password,
      ip,
    );

    for (const [name, value] of Object.entries(rateLimitHeaders)) {
      res.setHeader(name, value);
    }

    if ('access_token' in result) {
      setAdminSessionCookie(
        res,
        result.access_token,
        this.config,
        result.expires_in,
      );
    }
    return result;
  }

  @Post('login/mfa')
  @Public()
  @UseGuards(RateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin login, second step: authenticator or recovery code',
  })
  @ApiResponse({ status: 200, description: 'Signed in, returns token' })
  @ApiResponse({
    status: 401,
    description: 'Wrong code, or the sign-in expired or ran out of attempts',
  })
  @ApiResponse({ status: 429, description: 'Account locked' })
  async loginMfa(
    @Body() body: AdminMfaLoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { rateLimitHeaders, ...token } =
      await this.adminAuthService.completeMfaLogin(
        body.mfa_token,
        body.method,
        body.code,
        resolveClientIp(req),
      );
    for (const [name, value] of Object.entries(rateLimitHeaders)) {
      res.setHeader(name, value);
    }
    setAdminSessionCookie(
      res,
      token.access_token,
      this.config,
      token.expires_in,
    );
    return token;
  }

  @Post('login/passkey/options')
  @Public()
  @UseGuards(RateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin login, second step: passkey request options',
  })
  @ApiResponse({ status: 200, description: 'WebAuthn request options' })
  loginPasskeyOptions(@Body() body: AdminMfaTokenDto, @Req() req: Request) {
    return this.adminAuthService.mfaLoginPasskeyOptions(
      body.mfa_token,
      resolveClientIp(req),
    );
  }

  @Post('login/passkey')
  @Public()
  @UseGuards(RateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Admin login, second step: passkey' })
  @ApiResponse({ status: 200, description: 'Signed in, returns token' })
  @ApiResponse({ status: 401, description: 'Passkey not accepted' })
  async loginPasskey(
    @Body() body: AdminMfaPasskeyLoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { rateLimitHeaders, ...token } =
      await this.adminAuthService.completeMfaLoginWithPasskey(
        body.mfa_token,
        body.response as unknown as AuthenticationResponseJSON,
        resolveClientIp(req),
      );
    for (const [name, value] of Object.entries(rateLimitHeaders)) {
      res.setHeader(name, value);
    }
    setAdminSessionCookie(
      res,
      token.access_token,
      this.config,
      token.expires_in,
    );
    return token;
  }

  @Post('step-up')
  @AdminScope('self')
  @AdminMfaExempt('always')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify your second factor again (step-up)',
    description:
      'Returns a new token with a fresh auth_time, for actions that need a ' +
      'recent MFA check. The token it replaces is revoked.',
  })
  @ApiResponse({ status: 200, description: 'New token' })
  @ApiResponse({ status: 400, description: 'Wrong code' })
  @ApiResponse({ status: 429, description: 'Account locked' })
  async stepUp(
    @Body() body: AdminMfaCodeDto,
    @Req() req: AdminRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ip = resolveClientIp(req);
    const token = await this.adminAuthService.stepUp(
      this.adminOf(req),
      bearerTokenOf(req),
      (userId) => this.adminMfa.verifyCode(userId, body.method, body.code, ip),
    );
    setAdminSessionCookie(
      res,
      token.access_token,
      this.config,
      token.expires_in,
    );
    return token;
  }

  @Post('step-up/passkey/options')
  @AdminScope('self')
  @AdminMfaExempt('always')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Passkey request options for a step-up' })
  stepUpPasskeyOptions(@Req() req: AdminRequest) {
    const admin = this.adminOf(req);
    return this.adminMfa.passkeyOptions(
      admin.userId,
      this.adminMfa.stepUpBinding(admin.userId),
    );
  }

  @Post('step-up/passkey')
  @AdminScope('self')
  @AdminMfaExempt('always')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify your passkey again (step-up)' })
  @ApiResponse({ status: 200, description: 'New token' })
  async stepUpPasskey(
    @Body() body: AdminPasskeyAssertionDto,
    @Req() req: AdminRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ip = resolveClientIp(req);
    const token = await this.adminAuthService.stepUp(
      this.adminOf(req),
      bearerTokenOf(req),
      (userId) =>
        this.adminMfa.verifyPasskey(
          userId,
          body.response as unknown as AuthenticationResponseJSON,
          this.adminMfa.stepUpBinding(userId),
          ip,
        ),
    );
    setAdminSessionCookie(
      res,
      token.access_token,
      this.config,
      token.expires_in,
    );
    return token;
  }

  @Post('change-password')
  @AdminScope('self')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Change your own admin password',
    description:
      'Requires the current password and, for enrolled admins, recent MFA. ' +
      'Checks the master realm password policy, breach rules and history. Ends other sessions, ' +
      'revokes refresh tokens and replaces this session token and admin_rt cookie. ' +
      'API keys and sessions opened with one are refused.',
    security: [{ bearer: [] }],
  })
  @ApiResponse({
    status: 200,
    description: 'Password changed. Use the replacement bearer token.',
    schema: {
      type: 'object',
      required: ['access_token', 'token_type', 'expires_in'],
      properties: {
        access_token: { type: 'string' },
        token_type: { type: 'string', enum: ['Bearer'] },
        expires_in: {
          type: 'integer',
          description: 'Remaining lifetime in seconds',
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'Invalid input, incorrect current password or unacceptable new password',
    schema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          enum: [
            'incorrect_current_password',
            'password_policy',
            'password_reused',
          ],
        },
        violations: {
          type: 'array',
          description: 'Failed rules for password_policy',
          items: {
            type: 'string',
            enum: PASSWORD_RULES,
          },
        },
        minLength: {
          type: 'integer',
          description: 'Master realm minimum length',
        },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Missing or expired admin session' })
  @ApiResponse({
    status: 403,
    description:
      'API key or delegated caller refused, MFA enrolment or step-up required',
  })
  @ApiResponse({
    status: 409,
    description: 'Credentials changed during the request',
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit reached or account locked',
  })
  async changePassword(
    @Body() body: AdminChangePasswordDto,
    @Req() req: AdminRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const admin = this.adminOf(req);
    if (req.adminPrincipal?.kind !== 'user' || admin.delegated) {
      throw new ForbiddenException(
        'Sign in with an admin account to change your password. An API key has no password.',
      );
    }
    // The guard enforces mandatory enrolment. An optional factor, once
    // enrolled, needs the same recent proof as a required one.
    if (req.adminPrincipal.mfaEnrolled) assertRecentAdminMfa(admin);
    const { rateLimitHeaders, ...token } =
      await this.adminAuthService.changePassword(
        admin,
        body.currentPassword,
        body.newPassword,
        resolveClientIp(req),
      );
    for (const [name, value] of Object.entries(rateLimitHeaders)) {
      res.setHeader(name, value);
    }
    setAdminSessionCookie(
      res,
      token.access_token,
      this.config,
      token.expires_in,
    );
    return token;
  }

  @Post('login-with-api-key')
  @Public()
  @UseGuards(RateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Exchange admin API key for a session token' })
  @ApiResponse({
    status: 200,
    description: 'Returns bearer token and sets session cookie',
  })
  @ApiResponse({ status: 401, description: 'Invalid API key' })
  async loginWithApiKey(
    @Body() body: AdminApiKeyLoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const tokenResponse = await this.adminAuthService.createAdminSession(
      body.apiKey,
    );
    setAdminSessionCookie(
      res,
      tokenResponse.access_token,
      this.config,
      tokenResponse.expires_in,
    );
    return tokenResponse;
  }

  @Get('refresh')
  @Public()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Resume or renew an admin session from its HttpOnly cookie',
  })
  @ApiResponse({
    status: 200,
    description: 'Session refreshed, returns access token',
  })
  @ApiResponse({ status: 401, description: 'No valid session cookie' })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token = (req.cookies as Record<string, string | undefined>)[
      ADMIN_RT_COOKIE
    ];
    if (!token) {
      throw new UnauthorizedException('No session cookie');
    }

    try {
      const session = await this.adminAuthService.refreshAdminSession(
        token,
        req,
      );
      if (session.access_token !== token) {
        setAdminSessionCookie(
          res,
          session.access_token,
          this.config,
          session.expires_in,
        );
      }
      return session;
    } catch (error) {
      if (!(error instanceof UnauthorizedException)) throw error;
      res.clearCookie(ADMIN_RT_COOKIE, { path: '/admin/auth' });
      throw new UnauthorizedException('Session expired');
    }
  }

  @Post('logout')
  @Public()
  @UseGuards(RateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Admin logout – revoke current token' })
  @ApiResponse({ status: 200, description: 'Logged out successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const bearer = bearerTokenOf(req);
    if (bearer) {
      await this.adminAuthService.revokeToken(bearer);
    }
    const cookieToken = (req.cookies as Record<string, string | undefined>)[
      ADMIN_RT_COOKIE
    ];
    if (cookieToken) {
      await this.adminAuthService
        .revokeToken(cookieToken)
        .catch((err: unknown) =>
          this.logger.warn(
            `Failed to revoke cookie token: ${(err as Error).message}`,
          ),
        );
    }
    res.clearCookie(ADMIN_RT_COOKIE, { path: '/admin/auth' });
    return { message: 'Logged out' };
  }

  /**
   * Who am I: the signed-in admin's roles and realm scope, as the
   * authorization step sees them (from the database, not the token), and
   * where the session stands on MFA. Not public: authentication must run so
   * that there is someone to describe. Reachable with a password-only token,
   * so the console can send the admin to enrolment or step-up.
   */
  @Get('me')
  @AdminScope('self')
  @AdminMfaExempt('always')
  @ApiOperation({ summary: 'Get the signed-in admin, its roles and scope' })
  @ApiResponse({ status: 200, description: 'Current admin user info' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getMe(@Req() req: AdminRequest) {
    const principal = req.adminPrincipal;
    if (!principal) {
      throw new UnauthorizedException('Not authenticated');
    }
    const superAdmin = principal.roles.includes(SUPER_ADMIN);
    const admin = req.adminUser;
    const user = principal.kind === 'user';
    const policy = user ? await this.adminMfa.policy() : null;
    return {
      userId: principal.userId,
      username: principal.username,
      kind: principal.kind,
      roles: principal.roles,
      ...delegationOf(principal),
      superAdmin,
      ...(remoteEnabled() &&
        !principal.delegated && { mcpRemoteEnabled: true }),
      /** Reads every realm (super-admin or view-only). */
      readAllRealms: superAdmin || principal.roles.includes(VIEW_ONLY),
      /** Changes every realm and runs server-wide operations. */
      writeAllRealms: superAdmin && !principal.delegated,
      /** Realms managed as a realm-admin (never master). */
      managedRealms: principal.roles.includes(REALM_ADMIN)
        ? await this.principals.realmNames(principal.realmIds)
        : [],
      /** Console MFA; null for the API key, which has no second factor. */
      mfa:
        user && policy
          ? {
              enrolled: principal.mfaEnrolled === true,
              required: policy.required,
              /** This session proved a second factor. */
              verified: satisfiesAcr(admin?.acr ?? ACR_PASSWORD, ACR_MFA),
              amr: admin?.amr ?? [],
              authTime: admin?.authTime ?? null,
            }
          : null,
    };
  }

  /**
   * Who am I, in permissions: what the caller may do as admin permissions
   * (`users:read`, ...) and in which realms. For a scoped admin API key,
   * exactly its own scope; this is what the MCP server reads to decide
   * which tools to offer. For an admin user or the static admin API key,
   * the permissions its role amounts to (the role still decides each
   * request). A delegated user gets just the part of those permissions
   * the MCP scope covers. The client still reads the same permissions
   * array, including the read implied by each write.
   */
  @Get('permissions')
  @AdminScope('self')
  @ApiOperation({
    summary: "The caller's admin permissions and realms",
    description:
      'For a scoped admin API key: its permissions, realms, expiry and name. For an admin user or the static admin API key: what its role amounts to.',
  })
  @ApiResponse({ status: 200, description: 'Permissions and realms' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getPermissions(@Req() req: AdminRequest) {
    const principal = req.adminPrincipal;
    if (!principal) {
      throw new UnauthorizedException('Not authenticated');
    }
    const key = principal.apiKey;
    if (key) {
      return {
        kind: principal.kind,
        scoped: true,
        apiKey: {
          id: key.id,
          name: key.name,
          expiresAt: key.expiresAt?.toISOString() ?? null,
          allowedIps: [...key.allowedIps],
        },
        permissions: impliedPermissions(key.permissions),
        allRealms: key.allRealms,
        realms: key.allRealms
          ? []
          : await this.principals.realmNames(key.realmIds),
      };
    }
    const superAdmin = principal.roles.includes(SUPER_ADMIN);
    const realmAdmin = principal.roles.includes(REALM_ADMIN);
    const viewOnly = principal.roles.includes(VIEW_ONLY);
    const permissions = superAdmin
      ? [...ADMIN_PERMISSIONS]
      : impliedPermissions([
          ...(viewOnly ? READ_ONLY_PERMISSIONS : []),
          ...(realmAdmin ? REALM_ADMIN_PERMISSIONS : []),
        ]);
    const ceiling = principal.delegated
      ? delegatedPermissions(principal.delegated.scope)
      : null;
    return {
      kind: principal.kind,
      scoped: false,
      apiKey: null,
      ...delegationOf(principal),
      permissions: ceiling
        ? permissions.filter((p) => ceiling.includes(p))
        : permissions,
      allRealms: superAdmin || viewOnly,
      realms:
        superAdmin || viewOnly
          ? []
          : realmAdmin
            ? await this.principals.realmNames(principal.realmIds)
            : [],
    };
  }

  private adminOf(req: AdminRequest): AuthenticatedAdmin {
    const admin = req.adminUser;
    if (!admin?.userId) throw new UnauthorizedException('Not authenticated');
    return admin;
  }
}
