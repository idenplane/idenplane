import {
  Controller,
  Get,
  Post,
  Req,
  Body,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedAdmin } from '../admin-rbac/admin-principal.service.js';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { SetupWizardService } from './setup-wizard.service.js';
import {
  SaveAdminAccountDto,
  SaveRealmSettingsDto,
  SaveSmtpConfigDto,
  SaveClientDto,
  SmtpTestDto,
  WizardStatusDto,
  WizardStateDto,
  WizardCompletionDto,
} from './dto/wizard-state.dto.js';
import { wizardSecrets } from './wizard-secrets.js';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import { AdminRolesGuard } from '../common/guards/admin-roles.guard.js';
import { RequireAdminAuth } from '../common/decorators/require-admin-auth.decorator.js';
import { RequireAdminRoles } from '../common/decorators/require-admin-roles.decorator.js';
import { AdminScope } from '../common/decorators/admin-access.decorator.js';

/** Every wizard endpoint, without exception, is for a super-admin only. */
const SUPER_ADMIN = ['super-admin'];

/**
 * The first-run setup wizard.
 *
 * Not under `/admin`, so @RequireAdminAuth() makes AdminApiKeyGuard demand
 * the same credentials as the admin API (an admin JWT or the static admin
 * API key), and every handler requires the super-admin role. The master
 * realm and its admin are seeded on first start, so there is always someone
 * who can sign in to run the wizard. Writes answer 409 once setup is
 * completed or skipped (see SetupWizardService).
 */
@ApiTags('Setup Wizard')
@Controller('setup-wizard')
@AdminScope('global')
@RequireAdminAuth()
@UseGuards(AdminApiKeyGuard, AdminRolesGuard)
@ApiSecurity('admin-api-key')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Missing or invalid admin credentials',
})
@ApiResponse({ status: 403, description: 'The super-admin role is required' })
export class SetupWizardController {
  constructor(private readonly wizardService: SetupWizardService) {}

  @Get('status')
  @RequireAdminRoles(SUPER_ADMIN)
  @ApiOperation({ summary: 'Get wizard status and step information' })
  @ApiResponse({
    status: 200,
    description: 'Wizard status',
    type: WizardStatusDto,
  })
  getStatus() {
    return this.wizardService.getWizardStatus();
  }

  @Get('state')
  @RequireAdminRoles(SUPER_ADMIN)
  @ApiOperation({
    summary: 'Get current wizard state',
    description: 'Never includes a password hash or a client secret.',
  })
  @ApiResponse({
    status: 200,
    description: 'Wizard state',
    type: WizardStateDto,
  })
  async getState() {
    return wizardSecrets.publicState(await this.wizardService.getWizardState());
  }

  @Post('admin-account')
  @RequireAdminRoles(SUPER_ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save admin account (Step 1)' })
  @ApiResponse({
    status: 200,
    description: 'Admin account saved',
    type: WizardStateDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid request' })
  @ApiResponse({ status: 409, description: 'Setup is already complete' })
  async saveAdminAccount(@Body() dto: SaveAdminAccountDto) {
    return wizardSecrets.publicState(
      await this.wizardService.saveAdminAccount(dto),
    );
  }

  @Post('realm-settings')
  @RequireAdminRoles(SUPER_ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save realm settings (Step 2)' })
  @ApiResponse({
    status: 200,
    description: 'Realm settings saved',
    type: WizardStateDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid request or realm already exists',
  })
  @ApiResponse({ status: 409, description: 'Setup is already complete' })
  async saveRealmSettings(@Body() dto: SaveRealmSettingsDto) {
    return wizardSecrets.publicState(
      await this.wizardService.saveRealmSettings(dto),
    );
  }

  @Post('smtp-config')
  @RequireAdminRoles(SUPER_ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Save SMTP configuration (Step 3)',
    description:
      'The password placeholder keeps the saved password only for the same host, port, user and TLS setting.',
  })
  @ApiResponse({
    status: 200,
    description: 'SMTP config saved',
    type: WizardStateDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid SMTP configuration' })
  @ApiResponse({ status: 409, description: 'Setup is already complete' })
  async saveSmtpConfig(@Body() dto: SaveSmtpConfigDto) {
    return wizardSecrets.publicState(
      await this.wizardService.saveSmtpConfig(dto),
    );
  }

  @Post('smtp/skip')
  @RequireAdminRoles(SUPER_ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Skip SMTP and discard saved mail settings (Step 3)',
  })
  @ApiResponse({
    status: 200,
    description: 'SMTP skipped',
    type: WizardStateDto,
  })
  @ApiResponse({ status: 409, description: 'Setup is already complete' })
  async skipSmtp() {
    return wizardSecrets.publicState(await this.wizardService.skipSmtp());
  }

  @Post('smtp/test')
  @RequireAdminRoles(SUPER_ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send a test email with the saved SMTP configuration',
    description:
      'Sends a test message to `to` through the SMTP settings saved in the ' +
      'wizard. Only while setup is open; after setup, use the realm SMTP ' +
      'test in the admin API.',
  })
  @ApiResponse({
    status: 200,
    description: 'The SMTP server accepted the test email',
  })
  @ApiResponse({
    status: 400,
    description: 'SMTP not configured, or `to` is not an email address',
  })
  @ApiResponse({ status: 409, description: 'Setup is already complete' })
  @ApiResponse({
    status: 502,
    description: 'The SMTP server refused the message or could not be reached',
  })
  testSmtp(@Body() dto: SmtpTestDto) {
    return this.wizardService.testSmtp(dto.to);
  }

  @Post('client')
  @RequireAdminRoles(SUPER_ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Save client application (Step 4)',
    description:
      'Save the client ID and redirect URIs. Completion registers a public client with PKCE and no secret.',
  })
  @ApiResponse({
    status: 200,
    description: 'Client settings saved',
    type: WizardStateDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid client configuration or missing realm settings',
  })
  @ApiResponse({ status: 409, description: 'Setup is already complete' })
  async saveClient(@Body() dto: SaveClientDto) {
    return wizardSecrets.publicState(await this.wizardService.saveClient(dto));
  }

  @Post('sdk-generated')
  @RequireAdminRoles(SUPER_ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark SDK step as completed (Step 5)' })
  @ApiResponse({
    status: 200,
    description: 'SDK step marked as completed',
    type: WizardStateDto,
  })
  @ApiResponse({ status: 400, description: 'Required steps incomplete' })
  @ApiResponse({ status: 409, description: 'Setup is already complete' })
  async markSdkGenerated() {
    return wizardSecrets.publicState(
      await this.wizardService.markSdkGenerated(),
    );
  }

  @Post('complete')
  @RequireAdminRoles(SUPER_ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Create the realm, its admin and public client together and close setup',
  })
  @ApiResponse({
    status: 200,
    description: 'Wizard completed successfully',
    type: WizardCompletionDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Cannot complete wizard - required steps incomplete',
  })
  @ApiResponse({
    status: 409,
    description: 'Setup is already complete, or the realm already exists',
  })
  completeWizard(@Req() req: Request & { adminUser?: AuthenticatedAdmin }) {
    return this.wizardService.completeWizard(
      req.adminUser?.userId ?? 'api-key',
      req.ip,
    );
  }

  @Post('skip')
  @RequireAdminRoles(SUPER_ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Discard the draft and permanently skip setup' })
  @ApiResponse({
    status: 200,
    description: 'Wizard skipped',
    type: WizardStateDto,
  })
  @ApiResponse({ status: 409, description: 'Setup is already complete' })
  async skipWizard() {
    return wizardSecrets.publicState(await this.wizardService.skipWizard());
  }

  @Post('reset')
  @RequireAdminRoles(SUPER_ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Clear the answers of a wizard in progress',
    description:
      'Only clears the wizard state; never touches realms, users or ' +
      'clients. Refused once setup is completed or skipped.',
  })
  @ApiResponse({
    status: 200,
    description: 'Wizard answers cleared',
    type: WizardStateDto,
  })
  @ApiResponse({ status: 409, description: 'Setup is already complete' })
  async resetWizard() {
    return wizardSecrets.publicState(await this.wizardService.resetWizard());
  }
}
