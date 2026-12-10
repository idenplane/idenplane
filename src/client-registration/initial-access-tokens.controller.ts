import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import type { Realm } from '@prisma/client';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import {
  RateLimitGuard,
  RateLimitByIp,
} from '../rate-limit/rate-limit.guard.js';
import { InitialAccessTokensService } from './initial-access-tokens.service.js';
import { CreateInitialAccessTokenDto } from './dto/create-initial-access-token.dto.js';
import { PaginateList } from '../common/dto/pagination.dto.js';

type AdminRequest = Request & {
  adminUser?: { userId?: string; id?: string };
};

/**
 * Initial access tokens for dynamic client registration, at Keycloak's path
 * (`/admin/realms/{realm}/clients-initial-access`).
 */
@ApiTags('Client Registration')
@Controller('admin/realms/:realmName/clients-initial-access')
@UseGuards(RealmGuard, AdminApiKeyGuard, RateLimitGuard)
@RateLimitByIp()
@ApiSecurity('admin-api-key')
export class InitialAccessTokensController {
  constructor(private readonly tokens: InitialAccessTokensService) {}

  @Post()
  @ApiOperation({
    summary: 'Create an initial access token for dynamic client registration',
    description:
      'The response carries the token itself (`token`), the only time it is shown: only its SHA-256 is stored. Send it as `Authorization: Bearer <token>` to the registration endpoint. Each registration uses one of its `count` uses.',
  })
  @ApiResponse({ status: 201, description: 'Token created' })
  create(
    @CurrentRealm() realm: Realm,
    @Body() dto: CreateInitialAccessTokenDto,
    @Req() req: AdminRequest,
  ) {
    const admin = req.adminUser;
    return this.tokens.create(
      realm,
      dto,
      admin?.userId ?? admin?.id ?? 'api-key',
    );
  }

  @Get()
  @PaginateList()
  @ApiOperation({
    summary: 'List the realm’s initial access tokens (without the tokens)',
  })
  @ApiResponse({ status: 200, description: 'Initial access tokens' })
  list(@CurrentRealm() realm: Realm) {
    return this.tokens.list(realm);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke an initial access token' })
  @ApiResponse({ status: 204, description: 'Token revoked' })
  @ApiResponse({ status: 404, description: 'No such token in the realm' })
  remove(
    @CurrentRealm() realm: Realm,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.tokens.remove(realm, id);
  }
}
