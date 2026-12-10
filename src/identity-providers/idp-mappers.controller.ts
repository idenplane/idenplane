import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Realm } from '@prisma/client';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { IdpMappersService } from './idp-mappers.service.js';
import {
  CreateIdpMapperDto,
  UpdateIdpMapperDto,
} from './dto/idp-mapper.dto.js';
import { PaginateList } from '../common/dto/pagination.dto.js';

@ApiTags('Identity Providers')
@ApiSecurity('admin-api-key')
@Controller('admin/realms/:realmName/identity-providers/:alias/mappers')
@UseGuards(RealmGuard, AdminApiKeyGuard)
export class IdpMappersController {
  constructor(private readonly mappers: IdpMappersService) {}

  @Get()
  @PaginateList()
  @ApiOperation({ summary: 'List the mappers of an identity provider' })
  @ApiResponse({ status: 200, description: 'Array of mappers' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Identity provider not found' })
  list(@CurrentRealm() realm: Realm, @Param('alias') alias: string) {
    return this.mappers.list(realm, alias);
  }

  @Get(':mapperId')
  @ApiOperation({ summary: 'Get a mapper of an identity provider' })
  @ApiResponse({ status: 200, description: 'The mapper' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Provider or mapper not found' })
  get(
    @CurrentRealm() realm: Realm,
    @Param('alias') alias: string,
    @Param('mapperId') mapperId: string,
  ) {
    return this.mappers.get(realm, alias, mapperId);
  }

  @Post()
  @ApiOperation({
    summary: 'Add a mapper to an identity provider',
    description:
      'A claim (OIDC) or attribute (SAML) to a role, a group membership or a user attribute, applied at sign-in through the provider.',
  })
  @ApiResponse({ status: 201, description: 'Mapper created' })
  @ApiResponse({
    status: 400,
    description:
      'Invalid mapper: unknown type or sync mode, a role, client, group or attribute the realm does not have, or a target that gives admin console access',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Identity provider not found' })
  @ApiResponse({ status: 409, description: 'A mapper of that name exists' })
  create(
    @CurrentRealm() realm: Realm,
    @Param('alias') alias: string,
    @Body() dto: CreateIdpMapperDto,
  ) {
    return this.mappers.create(realm, alias, dto);
  }

  @Put(':mapperId')
  @ApiOperation({ summary: 'Update a mapper of an identity provider' })
  @ApiResponse({ status: 200, description: 'Mapper updated' })
  @ApiResponse({ status: 400, description: 'Invalid mapper' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Provider or mapper not found' })
  @ApiResponse({ status: 409, description: 'A mapper of that name exists' })
  update(
    @CurrentRealm() realm: Realm,
    @Param('alias') alias: string,
    @Param('mapperId') mapperId: string,
    @Body() dto: UpdateIdpMapperDto,
  ) {
    return this.mappers.update(realm, alias, mapperId, dto);
  }

  @Delete(':mapperId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a mapper of an identity provider',
    description:
      'What the mapper gave (roles, groups, attribute values) stays; it is no longer taken back.',
  })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Provider or mapper not found' })
  async remove(
    @CurrentRealm() realm: Realm,
    @Param('alias') alias: string,
    @Param('mapperId') mapperId: string,
  ) {
    await this.mappers.remove(realm, alias, mapperId);
  }
}
