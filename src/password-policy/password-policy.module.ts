import { Global, Module } from '@nestjs/common';
import { PasswordPolicyService } from './password-policy.service.js';
import { BreachedPasswordService } from './breached-password.service.js';

@Global()
@Module({
  providers: [PasswordPolicyService, BreachedPasswordService],
  exports: [PasswordPolicyService],
})
export class PasswordPolicyModule {}
