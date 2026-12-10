import {
  Controller,
  Get,
  Post,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
  Req,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { isIP } from 'node:net';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
} from '@nestjs/swagger';
import type { Request } from 'express';
import type { Realm } from '@prisma/client';
import { BruteForceService } from './brute-force.service.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { StepUpService } from '../step-up/step-up.service.js';
import { ACR_MFA } from '../authn-core/acr.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';
import { hasRecentAdminMfa } from '../admin-rbac/admin-access-policy.js';
import { RequireRecentAdminMfa } from '../common/decorators/admin-access.decorator.js';
import { LoginService } from '../login/login.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  RateLimitGuard,
  RateLimitByIp,
} from '../rate-limit/rate-limit.guard.js';
import { PaginateList } from '../common/dto/pagination.dto.js';

@ApiTags('Brute Force Protection')
@Controller('admin/realms/:realmName/brute-force')
@UseGuards(RealmGuard, AdminApiKeyGuard, RateLimitGuard)
@RateLimitByIp()
@ApiSecurity('admin-api-key')
export class BruteForceController {
  constructor(
    private readonly bruteForceService: BruteForceService,
    private readonly stepUpService: StepUpService,
    private readonly loginService: LoginService,
    private readonly crypto: CryptoService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('locked-users')
  @PaginateList()
  @ApiOperation({ summary: 'List locked users in a realm' })
  @ApiResponse({ status: 200, description: 'List of locked users' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  getLockedUsers(@CurrentRealm() realm: Realm) {
    return this.bruteForceService.getLockedUsers(realm.id);
  }

  /**
   * POST /admin/realms/:realmName/brute-force/users/:userId/unlock
   *
   * Unlock a user that has been locked out by brute-force protection.
   * Requires MFA step-up authentication.
   */
  @Post('users/:userId/unlock')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Unlock a locked user' })
  @ApiResponse({ status: 200, description: 'User unlocked' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async unlockUser(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Req() req: Request,
  ) {
    await this.requireAdminMfaStepUp(realm, req);
    await this.bruteForceService.unlockUser(realm.id, userId);
    return { message: 'User unlocked' };
  }

  /** IPs whose sign-ins are currently blocked by the per-IP lockout. */
  @Get('blocked-ips')
  @PaginateList()
  @ApiOperation({ summary: 'List IP addresses blocked by the per-IP lockout' })
  @ApiResponse({ status: 200, description: 'List of blocked IPs' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  getBlockedIps(@CurrentRealm() realm: Realm) {
    return this.bruteForceService.getBlockedIps(realm);
  }

  /**
   * POST /admin/realms/:realmName/brute-force/blocked-ips/:ip/unblock
   *
   * Lift a per-IP block before it ends by itself. Protected like unlocking
   * a user: a second factor checked in the last 15 minutes, never the API
   * key. `@RequireRecentAdminMfa()` makes the console's token ask for the
   * step-up with a 403 it understands (instead of a 401 that signs out);
   * requireAdminMfaStepUp then refuses the API key, as for unlockUser.
   * The admin event interceptor records the request (resource BRUTE_FORCE).
   */
  @Post('blocked-ips/:ip/unblock')
  @HttpCode(HttpStatus.OK)
  @RequireRecentAdminMfa()
  @ApiOperation({
    summary: 'Unblock an IP address blocked by the per-IP lockout',
  })
  @ApiResponse({ status: 200, description: 'IP unblocked' })
  @ApiResponse({ status: 400, description: 'Not an IP address' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async unblockIp(
    @CurrentRealm() realm: Realm,
    @Param('ip') ip: string,
    @Req() req: Request,
  ) {
    if (isIP(ip) === 0) throw new BadRequestException('Not an IP address');
    await this.requireAdminMfaStepUp(realm, req);
    const wasBlocked = await this.bruteForceService.unblockIp(realm, ip);
    return { message: wasBlocked ? 'IP unblocked' : 'IP was not blocked' };
  }

  private async requireAdminMfaStepUp(
    realm: Realm,
    req: Request,
  ): Promise<void> {
    const adminUser = (req as Request & { adminUser?: { userId: string } })
      .adminUser;
    if (!adminUser?.userId) {
      throw new UnauthorizedException('Admin identity could not be determined');
    }

    if (adminUser.userId.startsWith('api-key:')) {
      throw new UnauthorizedException(
        'MFA step-up is required for this operation. API key authentication is not permitted for it.',
      );
    }

    // The console's step-up: an admin token whose second factor was checked
    // in the last 15 minutes (docs/docs/security/admin-mfa.md).
    if (hasRecentAdminMfa(adminUser)) return;

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- express Request.cookies typed as any
    const sessionToken: string | undefined = req.cookies?.[SESSION_COOKIE];
    if (!sessionToken) {
      throw new UnauthorizedException(
        'MFA step-up is required: verify your second factor in the admin console (POST /admin/auth/step-up) and retry within 15 minutes.',
      );
    }

    const adminUserFromSession = await this.loginService.validateLoginSession(
      realm,
      sessionToken,
    );
    if (!adminUserFromSession) {
      throw new UnauthorizedException('Invalid or expired session');
    }

    if (adminUserFromSession.id !== adminUser.userId) {
      throw new UnauthorizedException('Session does not match admin identity');
    }

    const tokenHash = this.crypto.sha256(sessionToken);
    const loginSession = await this.prisma.loginSession.findUnique({
      where: { tokenHash },
    });
    if (!loginSession) {
      throw new UnauthorizedException('Session not found');
    }

    const currentAcr = await this.stepUpService.getSessionAcr(loginSession.id);
    if (!this.stepUpService.satisfiesAcr(currentAcr, ACR_MFA)) {
      throw new UnauthorizedException(
        'MFA step-up is required for this operation. Please complete MFA verification via POST /realms/:realmName/step-up/verify with acr=urn:idenplane:acr:mfa before retrying.',
      );
    }
  }
}

/**
 * Keycloak-compatible alias controller (issue #504).
 *
 * Keycloak exposes brute-force management under the "attack-detection" path
 * segment.  Both of these paths must work:
 *
 *   POST /admin/realms/:realmName/attack-detection/brute-force/users/:userId  (Keycloak style)
 *   POST /admin/realms/:realmName/brute-force/users/:userId/unlock             (Idenplane native, above)
 *
 * The Keycloak-style endpoint accepts the userId directly in the path with no
 * trailing `/unlock` segment, matching the Keycloak Admin REST API contract.
 */
@ApiTags('Brute Force Protection')
@Controller('admin/realms/:realmName/attack-detection/brute-force')
@UseGuards(RealmGuard)
@ApiSecurity('admin-api-key')
export class BruteForceAttackDetectionController {
  constructor(
    private readonly bruteForceService: BruteForceService,
    private readonly stepUpService: StepUpService,
    private readonly loginService: LoginService,
    private readonly crypto: CryptoService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * POST /admin/realms/:realmName/attack-detection/brute-force/users/:userId
   *
   * Keycloak-compatible path for unlocking a brute-force-locked user.
   * Requires MFA step-up authentication.
   */
  @Post('users/:userId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Unlock a locked user (Keycloak-compatible path)' })
  @ApiResponse({ status: 200, description: 'User unlocked' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async unlockUser(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Req() req: Request,
  ) {
    await this.requireAdminMfaStepUp(realm, req);
    await this.bruteForceService.unlockUser(realm.id, userId);
    return { message: 'User unlocked' };
  }

  private async requireAdminMfaStepUp(
    realm: Realm,
    req: Request,
  ): Promise<void> {
    const adminUser = (req as Request & { adminUser?: { userId: string } })
      .adminUser;
    if (!adminUser?.userId) {
      throw new UnauthorizedException('Admin identity could not be determined');
    }

    if (adminUser.userId.startsWith('api-key:')) {
      throw new UnauthorizedException(
        'MFA step-up is required to unlock a user. API key authentication is not permitted for this operation.',
      );
    }

    // The console's step-up: an admin token whose second factor was checked
    // in the last 15 minutes (docs/docs/security/admin-mfa.md).
    if (hasRecentAdminMfa(adminUser)) return;

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- express Request.cookies typed as any
    const sessionToken: string | undefined = req.cookies?.[SESSION_COOKIE];
    if (!sessionToken) {
      throw new UnauthorizedException(
        'MFA step-up is required: verify your second factor in the admin console (POST /admin/auth/step-up) and retry within 15 minutes.',
      );
    }

    const adminUserFromSession = await this.loginService.validateLoginSession(
      realm,
      sessionToken,
    );
    if (!adminUserFromSession) {
      throw new UnauthorizedException('Invalid or expired session');
    }

    if (adminUserFromSession.id !== adminUser.userId) {
      throw new UnauthorizedException('Session does not match admin identity');
    }

    const tokenHash = this.crypto.sha256(sessionToken);
    const loginSession = await this.prisma.loginSession.findUnique({
      where: { tokenHash },
    });
    if (!loginSession) {
      throw new UnauthorizedException('Session not found');
    }

    const currentAcr = await this.stepUpService.getSessionAcr(loginSession.id);
    if (!this.stepUpService.satisfiesAcr(currentAcr, ACR_MFA)) {
      throw new UnauthorizedException(
        'MFA step-up is required to unlock a user. Please complete MFA verification via POST /realms/:realmName/step-up/verify with acr=urn:idenplane:acr:mfa before retrying.',
      );
    }
  }
}
