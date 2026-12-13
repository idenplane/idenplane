import { ThemeRenderingModule } from '../theme/theme.module.js';
import { Module } from '@nestjs/common';
import { LoginCoreModule } from '../login/login-core.module.js';
import { AuthFlowRuntimeModule } from '../auth-flow/auth-flow-runtime.module.js';
import { StepUpCoreModule } from '../step-up/step-up-core.module.js';
import { CustomAttributesModule } from '../custom-attributes/custom-attributes.module.js';
import { SamlIdpController } from './saml-idp.controller.js';
import { SamlSpAdminController } from './saml-sp-admin.controller.js';
import { SamlIdpService } from './saml-idp.service.js';
import { SamlMetadataService } from './saml-metadata.service.js';
import { SamlLogoutService } from './saml-logout.service.js';

@Module({
  imports: [
    LoginCoreModule,
    AuthFlowRuntimeModule,
    StepUpCoreModule,
    CustomAttributesModule,
    ThemeRenderingModule,
  ],
  controllers: [SamlIdpController, SamlSpAdminController],
  providers: [SamlIdpService, SamlMetadataService, SamlLogoutService],
  exports: [SamlIdpService, SamlLogoutService],
})
export class SamlModule {}
