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
  Req,
  Headers,
  BadRequestException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { isEmail } from 'class-validator';
import {
  ApiTags,
  ApiOperation,
  ApiSecurity,
  ApiResponse,
  ApiBody,
  ApiQuery,
  ApiHeader,
} from '@nestjs/swagger';
import {
  REALM_EXPORT_V2_SCHEMA,
  REALM_IMPORT_RESULT_SCHEMA,
} from './export/realm-export.openapi.js';
import { RealmsService } from './realms.service.js';
import { RealmExportService } from './realm-export.service.js';
import {
  CREDENTIALS_PASSPHRASE_HEADER,
  RealmImportService,
} from './realm-import.service.js';
import { EmailService } from '../email/email.service.js';
import { ThemeService } from '../theme/theme.service.js';
import { ThemeEmailService } from '../theme/theme-email.service.js';
import { CreateRealmDto } from './dto/create-realm.dto.js';
import { UpdateRealmDto } from './dto/update-realm.dto.js';
import { ExportRealmDto } from './dto/export-realm.dto.js';
import { EventsService } from '../events/events.service.js';
import { OperationType, ResourceType } from '../events/event-types.js';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import { AdminRolesGuard } from '../common/guards/admin-roles.guard.js';
import { RequireAdminRoles } from '../common/decorators/require-admin-roles.decorator.js';
import {
  AdminScope,
  AdminSensitiveRead,
} from '../common/decorators/admin-access.decorator.js';
import {
  canReadRealm,
  type AdminPrincipal,
} from '../admin-rbac/admin-access-policy.js';
import { PaginateList } from '../common/dto/pagination.dto.js';

/** Who made an admin request, for the admin event trail. */
function adminUserIdOf(
  req: (Request & { adminUser?: { userId?: string; id?: string } }) | undefined,
): string {
  const admin = req?.adminUser;
  return admin?.userId ?? admin?.id ?? 'api-key';
}

@ApiTags('Realms')
@Controller('admin/realms')
@ApiSecurity('admin-api-key')
@UseGuards(AdminApiKeyGuard, AdminRolesGuard)
export class RealmsController {
  constructor(
    private readonly realmsService: RealmsService,
    private readonly exportService: RealmExportService,
    private readonly importService: RealmImportService,
    private readonly emailService: EmailService,
    private readonly themeService: ThemeService,
    private readonly themeEmail: ThemeEmailService,
    private readonly eventsService: EventsService,
  ) {}

  @Post()
  @AdminScope('global')
  @RequireAdminRoles(['super-admin'])
  @ApiOperation({ summary: 'Create a new realm' })
  @ApiResponse({ status: 201, description: 'Realm created successfully' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden - requires super-admin role',
  })
  create(@Body() dto: CreateRealmDto) {
    return this.realmsService.create(dto);
  }

  /**
   * Every admin may list realms; the list holds only the realms the caller
   * may read (a realm-admin sees its own realms).
   */
  @Get()
  @PaginateList()
  @AdminScope('self')
  @ApiOperation({ summary: 'List the realms the caller may read' })
  @ApiResponse({ status: 200, description: 'List of realms' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async findAll(@Req() req: Request & { adminPrincipal?: AdminPrincipal }) {
    const principal = req.adminPrincipal;
    if (!principal) return [];
    const realms = await this.realmsService.findAll();
    return realms.filter(
      (realm) =>
        realm !== null &&
        typeof realm['id'] === 'string' &&
        typeof realm['name'] === 'string' &&
        canReadRealm(principal, { id: realm['id'], name: realm['name'] }),
    );
  }

  @Get('themes')
  @PaginateList()
  @AdminScope('self')
  @ApiOperation({ summary: 'List available themes' })
  @ApiResponse({ status: 200, description: 'List of available themes' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  getThemes() {
    return this.themeService.getAvailableThemes();
  }

  @Get(':realmName')
  @ApiOperation({ summary: 'Get a realm by name' })
  @ApiResponse({ status: 200, description: 'Realm details' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  findOne(@Param('realmName') realmName: string) {
    return this.realmsService.findByName(realmName);
  }

  @Put(':realmName')
  @RequireAdminRoles(['super-admin'])
  @ApiOperation({ summary: 'Update a realm' })
  @ApiResponse({ status: 200, description: 'Realm updated successfully' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden - requires super-admin role',
  })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  update(@Param('realmName') realmName: string, @Body() dto: UpdateRealmDto) {
    return this.realmsService.update(realmName, dto);
  }

  @Patch(':realmName')
  @RequireAdminRoles(['super-admin'])
  @ApiOperation({ summary: 'Partially update a realm' })
  @ApiResponse({ status: 200, description: 'Realm updated successfully' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden - requires super-admin role',
  })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  partialUpdate(
    @Param('realmName') realmName: string,
    @Body() dto: UpdateRealmDto,
  ) {
    return this.realmsService.update(realmName, dto);
  }

  @Delete(':realmName')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AdminScope('global')
  @RequireAdminRoles(['super-admin'])
  @ApiOperation({ summary: 'Delete a realm' })
  @ApiResponse({ status: 204, description: 'Realm deleted successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden - requires super-admin role',
  })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  remove(@Param('realmName') realmName: string) {
    return this.realmsService.remove(realmName);
  }

  @Get(':realmName/export')
  @AdminScope('global')
  @AdminSensitiveRead()
  @ApiOperation({
    summary: 'Export a realm to JSON',
    description:
      'Exports the realm configuration in format version 2: every realm and client setting, flows and their bindings, scopes, roles, groups and their role mappings, identity providers, federation, certificate trust, organizations, webhooks and the other configuration tables. Never exported: signing keys, user credentials, sessions, tokens and event logs.',
  })
  @ApiQuery({
    name: 'includeUsers',
    required: false,
    type: Boolean,
    description: 'Include users (no password hashes or MFA factors)',
  })
  @ApiQuery({
    name: 'includeSecrets',
    required: false,
    type: Boolean,
    description:
      'Include secrets: client secret hashes, and decrypted SMTP, CAPTCHA, SMS/email provider, identity provider, LDAP, webhook and audit stream credentials',
  })
  @ApiResponse({
    status: 200,
    description: 'Realm export data',
    schema: REALM_EXPORT_V2_SCHEMA,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  exportRealm(
    @Param('realmName') realmName: string,
    @Query('includeUsers') includeUsers?: string,
    @Query('includeSecrets') includeSecrets?: string,
  ) {
    return this.exportService.exportRealm(realmName, {
      includeUsers: includeUsers === 'true',
      includeSecrets: includeSecrets === 'true',
    });
  }

  @Post(':realmName/export')
  @HttpCode(HttpStatus.OK)
  @AdminScope('global')
  @RequireAdminRoles(['super-admin'])
  // Deriving the key costs 128 MiB and a fraction of a second of CPU.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Export a realm to JSON, optionally with encrypted credentials',
    description:
      "Same export as GET, with its options in the body, so a passphrase never appears in a URL or an access log. With `includeCredentials: true` and a `passphrase`, the export also carries the users' password hashes and verified authenticator (TOTP) seeds, encrypted with a key derived from the passphrase (scrypt, AES-256-GCM) in its `credentials` section; users are then always included. Anyone with the file and the passphrase can attempt offline password guessing against the hashes and generate the users' one-time codes: keep both apart and delete the file after the import. Super-admin only; a credentials export is recorded in the admin event trail (even with admin events off).",
  })
  @ApiBody({ type: ExportRealmDto })
  @ApiResponse({
    status: 200,
    description: 'Realm export data',
    schema: REALM_EXPORT_V2_SCHEMA,
  })
  @ApiResponse({
    status: 400,
    description:
      'includeCredentials without a passphrase of 12 or more characters',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden - requires super-admin role',
  })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  async exportRealmWithOptions(
    @Param('realmName') realmName: string,
    @Body() dto: ExportRealmDto,
    @Req() req: Request,
  ) {
    const includeCredentials = dto.includeCredentials === true;
    const result = await this.exportService.exportRealmWithResult(realmName, {
      includeUsers: dto.includeUsers === true,
      includeSecrets: dto.includeSecrets === true,
      ...(includeCredentials
        ? { credentialsPassphrase: dto.passphrase ?? '' }
        : {}),
    });
    if (includeCredentials) {
      await this.eventsService.recordAdminEvent({
        realmId: result.realmId,
        adminUserId: adminUserIdOf(req),
        operationType: OperationType.CREATE,
        resourceType: ResourceType.REALM,
        resourcePath: `/admin/realms/${realmName}/export`,
        representation: {
          action: 'export-credentials',
          includeSecrets: dto.includeSecrets === true,
          usersWithCredentials: result.credentialUsers,
        },
        ipAddress: req.ip,
        always: true,
      });
    }
    return result.data;
  }

  @Post('import')
  @AdminScope('global')
  @RequireAdminRoles(['super-admin'])
  @ApiOperation({
    summary: 'Import a realm from JSON',
    description:
      'Imports a realm export (format version 2, or version 1 as before). The whole file is validated first; a 400 lists every problem with its path. The import runs in one transaction: on any failure nothing is created, and with overwrite=true the existing realm is kept. The request body may be up to 10 MB (other endpoints: 100 KB); a larger one gets a 413.',
  })
  @ApiQuery({
    name: 'overwrite',
    required: false,
    type: Boolean,
    description: 'Replace an existing realm of the same name',
  })
  @ApiHeader({
    name: CREDENTIALS_PASSPHRASE_HEADER,
    required: false,
    description:
      'The passphrase the export was made with, when it has an encrypted `credentials` section (includeCredentials). Without it such a file is refused with 400 and `code: "credentials_passphrase_required"`; a wrong one gives 400 and `code: "credentials_passphrase_invalid"`. A credentials import is recorded in the admin event trail.',
  })
  @ApiBody({ schema: REALM_EXPORT_V2_SCHEMA })
  @ApiResponse({
    status: 201,
    description: 'Realm imported successfully',
    schema: REALM_IMPORT_RESULT_SCHEMA,
  })
  @ApiResponse({
    status: 400,
    description:
      'Invalid import data: `errors` lists `{ path, message }` for every problem',
  })
  @ApiResponse({
    status: 409,
    description: 'The realm exists and overwrite is not set',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden - requires super-admin role',
  })
  async importRealm(
    @Body() body: Record<string, unknown>,
    @Query('overwrite') overwrite?: string,
    @Headers(CREDENTIALS_PASSPHRASE_HEADER) passphrase?: string,
    @Req() req?: Request,
  ) {
    const result = await this.importService.importRealm(body, {
      overwrite: overwrite === 'true',
      credentialsPassphrase: passphrase || undefined,
    });
    const credentials = (result as { credentialsImported?: unknown })
      .credentialsImported;
    if (typeof credentials === 'number' && credentials > 0) {
      const realm = await this.realmsService.findByNameRaw(
        (result as { realmName: string }).realmName,
      );
      await this.eventsService.recordAdminEvent({
        realmId: realm.id,
        adminUserId: adminUserIdOf(req),
        operationType: OperationType.CREATE,
        resourceType: ResourceType.REALM,
        resourcePath: '/admin/realms/import',
        representation: {
          action: 'import-credentials',
          overwrite: overwrite === 'true',
          usersWithCredentials: credentials,
        },
        ipAddress: req?.ip,
        always: true,
      });
    }
    return result;
  }

  @Post(':realmName/smtp/test')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Test the email configuration',
    description:
      "Sends a test message to the realm's own sender address through the " +
      'configured email provider.',
  })
  @ApiResponse({ status: 200, description: 'The test message was sent' })
  @ApiResponse({
    status: 400,
    description: 'Email is not configured for this realm',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  @ApiResponse({
    status: 502,
    description:
      'The email provider refused the message or could not be reached. ' +
      'The message names the likely cause; details are in the server log.',
  })
  async testSmtp(@Param('realmName') realmName: string) {
    return this.emailService.sendTestEmail(realmName);
  }

  @Post(':realmName/email/test')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send a test email' })
  @ApiResponse({ status: 200, description: 'The test email was sent' })
  @ApiResponse({
    status: 400,
    description:
      'Missing or invalid "to", or email is not configured for this realm',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  @ApiResponse({
    status: 502,
    description:
      'The email provider refused the message or could not be reached. ' +
      'The message names the likely cause; details are in the server log.',
  })
  async sendTestEmail(
    @Param('realmName') realmName: string,
    @Body('to') to: unknown,
  ) {
    // No TLD required: dev mail catchers (Mailpit, MailHog) take admin@localhost.
    if (typeof to !== 'string' || !isEmail(to, { require_tld: false })) {
      throw new BadRequestException('"to" must be an email address');
    }
    const realm = await this.realmsService.findByName(realmName);
    const subject = this.themeEmail.getSubject(realm, 'testEmailSubject');
    const html = this.themeEmail.renderEmail(realm, 'test-email', {});
    await this.emailService.sendTestMessage(realmName, to, subject, html);
    return { success: true, message: 'Test email sent successfully' };
  }
}
