import { Module } from '@nestjs/common';
import { SessionsModule } from '../sessions/sessions.module.js';
import { UserFederationController } from './user-federation.controller.js';
import { UserFederationService } from './user-federation.service.js';
import { LdapSyncService } from './ldap-sync.service.js';
import { LdapSyncScheduler } from './ldap-sync.scheduler.js';

@Module({
  imports: [SessionsModule],
  controllers: [UserFederationController],
  providers: [UserFederationService, LdapSyncService, LdapSyncScheduler],
  exports: [UserFederationService],
})
export class UserFederationModule {}
