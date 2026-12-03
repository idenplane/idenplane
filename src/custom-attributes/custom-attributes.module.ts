import { Module } from '@nestjs/common';
import { LdapWriteModule } from '../user-federation/ldap-write.module.js';
import { CustomAttributesService } from './custom-attributes.service.js';
import {
  CustomAttributesController,
  UserAttributesController,
} from './custom-attributes.controller.js';

@Module({
  imports: [LdapWriteModule],
  controllers: [CustomAttributesController, UserAttributesController],
  providers: [CustomAttributesService],
  exports: [CustomAttributesService],
})
export class CustomAttributesModule {}
