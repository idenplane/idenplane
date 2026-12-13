import { Module } from '@nestjs/common';
import { RegistrationModule } from '../registration/registration.module.js';
import { LoginController } from './login.controller.js';
import { LoginCoreModule } from './login-core.module.js';
import { LoginFlowModule } from './login-flow.module.js';
import { OAuthCoreModule } from '../oauth/oauth-core.module.js';
import { ThemeModule } from '../theme/theme.module.js';
import { CustomAttributesModule } from '../custom-attributes/custom-attributes.module.js';
import { AuthFlowRuntimeModule } from '../auth-flow/auth-flow-runtime.module.js';
import { CaptchaModule } from '../captcha/captcha.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { LdapWriteModule } from '../user-federation/ldap-write.module.js';
import { OrganizationsCoreModule } from '../organizations/organizations-core.module.js';
import { MagicLinkModule } from '../magic-link/magic-link.module.js';
import { EmailOtpModule } from '../auth-flow/email-otp.module.js';
import { WebAuthnCoreModule } from '../webauthn/webauthn-core.module.js';
import { PasswordlessLoginController } from './passwordless-login.controller.js';
import { PasswordlessLoginService } from './passwordless-login.service.js';

@Module({
  imports: [
    LoginCoreModule,
    RegistrationModule,
    LoginFlowModule,
    OAuthCoreModule,
    ThemeModule,
    CustomAttributesModule,
    AuthFlowRuntimeModule,
    CaptchaModule,
    SessionsModule,
    LdapWriteModule,
    OrganizationsCoreModule,
    MagicLinkModule,
    EmailOtpModule,
    WebAuthnCoreModule,
  ],
  controllers: [LoginController, PasswordlessLoginController],
  providers: [PasswordlessLoginService],
})
export class LoginModule {}
