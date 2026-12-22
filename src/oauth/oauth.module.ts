import { Module } from '@nestjs/common';
import { OAuthController } from './oauth.controller.js';
import { OAuthCoreModule } from './oauth-core.module.js';
import { PushedAuthorizationController } from './par.controller.js';
import { ClientAuthModule } from '../client-auth/client-auth.module.js';
import { LoginCoreModule } from '../login/login-core.module.js';
import { LoginFlowModule } from '../login/login-flow.module.js';
import { WebAuthnCoreModule } from '../webauthn/webauthn-core.module.js';
import { StepUpCoreModule } from '../step-up/step-up-core.module.js';
import { ThemeModule } from '../theme/theme.module.js';
import { AuthFlowRuntimeModule } from '../auth-flow/auth-flow-runtime.module.js';
import { RequestObjectService } from './request-object.service.js';
import { DpopModule } from '../dpop/dpop.module.js';

@Module({
  imports: [
    OAuthCoreModule,
    LoginCoreModule,
    LoginFlowModule,
    WebAuthnCoreModule,
    StepUpCoreModule,
    ThemeModule,
    AuthFlowRuntimeModule,
    // The PAR endpoint authenticates clients as the token endpoint does.
    ClientAuthModule,
    // ... and checks DPoP proofs as it does (RFC 9449 §10.1).
    DpopModule,
  ],
  providers: [RequestObjectService],
  controllers: [OAuthController, PushedAuthorizationController],
})
export class OAuthModule {}
