import { Module } from '@nestjs/common';
import { AccountController } from './account.controller.js';
import { OrganizationInvitationController } from './organization-invitation.controller.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { LoginCoreModule } from '../login/login-core.module.js';
import { ThemeModule } from '../theme/theme.module.js';
import { WebAuthnCoreModule } from '../webauthn/webauthn-core.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { DataExportService } from './data-export.service.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { AccountDeletionScheduler } from './account-deletion.scheduler.js';

@Module({
  imports: [
    LoginCoreModule,
    ThemeModule,
    WebAuthnCoreModule,
    SessionsModule,
    OrganizationsModule,
  ],
  controllers: [AccountController, OrganizationInvitationController],
  providers: [
    DataExportService,
    AccountDeletionService,
    AccountDeletionScheduler,
  ],
})
export class AccountModule {}
