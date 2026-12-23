import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Query,
  Body,
  Param,
  Res,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiSecurity,
  ApiResponse,
} from '@nestjs/swagger';
import type { Realm } from '@prisma/client';
import type { Response } from 'express';
import { EventsService } from './events.service.js';
import { MFA_EVENT_METHOD } from './login-event-details.js';
import { AuditExportService } from './audit-export.service.js';
import { AuditStreamsService } from './audit-streams.service.js';
import { auditStreamSecrets } from './audit-stream-secrets.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { ExportEventsQueryDto } from './dto/export-events.dto.js';
import {
  CreateAuditStreamDto,
  UpdateAuditStreamDto,
} from './dto/audit-stream.dto.js';
import { RequireAdminRoles } from '../common/decorators/require-admin-roles.decorator.js';
import {
  ApiPagination,
  Pagination,
  type PageRequest,
  PaginateList,
} from '../common/dto/pagination.dto.js';
import { EVENTS_EXPORT_PAGE, EVENTS_PAGE } from './events-pagination.js';

@ApiTags('Events')
@Controller('admin/realms/:realmName')
@UseGuards(RealmGuard)
@ApiSecurity('admin-api-key')
export class EventsController {
  constructor(
    private readonly eventsService: EventsService,
    private readonly auditExportService: AuditExportService,
    private readonly auditStreamsService: AuditStreamsService,
  ) {}

  // ─── Login events ──────────────────────────────────────

  @Get('events')
  @ApiOperation({
    summary: 'Query login events',
    description:
      'LOGIN records the satisfied level in details.acr and the methods in details.amr (an array, empty when unknown). ' +
      `MFA_VERIFY and MFA_VERIFY_ERROR record details.method (${Object.values(MFA_EVENT_METHOD).join(', ')}) and the authorization request’s clientId when present. ` +
      'Older events may have null details.',
  })
  @ApiPagination(EVENTS_PAGE)
  @ApiResponse({ status: 200, description: 'List of login events' })
  @ApiResponse({ status: 400, description: 'Invalid first or max' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  getLoginEvents(
    @CurrentRealm() realm: Realm,
    @Pagination(EVENTS_PAGE) page: PageRequest,
    @Query('type') type?: string,
    @Query('userId') userId?: string,
    @Query('clientId') clientId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    return this.eventsService.queryLoginEvents({
      realmId: realm.id,
      type,
      userId,
      clientId,
      dateFrom: dateFrom ? new Date(dateFrom) : undefined,
      dateTo: dateTo ? new Date(dateTo) : undefined,
      first: page.first,
      max: page.max,
    });
  }

  @Delete('events')
  @RequireAdminRoles(['super-admin'])
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Clear login events' })
  @ApiResponse({ status: 204, description: 'Login events cleared' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  clearLoginEvents(@CurrentRealm() realm: Realm) {
    return this.eventsService.clearLoginEvents(realm.id);
  }

  @Get('events/login/export')
  @ApiOperation({
    summary: 'Export login events as JSON or CSV',
    description:
      'Includes the same details as the login event list. CSV encodes details as JSON in one field.',
  })
  @ApiResponse({ status: 200, description: 'Login events export file' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async exportLoginEvents(
    @CurrentRealm() realm: Realm,
    @Query() query: ExportEventsQueryDto,
    @Pagination(EVENTS_EXPORT_PAGE) page: PageRequest,
    @Res() res: Response,
  ) {
    // Do NOT call res.flushHeaders() here: flushing commits the response with
    // whatever headers are set at that moment (none), making it impossible for
    // the export service to set Content-Type / Content-Disposition afterwards.
    // The export service writes all headers before streaming data, so no
    // early flush is necessary.
    await this.auditExportService.exportLoginEvents(
      {
        realmId: realm.id,
        format: query.format,
        dateFrom: query.dateFrom ? new Date(query.dateFrom) : undefined,
        dateTo: query.dateTo ? new Date(query.dateTo) : undefined,
        eventType: query.eventType,
        userId: query.userId,
        clientId: query.clientId,
        ipAddress: query.ipAddress,
        offset: page.first,
        limit: page.max,
      },
      res,
    );
  }

  // ─── Admin events ─────────────────────────────────────

  @Get('admin-events')
  @ApiOperation({ summary: 'Query admin events' })
  @ApiPagination(EVENTS_PAGE)
  @ApiResponse({
    status: 200,
    description: 'List of admin events including actorName',
  })
  @ApiResponse({ status: 400, description: 'Invalid first or max' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  getAdminEvents(
    @CurrentRealm() realm: Realm,
    @Pagination(EVENTS_PAGE) page: PageRequest,
    @Query('operationType') operationType?: string,
    @Query('resourceType') resourceType?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    return this.eventsService.queryAdminEvents({
      realmId: realm.id,
      operationType,
      resourceType,
      dateFrom: dateFrom ? new Date(dateFrom) : undefined,
      dateTo: dateTo ? new Date(dateTo) : undefined,
      first: page.first,
      max: page.max,
    });
  }

  @Get('admin-events/verify')
  @ApiOperation({
    summary: "Verify the realm's admin event hash chain",
    description:
      'Every admin event is chained to the one before it by a SHA-256 hash. This walks the chain from its anchor (where retention or a clear cut it) to its head and reports the first row that was changed (modified), deleted, inserted or reordered (linkage), and rows missing at the end (truncated). pending counts events not hashed yet (the backfill of events recorded before 0.23.0). Keep head.hash somewhere else to catch a rewrite of the whole chain.',
  })
  @ApiResponse({
    status: 200,
    description: 'The verification result (ok, checked, firstBreak, head)',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  verifyAdminEvents(@CurrentRealm() realm: Realm) {
    return this.eventsService.verifyAdminEvents(realm.id);
  }

  @Get('events/admin/export')
  @ApiOperation({
    summary: 'Export admin events as JSON or CSV',
    description: 'Includes actorName alongside the recorded adminUserId.',
  })
  @ApiResponse({ status: 200, description: 'Admin events export file' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async exportAdminEvents(
    @CurrentRealm() realm: Realm,
    @Query() query: ExportEventsQueryDto,
    @Pagination(EVENTS_EXPORT_PAGE) page: PageRequest,
    @Res() res: Response,
  ) {
    // Do NOT call res.flushHeaders() here — same reason as exportLoginEvents.
    await this.auditExportService.exportAdminEvents(
      {
        realmId: realm.id,
        format: query.format,
        dateFrom: query.dateFrom ? new Date(query.dateFrom) : undefined,
        dateTo: query.dateTo ? new Date(query.dateTo) : undefined,
        eventType: query.eventType,
        userId: query.userId,
        clientId: query.clientId,
        ipAddress: query.ipAddress,
        offset: page.first,
        limit: page.max,
      },
      res,
    );
  }

  // ─── Audit log streams ────────────────────────────────

  @Post('audit-streams')
  @ApiOperation({ summary: 'Create an audit log stream destination' })
  @ApiResponse({ status: 201, description: 'Audit stream created' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async createStream(
    @CurrentRealm() realm: Realm,
    @Body() dto: CreateAuditStreamDto,
  ) {
    return auditStreamSecrets.redact(
      await this.auditStreamsService.create(realm, dto),
    );
  }

  @Get('audit-streams')
  @PaginateList()
  @ApiOperation({ summary: 'List audit log streams for a realm' })
  @ApiResponse({ status: 200, description: 'List of audit streams' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async listStreams(@CurrentRealm() realm: Realm) {
    return (await this.auditStreamsService.findAll(realm)).map((s) =>
      auditStreamSecrets.redact(s),
    );
  }

  @Get('audit-streams/:id')
  @ApiOperation({ summary: 'Get a single audit log stream' })
  @ApiResponse({ status: 200, description: 'Audit stream details' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Audit stream not found' })
  async getStream(@CurrentRealm() realm: Realm, @Param('id') id: string) {
    return auditStreamSecrets.redact(
      await this.auditStreamsService.findOne(realm, id),
    );
  }

  @Put('audit-streams/:id')
  @ApiOperation({ summary: 'Update an audit log stream' })
  @ApiResponse({ status: 200, description: 'Audit stream updated' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Audit stream not found' })
  async updateStream(
    @CurrentRealm() realm: Realm,
    @Param('id') id: string,
    @Body() dto: UpdateAuditStreamDto,
  ) {
    return auditStreamSecrets.redact(
      await this.auditStreamsService.update(realm, id, dto),
    );
  }

  @Delete('audit-streams/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete an audit log stream' })
  @ApiResponse({ status: 204, description: 'Audit stream deleted' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Audit stream not found' })
  removeStream(@CurrentRealm() realm: Realm, @Param('id') id: string) {
    return this.auditStreamsService.remove(realm, id);
  }
}
