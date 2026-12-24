import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Req,
  HttpCode,
  HttpStatus,
  UseGuards,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import type { Request } from 'express';
import type { Realm } from '@prisma/client';
import { ImpersonationService } from './impersonation.service.js';
import { EndImpersonationBodyDto } from './dto/end-impersonation.dto.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { PaginateList } from '../common/dto/pagination.dto.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';

function getAdminUserId(req: Request): string {
  const adminUser = (req as Request & { adminUser?: { userId?: string } })[
    'adminUser'
  ];
  if (!adminUser?.userId) {
    throw new UnauthorizedException('Admin identity could not be determined');
  }
  return adminUser.userId;
}

@ApiTags('Impersonation')
@Controller('admin/realms/:realmName')
@UseGuards(RealmGuard, AdminApiKeyGuard)
@ApiBearerAuth()
export class ImpersonationController {
  constructor(private readonly impersonationService: ImpersonationService) {}

  @Post('users/:userId/impersonate')
  @HttpCode(HttpStatus.OK)
  @ApiResponse({
    status: 200,
    description: 'Impersonation tokens issued',
    schema: {
      type: 'object',
      required: [
        'access_token',
        'refresh_token',
        'token_type',
        'expires_in',
        'impersonation_session_id',
      ],
      properties: {
        access_token: { type: 'string' },
        refresh_token: { type: 'string' },
        token_type: { type: 'string' },
        expires_in: { type: 'integer', description: 'Lifetime in seconds' },
        impersonation_session_id: {
          type: 'string',
          description: 'Use this ID to end impersonation',
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Disabled user or self-impersonation',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({
    status: 403,
    description: 'Impersonation disabled or API key authentication',
  })
  @ApiResponse({ status: 404, description: 'Not found' })
  @ApiOperation({
    summary: 'Start user impersonation',
    description:
      'Generates access and refresh tokens for the target user. ' +
      'The access token carries an `act.sub` claim (RFC 8693) identifying the admin ' +
      'and an `impersonated: true` claim. Requires impersonation to be enabled on the realm. ' +
      'The admin identity is derived from the authenticated session, not the request body.',
  })
  startImpersonation(
    @CurrentRealm() realm: Realm,
    @Param('userId') targetUserId: string,
    @Req() req: Request,
  ) {
    const adminUserId = getAdminUserId(req);
    const ip = resolveClientIp(req);
    return this.impersonationService.startImpersonation(
      realm,
      adminUserId,
      targetUserId,
      ip,
    );
  }

  @Get('impersonation/users/:userId')
  @PaginateList()
  @ApiOperation({
    summary: 'List your active impersonations of a user',
    description:
      'Returns only sessions owned by the authenticated admin in this realm, newest first. No tokens are returned.',
  })
  @ApiResponse({
    status: 200,
    description: 'Active impersonation sessions',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        required: ['impersonationSessionId', 'createdAt', 'expiresAt'],
        properties: {
          impersonationSessionId: { type: 'string' },
          createdAt: { type: 'string', format: 'date-time' },
          expiresAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Requires an admin user' })
  listActive(
    @CurrentRealm() realm: Realm,
    @Param('userId') targetUserId: string,
    @Req() req: Request,
  ) {
    return this.impersonationService.listActive(
      realm,
      getAdminUserId(req),
      targetUserId,
    );
  }

  @Post('impersonation/end')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiResponse({ status: 204, description: 'Impersonation session ended' })
  @ApiResponse({ status: 400, description: 'Invalid impersonation session ID' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({
    status: 403,
    description: 'Requires the admin user who started the impersonation',
  })
  @ApiResponse({ status: 404, description: 'Not found' })
  @ApiOperation({
    summary: 'End an impersonation session',
    description:
      'Revokes refresh tokens, removes the OAuth session and marks the impersonation as ended. ' +
      'Logs an IMPERSONATION_END event. The admin identity is derived from the authenticated session.',
  })
  async endImpersonation(
    @CurrentRealm() realm: Realm,
    @Body() dto: EndImpersonationBodyDto,
    @Req() req: Request,
  ) {
    const adminUserId = getAdminUserId(req);
    const ip = resolveClientIp(req);
    await this.impersonationService.endImpersonation(
      realm,
      dto.impersonationSessionId,
      adminUserId,
      ip,
    );
  }
}
