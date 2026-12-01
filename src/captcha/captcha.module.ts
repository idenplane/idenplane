import { Module } from '@nestjs/common';
import {
  CaptchaService,
  CAPTCHA_VERIFY_ENDPOINTS,
  DEFAULT_CAPTCHA_VERIFY_ENDPOINTS,
} from './captcha.service.js';
import { LoginCaptchaService } from './login-captcha.service.js';

/**
 * Server-side CAPTCHA verification for self-registration (registration API
 * and hosted page), the hosted sign-in page after failed sign-ins and the
 * hosted forgot-password page. Tests override CAPTCHA_VERIFY_ENDPOINTS to
 * point at a local fake provider.
 */
@Module({
  providers: [
    CaptchaService,
    LoginCaptchaService,
    {
      provide: CAPTCHA_VERIFY_ENDPOINTS,
      useValue: DEFAULT_CAPTCHA_VERIFY_ENDPOINTS,
    },
  ],
  exports: [CaptchaService, LoginCaptchaService],
})
export class CaptchaModule {}
