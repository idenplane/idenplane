import {
  Body,
  Controller,
  Get,
  Header,
  Post,
  Put,
  Delete,
  Param,
  Req,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiSecurity,
  ApiResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import {
  MASTER_REALM,
  type AdminPrincipal,
} from '../admin-rbac/admin-access-policy.js';
import { PluginManagerService } from './plugin-manager.service.js';
import { PluginConfigDto } from './plugins.dto.js';
import { AdminScope } from '../common/decorators/admin-access.decorator.js';
import { PaginateList } from '../common/dto/pagination.dto.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { OperationType, ResourceType } from '../events/event-types.js';
import { EventsService } from '../events/events.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

@ApiTags('Plugins')
@Controller('admin/plugins')
@AdminScope('global')
@ApiSecurity('admin-api-key')
export class PluginsController {
  constructor(
    private readonly pluginManager: PluginManagerService,
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
  ) {}

  @Get()
  @PaginateList()
  @ApiOperation({ summary: 'List all installed plugins' })
  @ApiResponse({
    status: 200,
    description: 'Array of installed plugin descriptors',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  async list() {
    try {
      return await this.pluginManager.listPlugins();
    } catch {
      // If the plugin subsystem failed to initialise (e.g. no plugins directory),
      // return an empty list rather than a 500 so the admin UI stays functional.
      return [];
    }
  }

  @Get(':name')
  @ApiOperation({ summary: 'Get details for a specific plugin' })
  @ApiResponse({ status: 200, description: 'Plugin descriptor' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({ status: 404, description: 'Plugin not found' })
  getOne(@Param('name') name: string) {
    return this.pluginManager.getPlugin(name);
  }

  @Get(':name/config')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read the configuration of an installed plugin' })
  @ApiResponse({
    status: 200,
    description: 'Current settings, or an empty object when unset',
    type: PluginConfigDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Plugin read access required' })
  @ApiResponse({ status: 404, description: 'Plugin not found' })
  async getConfig(@Param('name') name: string): Promise<PluginConfigDto> {
    const { config } = await this.pluginManager.getPlugin(name);
    return { config: config ?? {} };
  }

  @Put(':name/config')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Replace all settings of an installed plugin' })
  @ApiResponse({ status: 204, description: 'Configuration replaced' })
  @ApiResponse({
    status: 400,
    description: 'Invalid or oversized configuration',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Plugin write access required' })
  @ApiResponse({ status: 404, description: 'Plugin not found' })
  async replaceConfig(
    @Param('name') name: string,
    @Body() body: PluginConfigDto,
    @Req() req: Request & { adminPrincipal: AdminPrincipal },
  ): Promise<void> {
    // Global routes have no realm for AdminEventInterceptor. Record only
    // the target and actor, never the free-form configuration.
    const master = await this.prisma.realm.findUniqueOrThrow({
      where: { name: MASTER_REALM },
      select: { id: true },
    });
    await this.pluginManager.replaceConfig(name, body.config);
    await this.events.recordAdminEvent({
      realmId: master.id,
      adminUserId: req.adminPrincipal.userId,
      ipAddress: resolveClientIp(req),
      operationType: OperationType.UPDATE,
      resourceType: ResourceType.PLUGIN,
      resourcePath: `plugins/${encodeURIComponent(name)}/config`,
      always: true,
    });
  }

  @Post(':name/enable')
  @ApiOperation({ summary: 'Enable a plugin' })
  @ApiResponse({ status: 201, description: 'Plugin enabled' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({ status: 404, description: 'Plugin not found' })
  enable(@Param('name') name: string) {
    return this.pluginManager.enablePlugin(name);
  }

  @Post(':name/disable')
  @ApiOperation({ summary: 'Disable a plugin' })
  @ApiResponse({ status: 201, description: 'Plugin disabled' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({ status: 404, description: 'Plugin not found' })
  disable(@Param('name') name: string) {
    return this.pluginManager.disablePlugin(name);
  }

  @Delete(':name')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Uninstall a plugin' })
  @ApiResponse({ status: 204, description: 'Plugin uninstalled' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({ status: 404, description: 'Plugin not found' })
  async remove(@Param('name') name: string): Promise<void> {
    await this.pluginManager.uninstallPlugin(name);
  }
}
