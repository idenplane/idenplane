import { Module } from '@nestjs/common';
import { ThemeModule } from '../theme/theme.module.js';
import { EmailOtpService } from './email-otp.service.js';

/**
 * One-time codes sent by email: the `email_otp` flow step, and email codes
 * as a second factor (sign-in, step-up, enrolment in the account console).
 */
@Module({
  imports: [ThemeModule],
  providers: [EmailOtpService],
  exports: [EmailOtpService],
})
export class EmailOtpModule {}
