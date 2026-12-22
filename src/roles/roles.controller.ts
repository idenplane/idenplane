import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiSecurity,
  ApiResponse,
} from '@nestjs/swagger';
import type { Realm } from '@prisma/client';
import { RolesService } from './roles.service.js';
import { CreateRealmRoleDto, CreateRoleDto } from './dto/create-role.dto.js';
import { UpdateRealmRoleDto, UpdateRoleDto } from './dto/update-role.dto.js';
import { AssignRolesDto } from './dto/assign-role.dto.js';
import { CompositeRolesDto } from './dto/composite-roles.dto.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import {
  RateLimitGuard,
  RateLimitByIp,
} from '../rate-limit/rate-limit.guard.js';
import {
  ApiOptionalPagination,
  OptionalPagination,
  PaginateList,
  type PageRequest,
} from '../common/dto/pagination.dto.js';

@ApiTags('Roles')
@Controller('admin/realms/:realmName')
@UseGuards(RealmGuard, AdminApiKeyGuard, RateLimitGuard)
@RateLimitByIp()
@ApiSecurity('admin-api-key')
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  // ─── Realm Roles ────────────────────────────────────────

  @Post('roles')
  @ApiOperation({ summary: 'Create a realm role' })
  @ApiResponse({ status: 201, description: 'Realm role created' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  createRealmRole(
    @CurrentRealm() realm: Realm,
    @Body() dto: CreateRealmRoleDto,
  ) {
    return this.rolesService.createRealmRole(
      realm,
      dto.name,
      dto.description,
      dto.requireMfa,
    );
  }

  @Get('roles')
  @ApiOptionalPagination()
  @ApiOperation({ summary: 'List realm roles' })
  @ApiResponse({ status: 200, description: 'List of realm roles' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  findRealmRoles(
    @CurrentRealm() realm: Realm,
    @OptionalPagination() page?: PageRequest,
  ) {
    return this.rolesService.findRealmRoles(realm, page);
  }

  @Get('roles/:roleName')
  @ApiOperation({ summary: 'Get a realm role by name' })
  @ApiResponse({ status: 200, description: 'Realm role details' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Role not found' })
  findRealmRole(
    @CurrentRealm() realm: Realm,
    @Param('roleName') roleName: string,
  ) {
    return this.rolesService.findByName(realm, roleName);
  }

  @Put('roles/:roleName')
  @ApiOperation({ summary: 'Update a realm role (full replace)' })
  @ApiResponse({ status: 200, description: 'Realm role updated' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Role not found' })
  @ApiResponse({ status: 409, description: 'Role name conflict' })
  updateRealmRole(
    @CurrentRealm() realm: Realm,
    @Param('roleName') roleName: string,
    @Body() dto: UpdateRealmRoleDto,
  ) {
    return this.rolesService.updateRealmRole(realm, roleName, dto);
  }

  @Patch('roles/:roleName')
  @ApiOperation({ summary: 'Partially update a realm role' })
  @ApiResponse({ status: 200, description: 'Realm role updated' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Role not found' })
  @ApiResponse({ status: 409, description: 'Role name conflict' })
  patchRealmRole(
    @CurrentRealm() realm: Realm,
    @Param('roleName') roleName: string,
    @Body() dto: UpdateRealmRoleDto,
  ) {
    return this.rolesService.updateRealmRole(realm, roleName, dto);
  }

  @Delete('roles/:roleName')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a realm role' })
  @ApiResponse({ status: 204, description: 'Realm role deleted' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Role not found' })
  deleteRealmRole(
    @CurrentRealm() realm: Realm,
    @Param('roleName') roleName: string,
  ) {
    return this.rolesService.deleteRealmRole(realm, roleName);
  }

  // ─── Composite Realm Roles ──────────────────────────────

  @Get('roles/:roleName/composites')
  @PaginateList()
  @ApiOperation({
    summary: 'List the roles a realm role contains',
    description:
      'Direct members only, realm and client roles (a client role has `client.clientId`). The role is composite when the list is not empty.',
  })
  @ApiResponse({ status: 200, description: 'Contained roles' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Role not found' })
  getRealmRoleComposites(
    @CurrentRealm() realm: Realm,
    @Param('roleName') roleName: string,
  ) {
    return this.rolesService.getRealmRoleComposites(realm, roleName);
  }

  @Post('roles/:roleName/composites')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Add roles to a realm role (make it composite)',
    description:
      'Whoever holds the role also holds every role it contains, transitively, in tokens, userinfo, introspection and authorization policies. Refused (400) when the change would create a cycle.',
  })
  @ApiResponse({ status: 200, description: 'The roles it now contains' })
  @ApiResponse({ status: 400, description: 'Invalid body, or a cycle' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Role or client not found' })
  addRealmRoleComposites(
    @CurrentRealm() realm: Realm,
    @Param('roleName') roleName: string,
    @Body() dto: CompositeRolesDto,
  ) {
    return this.rolesService.addRealmRoleComposites(realm, roleName, dto);
  }

  @Delete('roles/:roleName/composites')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove roles from a composite realm role' })
  @ApiResponse({ status: 204, description: 'Roles removed' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Role or client not found' })
  removeRealmRoleComposites(
    @CurrentRealm() realm: Realm,
    @Param('roleName') roleName: string,
    @Body() dto: CompositeRolesDto,
  ) {
    return this.rolesService.removeRealmRoleComposites(realm, roleName, dto);
  }

  // ─── Client Roles ──────────────────────────────────────

  @Post('clients/:clientId/roles')
  @ApiOperation({ summary: 'Create a client role' })
  @ApiResponse({ status: 201, description: 'Client role created' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Client not found' })
  createClientRole(
    @CurrentRealm() realm: Realm,
    @Param('clientId') clientId: string,
    @Body() dto: CreateRoleDto,
  ) {
    return this.rolesService.createClientRole(
      realm,
      clientId,
      dto.name,
      dto.description,
    );
  }

  @Get('clients/:clientId/roles')
  @ApiOptionalPagination()
  @ApiOperation({ summary: 'List client roles' })
  @ApiResponse({ status: 200, description: 'List of client roles' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Client not found' })
  findClientRoles(
    @CurrentRealm() realm: Realm,
    @Param('clientId') clientId: string,
    @OptionalPagination() page?: PageRequest,
  ) {
    return this.rolesService.findClientRoles(realm, clientId, page);
  }

  @Get('clients/:clientId/roles/:roleName')
  @ApiOperation({ summary: 'Get a client role by name' })
  @ApiResponse({ status: 200, description: 'Client role details' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Client or role not found' })
  findClientRole(
    @CurrentRealm() realm: Realm,
    @Param('clientId') clientId: string,
    @Param('roleName') roleName: string,
  ) {
    return this.rolesService.findClientRoleByName(realm, clientId, roleName);
  }

  @Put('clients/:clientId/roles/:roleName')
  @ApiOperation({ summary: 'Update a client role (full replace)' })
  @ApiResponse({ status: 200, description: 'Client role updated' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Client or role not found' })
  @ApiResponse({ status: 409, description: 'Role name conflict' })
  updateClientRole(
    @CurrentRealm() realm: Realm,
    @Param('clientId') clientId: string,
    @Param('roleName') roleName: string,
    @Body() dto: UpdateRoleDto,
  ) {
    return this.rolesService.updateClientRole(realm, clientId, roleName, dto);
  }

  @Patch('clients/:clientId/roles/:roleName')
  @ApiOperation({ summary: 'Partially update a client role' })
  @ApiResponse({ status: 200, description: 'Client role updated' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Client or role not found' })
  @ApiResponse({ status: 409, description: 'Role name conflict' })
  patchClientRole(
    @CurrentRealm() realm: Realm,
    @Param('clientId') clientId: string,
    @Param('roleName') roleName: string,
    @Body() dto: UpdateRoleDto,
  ) {
    return this.rolesService.updateClientRole(realm, clientId, roleName, dto);
  }

  @Delete('clients/:clientId/roles/:roleName')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a client role' })
  @ApiResponse({ status: 204, description: 'Client role deleted' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Client or role not found' })
  deleteClientRole(
    @CurrentRealm() realm: Realm,
    @Param('clientId') clientId: string,
    @Param('roleName') roleName: string,
  ) {
    return this.rolesService.deleteClientRole(realm, clientId, roleName);
  }

  // ─── Composite Client Roles ─────────────────────────────

  @Get('clients/:clientId/roles/:roleName/composites')
  @PaginateList()
  @ApiOperation({ summary: 'List the roles a client role contains' })
  @ApiResponse({ status: 200, description: 'Contained roles' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Client or role not found' })
  getClientRoleComposites(
    @CurrentRealm() realm: Realm,
    @Param('clientId') clientId: string,
    @Param('roleName') roleName: string,
  ) {
    return this.rolesService.getClientRoleComposites(realm, clientId, roleName);
  }

  @Post('clients/:clientId/roles/:roleName/composites')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Add roles to a client role (make it composite)',
    description: 'Refused (400) when the change would create a cycle.',
  })
  @ApiResponse({ status: 200, description: 'The roles it now contains' })
  @ApiResponse({ status: 400, description: 'Invalid body, or a cycle' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Client or role not found' })
  addClientRoleComposites(
    @CurrentRealm() realm: Realm,
    @Param('clientId') clientId: string,
    @Param('roleName') roleName: string,
    @Body() dto: CompositeRolesDto,
  ) {
    return this.rolesService.addClientRoleComposites(
      realm,
      clientId,
      roleName,
      dto,
    );
  }

  @Delete('clients/:clientId/roles/:roleName/composites')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove roles from a composite client role' })
  @ApiResponse({ status: 204, description: 'Roles removed' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Client or role not found' })
  removeClientRoleComposites(
    @CurrentRealm() realm: Realm,
    @Param('clientId') clientId: string,
    @Param('roleName') roleName: string,
    @Body() dto: CompositeRolesDto,
  ) {
    return this.rolesService.removeClientRoleComposites(
      realm,
      clientId,
      roleName,
      dto,
    );
  }

  // ─── Effective Roles ────────────────────────────────────

  @Get('users/:userId/role-mappings/effective')
  @ApiOptionalPagination()
  @ApiOperation({
    summary: "A user's effective roles",
    description:
      "Every realm and client role the user holds: assigned directly, through their groups (and those groups' parents) and through composite roles. What their tokens carry in `realm_access` and `resource_access`. Pages cover realm roles first, then client roles ordered by client ID and role name.",
  })
  @ApiResponse({ status: 200, description: 'Realm roles and client roles' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  getUserEffectiveRoles(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @OptionalPagination() page?: PageRequest,
  ) {
    return this.rolesService.getUserEffectiveRoles(realm, userId, page);
  }

  // ─── User Realm Role Assignment ─────────────────────────

  @Post('users/:userId/role-mappings/realm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assign realm roles to a user' })
  @ApiResponse({ status: 200, description: 'Realm roles assigned' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User or role not found' })
  assignRealmRoles(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Body() dto: AssignRolesDto,
  ) {
    return this.rolesService.assignRealmRoles(
      realm,
      userId,
      dto.effectiveNames,
    );
  }

  @Get('users/:userId/role-mappings/realm')
  @PaginateList()
  @ApiOperation({ summary: "List a user's realm roles" })
  @ApiResponse({ status: 200, description: "List of user's realm roles" })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  getUserRealmRoles(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
  ) {
    return this.rolesService.getUserRealmRoles(realm, userId);
  }

  @Delete('users/:userId/role-mappings/realm')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove realm roles from a user' })
  @ApiResponse({ status: 204, description: 'Realm roles removed' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User or role not found' })
  removeUserRealmRoles(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Body() dto: AssignRolesDto,
  ) {
    return this.rolesService.removeUserRealmRoles(
      realm,
      userId,
      dto.effectiveNames,
    );
  }

  // ─── User Client Role Assignment ────────────────────────

  @Post('users/:userId/role-mappings/clients/:clientId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assign client roles to a user' })
  @ApiResponse({ status: 200, description: 'Client roles assigned' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User, client, or role not found' })
  assignClientRoles(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Param('clientId') clientId: string,
    @Body() dto: AssignRolesDto,
  ) {
    return this.rolesService.assignClientRoles(
      realm,
      userId,
      clientId,
      dto.effectiveNames,
    );
  }

  @Get('users/:userId/role-mappings/clients/:clientId')
  @PaginateList()
  @ApiOperation({ summary: "List a user's client roles" })
  @ApiResponse({ status: 200, description: "List of user's client roles" })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User or client not found' })
  getUserClientRoles(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Param('clientId') clientId: string,
  ) {
    return this.rolesService.getUserClientRoles(realm, userId, clientId);
  }

  @Delete('users/:userId/role-mappings/clients/:clientId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove client roles from a user' })
  @ApiResponse({ status: 204, description: 'Client roles removed' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User, client, or role not found' })
  removeUserClientRoles(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Param('clientId') clientId: string,
    @Body() dto: AssignRolesDto,
  ) {
    return this.rolesService.removeUserClientRoles(
      realm,
      userId,
      clientId,
      dto.effectiveNames,
    );
  }
}
