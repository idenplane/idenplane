import { Module } from '@nestjs/common';
import { OrganizationHomeRealmService } from './organization-home-realm.service.js';

/**
 * What sign-in code needs of organizations (home-realm discovery and
 * automatic membership), without the admin endpoints, so the login pages,
 * the broker, registration and users can import it.
 */
@Module({
  providers: [OrganizationHomeRealmService],
  exports: [OrganizationHomeRealmService],
})
export class OrganizationsCoreModule {}
