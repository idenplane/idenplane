import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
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
import { RotateAdminApiKeyDto } from './dto/rotate-admin-api-key.dto.js';
import { UpdateAdminApiKeyDto } from './dto/update-admin-api-key.dto.js';
import { PaginateList } from '../common/dto/pagination.dto.js';

type AdminRequest = Request & {
  adminUser?: AuthenticatedAdmin;
  adminPrincipal?: AdminPrincipal;
};

/**
 * Scoped admin API keys (docs/docs/security/scoped-admin-api-keys.md).
 * Server-wide: a super-admin, the static admin API key, or a scoped key
 * holding `api-keys:read` / `api-keys:write`. A scoped key only sees, edits,
 * rotates and revokes keys within its own power, and never creates or
 * edits a key into more power than it has.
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
  @PaginateList()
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

  @Patch(':id')
  @RequireRecentAdminMfa()
  @ApiOperation({
    summary: 'Edit a scoped admin API key',
    description:
      'Name, description, allowed addresses, or an earlier expiry. Permissions and realms never change, an expiry never moves later, and a scoped key only sets addresses it is itself limited to.',
  })
  @ApiResponse({ status: 200, description: 'The key as edited' })
  @ApiResponse({ status: 403, description: 'More power than allowed' })
  @ApiResponse({ status: 404, description: 'No such key' })
  @ApiResponse({ status: 409, description: 'The key is revoked' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAdminApiKeyDto,
    @Req() req: AdminRequest,
  ) {
    return this.keys.update(id, dto, this.actor(req));
  }

  @Post(':id/rotate')
  @HttpCode(HttpStatus.OK)
  @RequireRecentAdminMfa()
  @ApiOperation({
    summary: 'Rotate the secret of a scoped admin API key',
    description:
      'Returns the new key once, in `key` (same id, prefix, power and expiry). The old secret stops at once, or after `gracePeriodSeconds` (at most a day).',
  })
  @ApiResponse({ status: 200, description: 'The new key, shown once' })
  @ApiResponse({ status: 404, description: 'No such key' })
  @ApiResponse({ status: 409, description: 'The key is revoked or expired' })
  rotate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RotateAdminApiKeyDto,
    @Req() req: AdminRequest,
  ) {
    return this.keys.rotate(
      id,
      { gracePeriodSeconds: dto.gracePeriodSeconds },
      this.actor(req),
    );
  }

  @Post(':id/revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke a scoped admin API key at once' })
  @ApiResponse({ status: 404, description: 'No such key' })
  revoke(@Param('id', ParseUUIDPipe) id: string, @Req() req: AdminRequest) {
    return this.keys.revoke(id, this.actor(req));
  }
}
