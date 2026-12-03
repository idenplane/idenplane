import { Module } from '@nestjs/common';
import { OrganizationsController } from './organizations.controller.js';
import { OrganizationsService } from './organizations.service.js';
import { OrganizationAdminPortalService } from './organization-admin-portal.service.js';
import { OrganizationSsoPortalService } from './organization-sso-portal.service.js';
import { ThemeModule } from '../theme/theme.module.js';

@Module({
  imports: [ThemeModule],
  controllers: [OrganizationsController],
  providers: [
    OrganizationsService,
    OrganizationAdminPortalService,
    OrganizationSsoPortalService,
  ],
  exports: [
    OrganizationsService,
    OrganizationAdminPortalService,
    OrganizationSsoPortalService,
  ],
})
export class OrganizationsModule {}
