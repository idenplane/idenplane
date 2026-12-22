import {
  Catch,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Realm } from '@prisma/client';
import type { Request, Response } from 'express';
import {
  MFA_CHALLENGE_COOKIE,
  MFA_ENROLLMENT_COOKIE,
} from '../authn-core/cookies.js';
import { HostedCsrfException } from '../common/csrf/csrf.service.js';
import { GlobalExceptionFilter } from '../common/filters/http-exception.filter.js';
import { MfaService } from '../mfa/mfa.service.js';
import { OAuthService } from '../oauth/oauth.service.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import { sendMfaFailure } from './hosted-oauth.js';

/** Browser forms can fail before the factor is verified, e.g. generating a QR code. */
@Catch()
export class HostedMfaErrorFilter implements ExceptionFilter {
  constructor(
    private readonly mfa: MfaService,
    private readonly oauth: OAuthService,
    private readonly theme: ThemeRenderService,
  ) {}

  async catch(error: unknown, host: ArgumentsHost): Promise<void> {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { realm?: Realm }>();
    const res = http.getResponse<Response>();
    const { realm } = req;
    if (!realm || error instanceof HostedCsrfException) {
      return new GlobalExceptionFilter().catch(error, host);
    }
    Logger.warn(
      `Hosted MFA failed in realm ${realm.id}`,
      HostedMfaErrorFilter.name,
    );
    const challenge = /^\/realms\/[^/]+\/totp(?:\/|$)/.test(req.path);
    const cookie = challenge ? MFA_CHALLENGE_COOKIE : MFA_ENROLLMENT_COOKIE;
    const token = (req.cookies as Record<string, string>)?.[cookie];
    const pending = token
      ? await (
          challenge
            ? this.mfa.getMfaChallenge(token)
            : this.mfa.getMfaEnrollment(token)
        ).catch(() => null)
      : null;
    res.clearCookie(cookie, { path: `/realms/${realm.name}` });
    return sendMfaFailure(
      realm,
      res,
      this.theme,
      this.oauth,
      pending?.realmId === realm.id ? pending.oauthParams : undefined,
    );
  }
}
