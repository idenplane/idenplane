import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { findUserByLoginName } from '../login/login-identifier.js';
import { CaptchaService } from './captcha.service.js';
import { CAPTCHA_TOKEN_FIELD, isCaptchaProvider } from './captcha-config.js';
import { serverText } from '../theme/server-messages.js';

/** What a CAPTCHA that is required and missing or wrong answers on sign-in. */
export const LOGIN_CAPTCHA_FAILED_MESSAGE = serverText('msgInvalidCredentials');

/** What sign-in answers when a required CAPTCHA cannot be verified. */
export const LOGIN_CAPTCHA_UNAVAILABLE_MESSAGE = serverText(
  'msgSignInUnavailable',
);

/** What the forgot-password page answers when its CAPTCHA cannot be verified. */
export const RESET_CAPTCHA_UNAVAILABLE_MESSAGE = serverText(
  'msgPasswordResetUnavailable',
);

/** reCAPTCHA v3 actions of the hosted pages (letters, `/` and `_` only). */
export const CAPTCHA_ACTION_LOGIN = 'login';
export const CAPTCHA_ACTION_RESET_PASSWORD = 'reset_password';

/**
 * A required sign-in CAPTCHA could not be verified (incomplete realm
 * configuration or unreachable provider). Its message is meant for the user.
 */
export class LoginCaptchaUnavailableException extends ServiceUnavailableException {
  constructor() {
    super(LOGIN_CAPTCHA_UNAVAILABLE_MESSAGE);
  }
}

/**
 * The hostname the hosted pages are served under (BASE_URL), which a
 * provider's answer must name. An unparsable BASE_URL gives '', which no
 * answer matches, so verification fails closed.
 */
export function hostedPageHostname(
  baseUrl: string = process.env['BASE_URL'] ?? 'http://localhost:3000',
): string {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return '';
  }
}

/** The CAPTCHA answer a hosted form posted, read from the provider's field. */
export function captchaTokenFrom(
  realm: Pick<Realm, 'captchaProvider'>,
  body: object,
): unknown {
  // The field follows the realm's provider, never whichever field the
  // request happens to send.
  if (!isCaptchaProvider(realm.captchaProvider)) return undefined;
  return (body as Record<string, unknown>)[
    CAPTCHA_TOKEN_FIELD[realm.captchaProvider]
  ];
}

/**
 * CAPTCHA on the hosted sign-in page, required only after failed sign-ins
 * (`captchaOnLogin`), so a person who signs in normally never sees it.
 *
 * - Failures are the brute-force protection's own records (`login_failures`):
 *   a CAPTCHA is required once the client IP, or the account the username
 *   names, has `captchaLoginAfterFailures` of them within `failureResetTime`.
 *   Failures against unknown usernames count for the IP. A successful
 *   sign-in clears the account's failures, as it always has.
 * - When it is not required, nothing is verified and no provider is called.
 * - A required CAPTCHA that is missing or refused answers like a wrong
 *   password ("Invalid credentials") and is not counted as a password
 *   failure: the password is never checked.
 * - It fails closed, like registration: when the provider cannot be reached
 *   or the realm's provider settings are incomplete, a sign-in that needs a
 *   CAPTCHA is refused with a "temporarily unavailable" message.
 *
 * The password grant cannot show a CAPTCHA and is not affected: it stays
 * governed by the per-account and per-IP lockouts.
 */
@Injectable()
export class LoginCaptchaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly captcha: CaptchaService,
  ) {}

  /**
   * Whether a sign-in from `ip` for the account `userId` (null: none, or an
   * unknown username) must solve a CAPTCHA. No database query when the realm
   * has CAPTCHA on sign-in off.
   */
  async isRequired(
    realm: Realm,
    ip: string | null | undefined,
    userId: string | null,
  ): Promise<boolean> {
    if (!realm.captchaOnLogin) return false;
    const threshold = Math.max(realm.captchaLoginAfterFailures, 1);
    const since = new Date(
      Date.now() - Math.max(realm.failureResetTime, 1) * 1000,
    );
    if (ip && ip !== 'unknown') {
      const fromIp = await this.prisma.loginFailure.count({
        where: { realmId: realm.id, ipAddress: ip, failedAt: { gte: since } },
        take: threshold,
      });
      if (fromIp >= threshold) return true;
    }
    if (userId) {
      const forAccount = await this.prisma.loginFailure.count({
        where: { realmId: realm.id, userId, failedAt: { gte: since } },
        take: threshold,
      });
      if (forAccount >= threshold) return true;
    }
    return false;
  }

  /**
   * {@link isRequired} for the account a sign-in form names (a username or
   * an email address), looked up like the sign-in does.
   */
  async isRequiredFor(
    realm: Realm,
    ip: string | null | undefined,
    loginName: string | null | undefined,
  ): Promise<boolean> {
    if (!realm.captchaOnLogin) return false;
    const user =
      typeof loginName === 'string' && loginName
        ? await findUserByLoginName(this.prisma, realm.id, loginName)
        : null;
    return this.isRequired(realm, ip, user?.id ?? null);
  }

  /**
   * {@link enforce} for the account a sign-in form names (a username or an
   * email address), looked up like the sign-in does. No query when the
   * realm has CAPTCHA on sign-in off.
   */
  async enforceFor(
    realm: Realm,
    ip: string | null | undefined,
    loginName: string | null | undefined,
    token: unknown,
    expectedHostname: string,
  ): Promise<void> {
    if (!realm.captchaOnLogin) return;
    const user =
      typeof loginName === 'string' && loginName
        ? await findUserByLoginName(this.prisma, realm.id, loginName)
        : null;
    await this.enforce(realm, ip, user?.id ?? null, token, expectedHostname);
  }

  /**
   * Resolves when the sign-in needs no CAPTCHA or `token` verifies. Throws
   * `401 Invalid credentials` for a missing or refused token, and
   * {@link LoginCaptchaUnavailableException} when it cannot be verified.
   */
  async enforce(
    realm: Realm,
    ip: string | null | undefined,
    userId: string | null,
    token: unknown,
    expectedHostname: string,
  ): Promise<void> {
    if (!(await this.isRequired(realm, ip, userId))) return;
    try {
      await this.captcha.verifyToken(realm, token, {
        action: CAPTCHA_ACTION_LOGIN,
        remoteIp: ip ?? undefined,
        expectedHostname,
        unavailableMessage: LOGIN_CAPTCHA_UNAVAILABLE_MESSAGE,
      });
    } catch (err) {
      if (err instanceof BadRequestException) {
        throw new UnauthorizedException(LOGIN_CAPTCHA_FAILED_MESSAGE);
      }
      if (err instanceof ServiceUnavailableException) {
        throw new LoginCaptchaUnavailableException();
      }
      throw err;
    }
  }
}
