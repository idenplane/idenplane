import { Module } from '@nestjs/common';
import { UsersController } from './users.controller.js';
import { RoleUsersController } from './role-users.controller.js';
import { UsersService } from './users.service.js';
import { ThemeModule } from '../theme/theme.module.js';
import { ConsentModule } from '../consent/consent.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { OrganizationsCoreModule } from '../organizations/organizations-core.module.js';
import { LdapWriteModule } from '../user-federation/ldap-write.module.js';

@Module({
  imports: [
    ThemeModule,
    ConsentModule,
    SessionsModule,
    OrganizationsCoreModule,
    LdapWriteModule,
  ],
  controllers: [UsersController, RoleUsersController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
