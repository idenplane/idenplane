import { Module } from '@nestjs/common';
import { BrokerService } from './broker.service.js';
import { BrokerMappersService } from './broker-mappers.service.js';
import { SamlBrokerService } from './saml/saml-broker.service.js';
import { IdentityProvidersModule } from '../identity-providers/identity-providers.module.js';
import { OrganizationsCoreModule } from '../organizations/organizations-core.module.js';
import { RolesModule } from '../roles/roles.module.js';
import { GroupsModule } from '../groups/groups.module.js';
import { CustomAttributesModule } from '../custom-attributes/custom-attributes.module.js';
import { LdapWriteModule } from '../user-federation/ldap-write.module.js';

/**
 * The identity-broker service without its endpoints, so the flow runtime
 * (a `social` step) can use it while the broker's controller calls the
 * runtime, without a module cycle.
 */
@Module({
  imports: [
    IdentityProvidersModule,
    OrganizationsCoreModule,
    RolesModule,
    GroupsModule,
    CustomAttributesModule,
    LdapWriteModule,
  ],
  providers: [BrokerService, BrokerMappersService, SamlBrokerService],
  exports: [BrokerService, SamlBrokerService],
})
export class BrokerCoreModule {}
