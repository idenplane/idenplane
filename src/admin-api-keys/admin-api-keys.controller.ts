import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import {
  AdminScope,
  RequireRecentAdminMfa,
} from '../common/decorators/admin-access.decorator.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import type { AdminPrincipal } from '../admin-rbac/admin-access-policy.js';
import type { AuthenticatedAdmin } from '../admin-rbac/admin-principal.service.js';
import {
  AdminApiKeysService,
  type KeyActor,
} from './admin-api-keys.service.js';
import { CreateAdminApiKeyDto } from './dto/create-admin-api-key.dto.js';

type AdminRequest = Request & {
  adminUser?: AuthenticatedAdmin;
  adminPrincipal?: AdminPrincipal;
};

/**
 * Scoped admin API keys (docs/docs/security/scoped-admin-api-keys.md).
 * Server-wide: a super-admin, the static admin API key, or a scoped key
 * holding `api-keys:read` / `api-keys:write`. A scoped key only sees and
 * revokes keys within its own power, and never creates a more powerful one.
 */
@ApiTags('Admin API Keys')
@ApiSecurity('admin-api-key')
@ApiBearerAuth()
@Controller('admin/api-keys')
@AdminScope('global')
export class AdminApiKeysController {
  constructor(private readonly keys: AdminApiKeysService) {}

  private actor(req: AdminRequest): KeyActor {
    const userId = req.adminUser?.userId;
    if (!userId) throw new UnauthorizedException('Not authenticated');
    return {
      userId,
      ipAddress: resolveClientIp(req),
      apiKey: req.adminPrincipal?.apiKey,
    };
  }

  @Get()
  @ApiOperation({ summary: 'List scoped admin API keys (never the keys)' })
  list(@Req() req: AdminRequest) {
    return this.keys.list(this.actor(req));
  }

  @Post()
  @RequireRecentAdminMfa()
  @ApiOperation({
    summary: 'Create a scoped admin API key',
    description:
      'Returns the key once, in `key`; only its hash is stored. A scoped key can only create a key with at most its own permissions, realms, expiry and addresses.',
  })
  @ApiResponse({ status: 201, description: 'The key, shown once' })
  @ApiResponse({ status: 400, description: 'Invalid permissions or realms' })
  @ApiResponse({
    status: 403,
    description: 'More power than the calling key has',
  })
  create(@Body() dto: CreateAdminApiKeyDto, @Req() req: AdminRequest) {
    return this.keys.create(dto, this.actor(req));
  }

  @Post(':id/revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke a scoped admin API key at once' })
  @ApiResponse({ status: 404, description: 'No such key' })
  revoke(@Param('id', ParseUUIDPipe) id: string, @Req() req: AdminRequest) {
    return this.keys.revoke(id, this.actor(req));
  }
}
