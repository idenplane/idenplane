import { Module } from '@nestjs/common';
import { LdapWriteService } from './ldap-write.service.js';

/**
 * LDAP write-back alone (no controller, no scheduler), for the modules that
 * change users: admin users, custom attributes, account and login pages.
 */
@Module({
  providers: [LdapWriteService],
  exports: [LdapWriteService],
})
export class LdapWriteModule {}
