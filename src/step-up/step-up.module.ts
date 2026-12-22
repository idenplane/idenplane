import { Module } from '@nestjs/common';
import { StepUpController } from './step-up.controller.js';
import { StepUpCoreModule } from './step-up-core.module.js';
import { LoginCoreModule } from '../login/login-core.module.js';
import { WebAuthnCoreModule } from '../webauthn/webauthn-core.module.js';
import { CaptchaModule } from '../captcha/captcha.module.js';
import { EmailOtpModule } from '../auth-flow/email-otp.module.js';

@Module({
  imports: [
    StepUpCoreModule,
    LoginCoreModule,
    WebAuthnCoreModule,
    CaptchaModule,
    EmailOtpModule,
  ],
  controllers: [StepUpController],
})
export class StepUpModule {}
