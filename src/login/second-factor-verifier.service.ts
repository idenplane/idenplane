import { Injectable, Logger } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import {
  MfaService,
  emailOtpBinding,
  webAuthnMfaBinding,
  type SecondFactorInput,
  type VerifiedFactor,
} from '../mfa/mfa.service.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';
import { EventsService } from '../events/events.service.js';
import { LoginEventType } from '../events/event-types.js';
import { MFA_EVENT_METHOD } from '../events/login-event-details.js';

/** A second-factor answer as the sign-in form submits it. */
export interface SecondFactorAnswer {
  /** A code from the authenticator app. */
  code?: string;
  /** A recovery code. */
  recoveryCode?: string;
  /** A code texted to the enrolled phone. */
  smsCode?: string;
  /** A code sent to the user's email address. */
  emailCode?: string;
  /**
   * An assertion of one of the user's passkeys or security keys; `null`
   * for a security-key answer that is not an assertion at all (refused, and
   * counted like a wrong code).
   */
  webauthn?: AuthenticationResponseJSON | null;
}

export type SecondFactorResult =
  | { ok: true; factor: VerifiedFactor }
  /** Too many recent failures: the answer was not checked at all. */
  | { ok: false; reason: 'rate_limited' }
  /**
   * A wrong answer, now recorded. `tooManyAttempts` is true when the user is
   * blocked or close to it, so the page warns instead of inviting a retry.
   */
  | { ok: false; reason: 'invalid'; tooManyAttempts: boolean };

/**
 * Checks a second-factor answer during a sign-in: the per-user rate limit,
 * the factor itself (authenticator code, texted or emailed code, passkey or
 * security key, recovery code), and on failure the failure record (the
 * per-account second-factor lockout) and the MFA error event.
 *
 * Clearing the failures after a successful sign-in is left to the caller
 * ({@link SecondFactorVerifier.recordSuccess}), once the sign-in is known to
 * go ahead.
 */
@Injectable()
export class SecondFactorVerifier {
  private readonly logger = new Logger(SecondFactorVerifier.name);

  constructor(
    private readonly mfaService: MfaService,
    private readonly bruteForceService: BruteForceService,
    private readonly eventsService: EventsService,
  ) {}

  /**
   * @param binding the sign-in's challenge token; a texted or emailed code,
   *   and a WebAuthn assertion, are only accepted for the challenge they
   *   were sent or issued for.
   * @param ip the client address, for the failure record and the event.
   */
  async verify(
    realm: Realm,
    userId: string,
    input: SecondFactorAnswer,
    binding: string,
    ip: string,
    clientId?: string,
  ): Promise<SecondFactorResult> {
    // Check TOTP rate limit before processing
    const rateLimitCheck = await this.bruteForceService.checkTotpRateLimit(
      realm,
      userId,
    );
    if (rateLimitCheck.blocked) {
      this.logger.warn(
        `TOTP rate limit exceeded for user ${userId} in realm ${realm.id}`,
      );
      return { ok: false, reason: 'rate_limited' };
    }

    const answer = SecondFactorVerifier.toInput(realm, input, binding);
    const { verified, factor } = await this.mfaService.verifySecondFactor(
      userId,
      answer,
    );

    if (!verified) {
      // A malformed assertion is refused via an empty code in toInput.
      const attempted = input.webauthn === null ? 'webauthn' : answer.method;
      await this.bruteForceService.recordTotpFailure(realm, userId, ip);
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.MFA_VERIFY_ERROR,
        userId,
        clientId,
        ipAddress: ip,
        error: 'Invalid MFA code',
        details: { method: MFA_EVENT_METHOD[attempted] },
      });
      const remainingCheck = await this.bruteForceService.checkTotpRateLimit(
        realm,
        userId,
      );
      return {
        ok: false,
        reason: 'invalid',
        // remainingAttempts is -1 when brute-force protection is off: there
        // is no limit to warn about then.
        tooManyAttempts:
          remainingCheck.blocked ||
          (remainingCheck.remainingAttempts >= 0 &&
            remainingCheck.remainingAttempts <= 2),
      };
    }

    return { ok: true, factor: factor ?? answer.method };
  }

  /** The factor the form answered with, as MfaService checks it. */
  private static toInput(
    realm: Realm,
    input: SecondFactorAnswer,
    binding: string,
  ): SecondFactorInput & { method: VerifiedFactor } {
    const { code, recoveryCode, smsCode, emailCode, webauthn } = input;
    // Nothing to check: an empty code is refused like a wrong one.
    if (webauthn === null) return { method: 'totp', code: '' };
    if (webauthn) {
      return {
        method: 'webauthn',
        realm,
        response: webauthn,
        binding: webAuthnMfaBinding('login', binding),
      };
    }
    if (smsCode) {
      return {
        method: 'sms',
        code: smsCode,
        realmId: realm.id,
        purpose: 'login',
        binding,
      };
    }
    if (emailCode) {
      return {
        method: 'email',
        code: emailCode,
        realmId: realm.id,
        binding: emailOtpBinding('login', binding),
      };
    }
    if (code) return { method: 'totp', code };
    return { method: 'recovery', code: recoveryCode ?? '' };
  }

  /** Clears the user's failure count once the second factor let them in. */
  async recordSuccess(
    realm: Realm,
    userId: string,
    factor: VerifiedFactor,
    ip?: string,
    clientId?: string,
  ): Promise<void> {
    await this.bruteForceService.resetTotpFailures(realm.id, userId);
    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.MFA_VERIFY,
      userId,
      clientId,
      ipAddress: ip,
      details: { method: MFA_EVENT_METHOD[factor] },
    });
  }
}
