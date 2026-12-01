import { Module } from '@nestjs/common';
import { AuthorizationService } from './authorization.service.js';
import { SubjectAttributesService } from './subject-attributes.js';
import { AuthzDecisionService } from './authz-decision.service.js';
import { ClientAccessPolicyService } from './client-access-policy.service.js';
import { CustomAttributesModule } from '../custom-attributes/custom-attributes.module.js';

/**
 * The policy decision services, without controllers: imported by the token
 * endpoint and the authorization endpoint for the per-client check at token
 * issuance.
 */
@Module({
  imports: [CustomAttributesModule],
  providers: [
    AuthorizationService,
    SubjectAttributesService,
    AuthzDecisionService,
    ClientAccessPolicyService,
  ],
  exports: [
    AuthorizationService,
    SubjectAttributesService,
    AuthzDecisionService,
    ClientAccessPolicyService,
  ],
})
export class AuthorizationCoreModule {}
