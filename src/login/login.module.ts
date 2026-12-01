import { Module } from '@nestjs/common';
import { LoginController } from './login.controller.js';
import { LoginCoreModule } from './login-core.module.js';
import { LoginFlowModule } from './login-flow.module.js';
import { OAuthCoreModule } from '../oauth/oauth-core.module.js';
import { ThemeModule } from '../theme/theme.module.js';
import { CustomAttributesModule } from '../custom-attributes/custom-attributes.module.js';
import { AuthFlowRuntimeModule } from '../auth-flow/auth-flow-runtime.module.js';
import { CaptchaModule } from '../captcha/captcha.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { OrganizationsCoreModule } from '../organizations/organizations-core.module.js';

@Module({
  imports: [
    LoginCoreModule,
    LoginFlowModule,
    OAuthCoreModule,
    ThemeModule,
    CustomAttributesModule,
    AuthFlowRuntimeModule,
    CaptchaModule,
    SessionsModule,
    OrganizationsCoreModule,
  ],
  controllers: [LoginController],
})
export class LoginModule {}
