import { Module } from '@nestjs/common';
import { OAuthController } from './oauth.controller.js';
import { OAuthCoreModule } from './oauth-core.module.js';
import { PushedAuthorizationController } from './par.controller.js';
import { ClientAuthModule } from '../client-auth/client-auth.module.js';
import { LoginCoreModule } from '../login/login-core.module.js';
import { StepUpCoreModule } from '../step-up/step-up-core.module.js';
import { ThemeModule } from '../theme/theme.module.js';
import { AuthFlowRuntimeModule } from '../auth-flow/auth-flow-runtime.module.js';

@Module({
  imports: [
    OAuthCoreModule,
    LoginCoreModule,
    StepUpCoreModule,
    ThemeModule,
    AuthFlowRuntimeModule,
    // The PAR endpoint authenticates clients as the token endpoint does.
    ClientAuthModule,
  ],
  controllers: [OAuthController, PushedAuthorizationController],
})
export class OAuthModule {}
