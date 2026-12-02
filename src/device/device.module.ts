import { Module } from '@nestjs/common';
import { DeviceController } from './device.controller.js';
import { DeviceService } from './device.service.js';
import { DeviceVerificationService } from './device-verification.service.js';
import { ThemeModule } from '../theme/theme.module.js';
import { CsrfService } from '../common/csrf/csrf.service.js';
import { ClientAuthModule } from '../client-auth/client-auth.module.js';
import { LoginCoreModule } from '../login/login-core.module.js';
import { StepUpCoreModule } from '../step-up/step-up-core.module.js';
import { AuthFlowRuntimeModule } from '../auth-flow/auth-flow-runtime.module.js';

/**
 * The device authorization grant's endpoints (RFC 8628): the device
 * authorization endpoint and the verification pages, which sign the user in
 * through the hosted login (LoginCoreModule: the SSO session; the runtime:
 * custom flow bindings).
 */
@Module({
  imports: [
    ThemeModule,
    ClientAuthModule,
    LoginCoreModule,
    StepUpCoreModule,
    AuthFlowRuntimeModule,
  ],
  controllers: [DeviceController],
  providers: [DeviceService, DeviceVerificationService, CsrfService],
  exports: [DeviceService],
})
export class DeviceModule {}
