import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiSecurity,
  ApiResponse,
  ApiQuery,
} from '@nestjs/swagger';
import type { Request } from 'express';
import {
  CreateFederationMapperDto,
  UpdateFederationMapperDto,
} from './dto/federation-mapper.dto.js';
import { federationSecrets } from './federation-secrets.js';
import { UserFederationService } from './user-federation.service.js';
import { CreateUserFederationDto } from './dto/create-user-federation.dto.js';
import { UpdateUserFederationDto } from './dto/update-user-federation.dto.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import {
  RateLimitGuard,
  RateLimitByIp,
} from '../rate-limit/rate-limit.guard.js';
import { PaginateList } from '../common/dto/pagination.dto.js';

const SYNC_HISTORY =
  'lastSyncAt records when the latest attempt finished. lastSuccessfulSyncAt records when the last successful sync started. Each is null until the corresponding run finishes. During a sync, syncStartedAt is refreshed when the lock is renewed.';

@ApiTags('User Federation')
@Controller('admin/realms/:realmName/user-federation')
@UseGuards(RealmGuard, AdminApiKeyGuard, RateLimitGuard)
@RateLimitByIp()
@ApiSecurity('admin-api-key')
export class UserFederationController {
  constructor(private readonly service: UserFederationService) {}

  @Post()
  @ApiOperation({ summary: 'Create a user federation provider' })
  @ApiResponse({ status: 201, description: 'User federation provider created' })
  @ApiResponse({ status: 400, description: 'Bad request — invalid DTO' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  async create(
    @Param('realmName') realmName: string,
    @Body() dto: CreateUserFederationDto,
  ) {
    return federationSecrets.redact(await this.service.create(realmName, dto));
  }

  @Get()
  @PaginateList()
  @ApiOperation({ summary: 'List user federation providers' })
  @ApiResponse({
    status: 200,
    description: `Array of user federation providers in the realm. ${SYNC_HISTORY}`,
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  async findAll(@Param('realmName') realmName: string) {
    return (await this.service.findAll(realmName)).map((f) =>
      federationSecrets.redact(f),
    );
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a user federation provider' })
  @ApiResponse({
    status: 200,
    description: `User federation provider details. ${SYNC_HISTORY}`,
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({
    status: 404,
    description: 'User federation provider not found',
  })
  async findOne(
    @Param('realmName') realmName: string,
    @Param('id') id: string,
  ) {
    return federationSecrets.redact(await this.service.findById(realmName, id));
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update a user federation provider' })
  @ApiResponse({ status: 200, description: 'User federation provider updated' })
  @ApiResponse({ status: 400, description: 'Bad request — invalid DTO' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({
    status: 404,
    description: 'User federation provider not found',
  })
  async update(
    @Param('realmName') realmName: string,
    @Param('id') id: string,
    @Body() dto: UpdateUserFederationDto,
  ) {
    return federationSecrets.redact(
      await this.service.update(realmName, id, dto),
    );
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a user federation provider' })
  @ApiResponse({ status: 200, description: 'User federation provider deleted' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({
    status: 404,
    description: 'User federation provider not found',
  })
  async remove(@Param('realmName') realmName: string, @Param('id') id: string) {
    return federationSecrets.redact(await this.service.remove(realmName, id));
  }

  @Post(':id/test-connection')
  @ApiOperation({ summary: 'Test LDAP connection' })
  @ApiResponse({ status: 201, description: 'Connection test result' })
  @ApiResponse({
    status: 400,
    description: 'Connection failed — invalid config or unreachable host',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({
    status: 404,
    description: 'User federation provider not found',
  })
  testConnection(
    @Param('realmName') realmName: string,
    @Param('id') id: string,
  ) {
    return this.service.testConnection(realmName, id);
  }

  @Post(':id/sync')
  @ApiOperation({
    summary: 'Run an LDAP sync now',
    description:
      'A full sync (default) adds the LDAP users that have no local user, updates the mapped attributes of linked users, disables linked users LDAP no longer returns (when removeMissing is "disable") and syncs the group mappers. mode=changed only reads the entries created or modified since the last successful sync, and disables no one.',
  })
  @ApiQuery({ name: 'mode', required: false, enum: ['full', 'changed'] })
  @ApiResponse({
    status: 201,
    description:
      'Sync finished; returns the counts (added, updated, disabled, skipped, failed, groups) and a message',
  })
  @ApiResponse({
    status: 400,
    description: 'Import is disabled for this provider, or an invalid mode',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({
    status: 404,
    description: 'User federation provider not found',
  })
  @ApiResponse({
    status: 409,
    description: 'A sync of this provider is already running',
  })
  @ApiResponse({
    status: 502,
    description:
      'The LDAP connection, bind or search failed; the message says which and why',
  })
  sync(
    @Param('realmName') realmName: string,
    @Param('id') id: string,
    @Query('mode') mode: string | undefined,
    @Req() req: Request & { adminUser?: { userId?: string; id?: string } },
  ) {
    if (mode !== undefined && mode !== 'full' && mode !== 'changed') {
      throw new BadRequestException('mode must be "full" or "changed"');
    }
    return this.service.syncUsers(realmName, id, mode ?? 'full', {
      adminUserId: req.adminUser?.userId ?? req.adminUser?.id,
      ipAddress: req.ip,
    });
  }

  // ─── Mappers ─────────────────────────────────────────────────────────────

  @Get(':id/mappers')
  @PaginateList()
  @ApiOperation({ summary: 'List the mappers of a user federation provider' })
  @ApiResponse({ status: 200, description: 'Array of mappers' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({
    status: 404,
    description: 'User federation provider not found',
  })
  listMappers(@Param('realmName') realmName: string, @Param('id') id: string) {
    return this.service.listMappers(realmName, id);
  }

  @Post(':id/mappers')
  @ApiOperation({ summary: 'Add a mapper to a user federation provider' })
  @ApiResponse({ status: 201, description: 'Mapper created' })
  @ApiResponse({
    status: 400,
    description:
      'Invalid mapper: unknown type, unknown user attribute or invalid group mapper config',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({
    status: 404,
    description: 'User federation provider not found',
  })
  @ApiResponse({ status: 409, description: 'A mapper of that name exists' })
  createMapper(
    @Param('realmName') realmName: string,
    @Param('id') id: string,
    @Body() dto: CreateFederationMapperDto,
  ) {
    return this.service.createMapper(realmName, id, dto);
  }

  @Put(':id/mappers/:mapperId')
  @ApiOperation({ summary: 'Update a mapper of a user federation provider' })
  @ApiResponse({ status: 200, description: 'Mapper updated' })
  @ApiResponse({ status: 400, description: 'Invalid mapper' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({ status: 404, description: 'Provider or mapper not found' })
  @ApiResponse({ status: 409, description: 'A mapper of that name exists' })
  updateMapper(
    @Param('realmName') realmName: string,
    @Param('id') id: string,
    @Param('mapperId') mapperId: string,
    @Body() dto: UpdateFederationMapperDto,
  ) {
    return this.service.updateMapper(realmName, id, mapperId, dto);
  }

  @Delete(':id/mappers/:mapperId')
  @ApiOperation({ summary: 'Delete a mapper of a user federation provider' })
  @ApiResponse({ status: 200, description: 'Mapper deleted' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({ status: 404, description: 'Provider or mapper not found' })
  removeMapper(
    @Param('realmName') realmName: string,
    @Param('id') id: string,
    @Param('mapperId') mapperId: string,
  ) {
    return this.service.removeMapper(realmName, id, mapperId);
  }
}
