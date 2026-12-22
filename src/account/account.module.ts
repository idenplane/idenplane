import { Module } from '@nestjs/common';
import { AccountController } from './account.controller.js';
import { AccountPortalController } from './account-portal.controller.js';
import { AccountPortalService } from './account-portal.service.js';
import { OrganizationInvitationController } from './organization-invitation.controller.js';
import { OrganizationAdminController } from './organization-admin.controller.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { LoginCoreModule } from '../login/login-core.module.js';
import { OAuthCoreModule } from '../oauth/oauth-core.module.js';
import { ThemeModule } from '../theme/theme.module.js';
import { WebAuthnCoreModule } from '../webauthn/webauthn-core.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { LdapWriteModule } from '../user-federation/ldap-write.module.js';
import { DataExportService } from './data-export.service.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { AccountDeletionScheduler } from './account-deletion.scheduler.js';
import { AccountLauncherService } from './account-launcher.service.js';
import { BrokerCoreModule } from '../broker/broker-core.module.js';
import { AuthorizationCoreModule } from '../authorization/authorization-core.module.js';
import { CustomAttributesModule } from '../custom-attributes/custom-attributes.module.js';
import { EmailOtpModule } from '../auth-flow/email-otp.module.js';
import { OrganizationsCoreModule } from '../organizations/organizations-core.module.js';

@Module({
  imports: [
    LoginCoreModule,
    OAuthCoreModule,
    ThemeModule,
    WebAuthnCoreModule,
    SessionsModule,
    LdapWriteModule,
    OrganizationsModule,
    OrganizationsCoreModule,
    BrokerCoreModule,
    AuthorizationCoreModule,
    CustomAttributesModule,
    EmailOtpModule,
  ],
  controllers: [
    AccountController,
    AccountPortalController,
    OrganizationInvitationController,
    OrganizationAdminController,
  ],
  providers: [
    DataExportService,
    AccountDeletionService,
    AccountDeletionScheduler,
    AccountPortalService,
    AccountLauncherService,
  ],
})
export class AccountModule {}
