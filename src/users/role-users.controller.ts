import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import {
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Realm } from '@prisma/client';
import { IsIn, IsOptional } from 'class-validator';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import {
  Pagination,
  PaginationQuery,
  type PageRequest,
} from '../common/dto/pagination.dto.js';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import {
  RateLimitByIp,
  RateLimitGuard,
} from '../rate-limit/rate-limit.guard.js';
import { USERS_PAGE } from './dto/users-pagination.js';
import { UsersService } from './users.service.js';

class ListRoleUsersQueryDto extends PaginationQuery(USERS_PAGE) {
  @IsOptional()
  @IsIn(['true', 'false'])
  effective?: 'true' | 'false';
}

@ApiTags('Roles')
@Controller('admin/realms/:realmName/roles/:roleName/users')
@UseGuards(RealmGuard, AdminApiKeyGuard, RateLimitGuard)
@RateLimitByIp()
@ApiSecurity('admin-api-key')
export class RoleUsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'List users who hold a realm role' })
  @ApiQuery({
    name: 'effective',
    required: false,
    enum: ['true', 'false'],
    description: 'Include roles inherited through groups and composite roles.',
  })
  @ApiResponse({ status: 200, description: 'List of users and total count' })
  @ApiResponse({ status: 400, description: 'Invalid effective, first or max' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Realm role not found' })
  findRoleUsers(
    @CurrentRealm() realm: Realm,
    @Param('roleName') roleName: string,
    @Query() query: ListRoleUsersQueryDto,
    @Pagination(USERS_PAGE) page: PageRequest,
  ) {
    return this.usersService.findRoleUsers(
      realm,
      roleName,
      page.first,
      page.max,
      query.effective === 'true',
    );
  }
}
