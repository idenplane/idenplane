import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiSecurity,
  ApiResponse,
  ApiQuery,
} from '@nestjs/swagger';
import type { Realm } from '@prisma/client';
import { IsOptional, IsString, IsIn, MaxLength } from 'class-validator';
import { UsersService } from './users.service.js';
import { CreateUserDto } from './dto/create-user.dto.js';
import { UpdateUserDto } from './dto/update-user.dto.js';
import { SetPasswordDto } from './dto/set-password.dto.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import { AdminRolesGuard } from '../common/guards/admin-roles.guard.js';
import { RequireAdminRoles } from '../common/decorators/require-admin-roles.decorator.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import {
  ApiPagination,
  Pagination,
  PaginationQuery,
  type PageRequest,
  type PaginationOptions,
} from '../common/dto/pagination.dto.js';

/** GET /users: 20 by default, up to 1000; `page`/`limit` are deprecated. */
export const USERS_PAGE: PaginationOptions = {
  defaultMax: 20,
  maxCap: 1000,
  aliases: 'page',
};

/** GET /users/:id/consents/history: 20 by default, up to 100. */
export const CONSENT_HISTORY_PAGE: PaginationOptions = {
  defaultMax: 20,
  maxCap: 100,
  aliases: 'page',
};

class ListUsersQueryDto extends PaginationQuery(USERS_PAGE) {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  username?: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsString()
  firstName?: string;

  @IsOptional()
  @IsString()
  lastName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  q?: string;

  @IsOptional()
  @IsString()
  role?: string;

  @IsOptional()
  @IsString()
  roleClient?: string;

  @IsOptional()
  @IsString()
  group?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  exact?: 'true' | 'false';
}

@ApiTags('Users')
@Controller('admin/realms/:realmName/users')
@UseGuards(RealmGuard, AdminApiKeyGuard, AdminRolesGuard)
@ApiSecurity('admin-api-key')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @ApiOperation({ summary: 'Create a user in a realm' })
  @ApiResponse({ status: 201, description: 'User created successfully' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  create(@CurrentRealm() realm: Realm, @Body() dto: CreateUserDto) {
    return this.usersService.create(realm, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List users in a realm' })
  @ApiResponse({ status: 200, description: 'List of users' })
  @ApiResponse({ status: 400, description: 'Invalid filter, first or max' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiQuery({
    name: 'search',
    required: false,
    description:
      'Free-text search across username, email, firstName, lastName (contains, case-insensitive; the whole value with exact=true)',
  })
  @ApiQuery({
    name: 'username',
    required: false,
    description: 'Filter by username (contains, case-insensitive)',
  })
  @ApiQuery({
    name: 'email',
    required: false,
    description: 'Filter by email (contains, case-insensitive)',
  })
  @ApiQuery({
    name: 'firstName',
    required: false,
    description: 'Filter by first name (contains, case-insensitive)',
  })
  @ApiQuery({
    name: 'lastName',
    required: false,
    description: 'Filter by last name (contains, case-insensitive)',
  })
  @ApiQuery({
    name: 'q',
    required: false,
    description:
      'Custom attribute filters, Keycloak syntax: space-separated key:value pairs that must all match, e.g. `department:sales country:DE`. Quote a value with spaces: `team:"Platform Ops"`. A value matches like the text filters (contains, or the whole value with exact=true), ignoring case.',
  })
  @ApiQuery({
    name: 'role',
    required: false,
    description:
      'Only users who hold this role: a realm role, or with roleClient a role of that client. Counts roles held directly, through groups (and parent groups) and through composite roles, as tokens do. An unknown role matches no one.',
  })
  @ApiQuery({
    name: 'roleClient',
    required: false,
    description: 'The client (client_id or id) whose role `role` names',
  })
  @ApiQuery({
    name: 'group',
    required: false,
    description:
      'Only direct members of this group (by id or name). An unknown group matches no one.',
  })
  @ApiQuery({
    name: 'exact',
    required: false,
    enum: ['true', 'false'],
    description:
      'true: search, username, email, firstName, lastName and q values must match the whole value (still ignoring case). Default false: a part of it.',
  })
  findAll(
    @CurrentRealm() realm: Realm,
    @Query() query: ListUsersQueryDto,
    @Pagination(USERS_PAGE) page: PageRequest,
  ) {
    return this.usersService.findAll(realm, page.first, page.max, {
      search: query.search,
      username: query.username,
      email: query.email,
      firstName: query.firstName,
      lastName: query.lastName,
      q: query.q,
      role: query.role,
      roleClient: query.roleClient,
      group: query.group,
      exact: query.exact === 'true',
    });
  }

  @Get(':userId')
  @ApiOperation({ summary: 'Get a user by ID' })
  @ApiResponse({ status: 200, description: 'User details' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  findOne(@CurrentRealm() realm: Realm, @Param('userId') userId: string) {
    return this.usersService.findById(realm, userId);
  }

  @Put(':userId')
  @ApiOperation({ summary: 'Update a user' })
  @ApiResponse({ status: 200, description: 'User updated successfully' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  update(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Body() dto: UpdateUserDto,
  ) {
    return this.usersService.update(realm, userId, dto);
  }

  @Patch(':userId')
  @ApiOperation({ summary: 'Partially update a user' })
  @ApiResponse({ status: 200, description: 'User updated successfully' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  partialUpdate(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Body() dto: UpdateUserDto,
  ) {
    return this.usersService.update(realm, userId, dto);
  }

  @Delete(':userId')
  @RequireAdminRoles(['super-admin'])
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a user' })
  @ApiResponse({ status: 204, description: 'User deleted successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  remove(@CurrentRealm() realm: Realm, @Param('userId') userId: string) {
    return this.usersService.remove(realm, userId);
  }

  @Put(':userId/reset-password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Set a user password' })
  @ApiResponse({ status: 204, description: 'Password updated successfully' })
  @ApiResponse({ status: 400, description: 'Invalid password' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  resetPassword(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Body() dto: SetPasswordDto,
  ) {
    return this.usersService.setPassword(realm, userId, dto.password);
  }

  @Post(':userId/send-verification-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send or resend verification email to a user' })
  @ApiResponse({ status: 200, description: 'Verification email sent' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async sendVerificationEmail(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
  ) {
    // Anti-enumeration: uniform 200 + body whether the user exists, has no
    // email, or does not exist at all. This is the original closed-#582 shape
    // — a prior pass tried to surface real outcomes (#31) but that necessarily
    // leaks user existence to admin-key holders, so it was reverted.
    try {
      const user = await this.usersService.findById(realm, userId);
      if (user.email) {
        await this.usersService.sendVerificationEmail(
          realm,
          user.id,
          user.email,
        );
      }
    } catch {
      // Swallow not-found (and similar) — do not reveal existence.
    }
    return {
      message: 'If the account exists, a verification email has been sent.',
    };
  }

  @Get(':userId/offline-sessions')
  @ApiOperation({ summary: 'List offline sessions for a user' })
  @ApiResponse({ status: 200, description: 'List of offline sessions' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  getOfflineSessions(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
  ) {
    return this.usersService.getOfflineSessions(realm, userId);
  }

  @Delete(':userId/offline-sessions/:tokenId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke an offline session' })
  @ApiResponse({ status: 204, description: 'Offline session revoked' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User or session not found' })
  revokeOfflineSession(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Param('tokenId') tokenId: string,
  ) {
    return this.usersService.revokeOfflineSession(realm, userId, tokenId);
  }

  @Get(':userId/consents')
  @ApiOperation({ summary: 'List all consents for a user' })
  @ApiResponse({ status: 200, description: 'List of user consents' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  getUserConsents(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
  ) {
    return this.usersService.getUserConsents(realm, userId);
  }

  @Get(':userId/consents/history')
  @ApiOperation({ summary: 'Get consent history for a user' })
  @ApiPagination(CONSENT_HISTORY_PAGE)
  @ApiResponse({ status: 200, description: 'User consent history' })
  @ApiResponse({ status: 400, description: 'Invalid first or max' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  getUserConsentHistory(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Pagination(CONSENT_HISTORY_PAGE) page: PageRequest,
  ) {
    return this.usersService.getUserConsentHistory(realm, userId, page);
  }

  @Delete(':userId/consents')
  @ApiOperation({
    summary:
      "Revoke all of a user's stored consents (after-compromise lockout)",
  })
  @ApiResponse({ status: 200, description: 'Revoked consents count' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  revokeAllUserConsents(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
  ) {
    return this.usersService.revokeUserConsents(realm, userId);
  }

  @Delete(':userId/consents/:clientId')
  @ApiOperation({ summary: "Revoke a user's consent for a single client" })
  @ApiResponse({ status: 200, description: 'Revoked consent count (0 or 1)' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User or client not found' })
  revokeUserConsentForClient(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Param('clientId') clientIdOrUuid: string,
  ) {
    return this.usersService.revokeUserConsents(realm, userId, clientIdOrUuid);
  }
}
