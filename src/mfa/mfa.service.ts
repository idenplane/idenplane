import {
  ConflictException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import * as OTPAuth from 'otpauth';
import * as QRCode from 'qrcode';
import { Interval } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { RedisService } from '../redis/redis.service.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';
import { SmsOtpService, type SmsOtpPurpose } from '../sms/sms-otp.service.js';
import { EmailOtpService } from '../auth-flow/email-otp.service.js';
import { WebAuthnService } from '../webauthn/webauthn.service.js';
import type { Realm, UserCredential } from '@prisma/client';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { totpSecret } from './totp-secret.js';
import { membershipRequiresMfa } from './membership-mfa.js';
import {
  generateRecoveryCode,
  isLegacyRecoveryCode,
  isOldFormatRecoveryCodeHash,
  legacyRecoveryCodeHash,
  normalizeRecoveryCode,
  RECOVERY_CODE_COUNT,
  RECOVERY_CODE_WRAPPED_PREFIX,
  recoveryCodeHash,
} from './recovery-codes.js';

/**
 * Second factors stored as a `UserCredential` row of this type: an
 * authenticator app, a phone for texted codes, email codes.
 */
export const CREDENTIAL_FACTOR_TYPES = ['totp', 'sms', 'email'] as const;
export type CredentialFactorType = (typeof CREDENTIAL_FACTOR_TYPES)[number];

/**
 * Every kind of second factor, in the order a sign-in offers them. A
 * `webauthn` factor is any passkey or security key of the user, while the
 * realm has passkeys on and counts them as a second factor
 * (`webAuthnMfaEnabled`).
 */
export const SECOND_FACTOR_TYPES = [
  ...CREDENTIAL_FACTOR_TYPES,
  'webauthn',
] as const;
export type SecondFactorType = (typeof SECOND_FACTOR_TYPES)[number];

/** The realm settings that decide whether passkeys count as a second factor. */
export type WebAuthnMfaRealm = Pick<
  Realm,
  'webAuthnEnabled' | 'webAuthnMfaEnabled'
>;

/** Whether the realm counts passkeys and security keys as a second factor. */
export function webAuthnCountsAsSecondFactor(
  realm: WebAuthnMfaRealm | null | undefined,
): boolean {
  return !!realm?.webAuthnEnabled && !!realm.webAuthnMfaEnabled;
}

/** Which factor satisfied a second-factor check. */
export type VerifiedFactor = SecondFactorType | 'recovery';

/**
 * A second-factor answer.
 * - `totp`, `recovery`, `sms`, `email`: the user said which kind of code
 *   it is.
 * - `otp`: a single code field (token API, step-up API, auth flows) — tried
 *   as an authenticator code, then as a recovery code.
 * - `webauthn`: an assertion of one of the user's passkeys or security keys.
 */
export type SecondFactorInput =
  | { method: 'totp' | 'recovery' | 'otp'; code: string }
  | {
      method: 'sms';
      code: string;
      realmId: string;
      purpose: Exclude<SmsOtpPurpose, 'enroll'>;
      /** The token of the flow the code was sent for. */
      binding: string;
    }
  | {
      method: 'email';
      code: string;
      realmId: string;
      /** The handle the code was sent for (see emailOtpBinding). */
      binding: string;
    }
  | {
      method: 'webauthn';
      realm: Realm;
      response: AuthenticationResponseJSON;
      /** The handle the WebAuthn challenge was issued for. */
      binding: string;
    };

/**
 * The handle an emailed second-factor code is bound to: the sign-in's
 * challenge token (`login`), a step-up's MFA token (`step_up`) or an
 * enrolment (`enroll`). Prefixed so a code sent for one can never answer
 * another.
 */
export function emailOtpBinding(
  purpose: 'login' | 'step_up' | 'enroll',
  token: string,
): string {
  return `mfa-${purpose}:${token}`;
}

/** The WebAuthn challenge handle of a second-factor check (see emailOtpBinding). */
export function webAuthnMfaBinding(
  purpose: 'login' | 'step_up',
  token: string,
): string {
  return `mfa-${purpose}:${token}`;
}

const TOTP_SETUP_TTL_MS = 15 * 60 * 1000;

/** Server-side continuation shared by hosted MFA challenges and enrolment. */
export interface PendingMfa {
  userId: string;
  realmId: string;
  /** A hosted step-up must finish against the same live SSO session. */
  stepUpSessionId?: string;
  oauthParams?: Record<string, string>;
  /** RFC 8176 methods of the first factor; absent means a password. */
  primaryAmr?: string[];
  /** "Remember me" from the first factor, applied when the session is created. */
  rememberMe?: boolean;
}

interface MfaChallengeData extends PendingMfa {
  clientId?: string;
}

/** Only unlocks factor setup. A verified enrolment can resume sign-in once. */
export interface MfaEnrollmentData extends PendingMfa {
  /** Set once the user has activated a second factor with this enrolment. */
  verified?: boolean;
  /** Which factor was enrolled (absent on older rows: TOTP). */
  factor?: SecondFactorType;
  /**
   * Set when the enrolment is a detour of a custom-flow login transaction:
   * finishing it resumes that transaction instead of the built-in login.
   */
  authnTxnId?: string;
}

/** Distinguish a client's pending request from a standalone hosted login. */
export function hasPendingAuthorization(
  enrollment: MfaEnrollmentData,
): boolean {
  const params = enrollment.oauthParams;
  return !!params?.['client_id'] && !!params['redirect_uri'];
}

export { MFA_ENROLLMENT_COOKIE } from '../authn-core/cookies.js';
export const MFA_ENROLLMENT_TTL_SECONDS = 15 * 60;

/** TTL in seconds for a used TOTP code entry — covers the full ±1-step window (3 periods × 30s). */
const TOTP_USED_CODE_TTL_SECONDS = 90;

/**
 * How long a used code stays claimed for a factor with this period: its
 * whole ±1-step window. Factors imported from Keycloak can have 60-second
 * codes, which stay valid for three minutes.
 */
export function usedTotpCodeTtlSeconds(period: number): number {
  return Math.max(TOTP_USED_CODE_TTL_SECONDS, 3 * period);
}

/** Rate limiting for MFA challenge creation */
const MFA_CHALLENGE_RATE_LIMIT_MAX_REQUESTS = 5;
const MFA_CHALLENGE_RATE_LIMIT_WINDOW_SECONDS = 300;

@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);

  private readonly usedTotpCodes = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly bruteForceService?: BruteForceService,
    @Optional() private readonly smsOtp?: SmsOtpService,
    @Optional() private readonly emailOtp?: EmailOtpService,
    @Optional() private readonly webAuthn?: WebAuthnService,
  ) {}

  /**
   * Claims a TOTP code for this user: true if this call is the first to use
   * it within its window, false if it was already used.
   *
   * The claim is the database write itself, on the unique (user, code hash)
   * index, so two concurrent submissions of the same code (on one process or
   * on several) cannot both succeed. A row whose window has passed but that
   * the cleanup job has not deleted yet is taken over by a conditional
   * update, so a code that comes round again later still works.
   */
  private async claimTotpCode(
    userId: string,
    code: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    const key = `totp:used:${userId}:${code}`;
    const codeHash = this.crypto.sha256(code);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

    try {
      await this.prisma.usedTotpCode.create({
        data: { userId, codeHash, expiresAt },
      });
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err;
      const { count } = await this.prisma.usedTotpCode.updateMany({
        where: { userId, codeHash, expiresAt: { lte: now } },
        data: { expiresAt, createdAt: now },
      });
      if (count === 0) return false;
    }

    // Fast-path copies, so a replay is refused before the database is asked.
    if (this.redis?.isAvailable()) {
      try {
        await this.redis.set(key, '1', ttlSeconds);
        return true;
      } catch (err) {
        this.logger.warn(
          `Failed to store used TOTP code in Redis: ${(err as Error).message}`,
        );
      }
    }
    this.usedTotpCodes.set(key, expiresAt.getTime());
    return true;
  }

  private async isTotpCodeUsed(userId: string, code: string): Promise<boolean> {
    const key = `totp:used:${userId}:${code}`;
    const codeHash = this.crypto.sha256(code);

    if (this.redis?.isAvailable()) {
      try {
        if (await this.redis.exists(key)) return true;
      } catch {
        // Fall through to other checks
      }
    }

    const memExpiry = this.usedTotpCodes.get(key);
    if (memExpiry !== undefined) {
      if (Date.now() > memExpiry) {
        this.usedTotpCodes.delete(key);
        return false;
      }
      return true;
    }

    try {
      const record = await this.prisma.usedTotpCode.findFirst({
        where: { userId, codeHash, expiresAt: { gt: new Date() } },
      });
      if (record) {
        if (this.redis?.isAvailable()) {
          await this.redis
            .set(key, '1', TOTP_USED_CODE_TTL_SECONDS)
            .catch(() => {});
        }
        return true;
      }
    } catch (err) {
      this.logger.warn(
        `Failed to check DB for used TOTP code: ${(err as Error).message}`,
      );
    }

    return false;
  }

  async setupTotp(
    userId: string,
    realmName: string,
    username: string,
    renew = false,
  ) {
    const where = { userId_type: { userId, type: 'totp' } };
    let credential = await this.prisma.userCredential.findUnique({ where });
    while (
      !credential ||
      renew ||
      credential.createdAt.getTime() <= Date.now() - TOTP_SETUP_TTL_MS
    ) {
      if (credential?.verified) {
        throw new ConflictException(
          'Two-factor authentication is already enabled',
        );
      }
      const secret = new OTPAuth.Secret({ size: 20 });
      const data = {
        secretKey: totpSecret.forCreate(this.crypto, secret.base32),
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
        verified: false,
        createdAt: new Date(),
      };
      if (credential) {
        const { count } = await this.prisma.userCredential.updateMany({
          where: {
            id: credential.id,
            verified: false,
            secretKey: credential.secretKey,
          },
          data,
        });
        if (count === 1) {
          credential = { ...credential, ...data };
          break;
        }
      } else {
        try {
          credential = await this.prisma.userCredential.create({
            data: { userId, type: 'totp', ...data },
          });
          break;
        } catch (err) {
          if (
            !(err instanceof Prisma.PrismaClientKnownRequestError) ||
            err.code !== 'P2002'
          ) {
            throw err;
          }
        }
      }
      // A concurrent setup or activation won the write.
      credential = await this.prisma.userCredential.findUnique({ where });
    }
    if (credential.verified) {
      throw new ConflictException(
        'Two-factor authentication is already enabled',
      );
    }

    const secret = totpSecret.base32(this.crypto, credential);
    const totp = new OTPAuth.TOTP({
      issuer: `Idenplane (${realmName})`,
      label: username,
      algorithm: credential.algorithm,
      digits: credential.digits,
      period: credential.period,
      secret: OTPAuth.Secret.fromBase32(secret),
    });
    const otpauthUrl = totp.toString();
    const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl);

    return {
      secret,
      qrCodeDataUrl,
      otpauthUrl,
    };
  }

  async verifyAndActivateTotp(
    userId: string,
    code: string,
    options: { expires?: boolean } = {},
  ): Promise<string[] | null> {
    const credential = await this.prisma.userCredential.findUnique({
      where: { userId_type: { userId, type: 'totp' } },
    });

    const recent =
      options.expires === false
        ? null
        : new Date(Date.now() - TOTP_SETUP_TTL_MS);
    if (
      !credential ||
      credential.verified ||
      (recent && credential.createdAt <= recent)
    ) {
      return null;
    }

    // Claim before making the credential usable, so a concurrent sign-in
    // cannot use the activation code in between the two writes.
    if (!(await this.validateAndClaimTotp(credential, code))) return null;

    const { count } = await this.prisma.userCredential.updateMany({
      where: {
        id: credential.id,
        verified: false,
        secretKey: credential.secretKey,
        ...(recent ? { createdAt: { gt: recent } } : {}),
      },
      data: { verified: true },
    });
    if (count !== 1) return null;

    // First factor enrolled: issue recovery codes. If another factor already
    // gave the user codes, keep them (an empty list means "unchanged").
    return (await this.ensureRecoveryCodes(userId)) ?? [];
  }

  async verifyTotp(userId: string, code: string): Promise<boolean> {
    const credential = await this.prisma.userCredential.findUnique({
      where: { userId_type: { userId, type: 'totp' } },
    });

    if (!credential || !credential.verified) return false;

    // Replay-attack prevention: reject codes already used within the window.
    if (await this.isTotpCodeUsed(userId, code)) {
      this.logger.warn(
        `Replay attack detected: TOTP code reuse for user ${userId}`,
      );
      return false;
    }

    return this.validateAndClaimTotp(credential, code);
  }

  private async validateAndClaimTotp(
    credential: UserCredential,
    code: string,
  ): Promise<boolean> {
    const { userId } = credential;
    const totp = new OTPAuth.TOTP({
      secret: OTPAuth.Secret.fromBase32(
        totpSecret.base32(this.crypto, credential),
      ),
      algorithm: credential.algorithm,
      digits: credential.digits,
      period: credential.period,
    });

    const delta = totp.validate({ token: code, window: 1 });
    if (delta === null) return false;

    // Claim the code so it cannot be replayed within the TOTP window; a
    // concurrent request that claimed it first wins and this one is refused.
    if (
      !(await this.claimTotpCode(
        userId,
        code,
        usedTotpCodeTtlSeconds(credential.period),
      ))
    ) {
      this.logger.warn(
        `Replay attack detected: concurrent TOTP code reuse for user ${userId}`,
      );
      return false;
    }
    return true;
  }

  /**
   * Claims one of the user's unused recovery codes. Accepts a 0.11.0 code
   * and a pre-0.11.0 one (plain or rewrapped hash); see recovery-codes.ts.
   */
  async verifyRecoveryCode(userId: string, code: string): Promise<boolean> {
    const normalized = normalizeRecoveryCode(code);
    if (!normalized) return false;
    const legacy = isLegacyRecoveryCode(normalized)
      ? legacyRecoveryCodeHash(this.crypto, normalized)
      : null;
    const candidates = [recoveryCodeHash(this.crypto, normalized)];
    if (legacy) candidates.push(legacy);

    // The conditional update is the claim: two concurrent requests with the
    // same code can't both see `used: false` and both succeed.
    const { count } = await this.prisma.recoveryCode.updateMany({
      where: { userId, codeHash: { in: candidates }, used: false },
      data: { used: true },
    });
    if (count > 0) return true;
    if (!legacy) return false;

    // A pre-0.11.0 code whose hash has been rewrapped in Argon2id. Only
    // input in that 8-hex shape gets here, so a random guess costs no
    // Argon2 work; a user has at most RECOVERY_CODE_COUNT codes.
    const wrapped = await this.prisma.recoveryCode.findMany({
      where: {
        userId,
        used: false,
        codeHash: { startsWith: RECOVERY_CODE_WRAPPED_PREFIX },
      },
      select: { id: true, codeHash: true },
    });
    for (const row of wrapped) {
      const argon = row.codeHash.slice(RECOVERY_CODE_WRAPPED_PREFIX.length);
      if (await this.crypto.verifyPassword(argon, legacy)) {
        const claimed = await this.prisma.recoveryCode.updateMany({
          where: { id: row.id, codeHash: row.codeHash, used: false },
          data: { used: true },
        });
        return claimed.count > 0;
      }
    }
    return false;
  }

  /**
   * How many unused recovery codes the user has, and whether any of them
   * is a pre-0.11.0 code the user should replace.
   */
  async getRecoveryCodeStatus(
    userId: string,
  ): Promise<{ remaining: number; oldFormat: boolean }> {
    const rows = await this.prisma.recoveryCode.findMany({
      where: { userId, used: false },
      select: { codeHash: true },
    });
    return {
      remaining: rows.length,
      oldFormat: rows.some((r) => isOldFormatRecoveryCodeHash(r.codeHash)),
    };
  }

  /**
   * Issue recovery codes unless the user still has unused ones. Returns the
   * new codes, or null when the existing codes were kept.
   */
  async ensureRecoveryCodes(userId: string): Promise<string[] | null> {
    const unused = await this.prisma.recoveryCode.count({
      where: { userId, used: false },
    });
    if (unused > 0) return null;
    return this.generateRecoveryCodes(userId);
  }

  /** Replaces the user's recovery codes with RECOVERY_CODE_COUNT new ones. */
  async generateRecoveryCodes(userId: string): Promise<string[]> {
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () =>
      generateRecoveryCode(),
    );
    await this.prisma.$transaction([
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
      this.prisma.recoveryCode.createMany({
        data: codes.map((code) => ({
          userId,
          codeHash: recoveryCodeHash(this.crypto, code),
        })),
      }),
    ]);
    return codes;
  }

  /** Remove the authenticator app. Recovery codes go with the last factor. */
  async disableTotp(userId: string): Promise<void> {
    await this.prisma.userCredential.deleteMany({
      where: { userId, type: 'totp' },
    });
    await this.deleteRecoveryCodesIfNoFactorLeft(userId);
  }

  /** Remove the SMS phone. Recovery codes go with the last factor. */
  async disableSms(userId: string): Promise<void> {
    await this.prisma.userCredential.deleteMany({
      where: { userId, type: 'sms' },
    });
    await this.prisma.otpAttempt.deleteMany({ where: { userId } });
    await this.deleteRecoveryCodesIfNoFactorLeft(userId);
  }

  /**
   * Turn on email codes as a second factor, once the user has entered a code
   * sent to their address. The codes go to whatever verified address the
   * user has at sign-in time.
   */
  async enableEmail(userId: string): Promise<void> {
    await this.prisma.userCredential.upsert({
      where: { userId_type: { userId, type: 'email' } },
      create: { userId, type: 'email', secretKey: '', verified: true },
      update: { verified: true },
    });
  }

  /** Whether the user turned on email codes as a second factor. */
  async isEmailEnabled(userId: string): Promise<boolean> {
    const credential = await this.prisma.userCredential.findUnique({
      where: { userId_type: { userId, type: 'email' } },
    });
    return !!credential?.verified;
  }

  /** Turn off email codes. Recovery codes go with the last factor. */
  async disableEmail(userId: string): Promise<void> {
    await this.prisma.userCredential.deleteMany({
      where: { userId, type: 'email' },
    });
    await this.deleteRecoveryCodesIfNoFactorLeft(userId);
  }

  /**
   * Remove every second factor stored as a credential and the recovery
   * codes (admin reset). Passkeys are removed apart (WebAuthnService).
   */
  async disableAllFactors(userId: string): Promise<void> {
    await this.prisma.userCredential.deleteMany({
      where: { userId, type: { in: [...CREDENTIAL_FACTOR_TYPES] } },
    });
    await this.prisma.otpAttempt.deleteMany({ where: { userId } });
    await this.prisma.recoveryCode.deleteMany({ where: { userId } });
  }

  private async deleteRecoveryCodesIfNoFactorLeft(userId: string) {
    if ((await this.getEnrolledFactors(userId)).length === 0) {
      await this.prisma.recoveryCode.deleteMany({ where: { userId } });
    }
  }

  /**
   * The user's verified second factors. Passkeys and security keys count
   * (`webauthn`) only while the user's realm has passkeys on and counts
   * them as a second factor (webAuthnMfaEnabled).
   */
  async getEnrolledFactors(userId: string): Promise<SecondFactorType[]> {
    const credentials = await this.prisma.userCredential.findMany({
      where: {
        userId,
        verified: true,
        type: { in: [...CREDENTIAL_FACTOR_TYPES] },
      },
      select: { type: true },
    });
    const types = new Set<string>(credentials.map((c) => c.type));
    if (await this.hasWebAuthnFactor(userId)) types.add('webauthn');
    return SECOND_FACTOR_TYPES.filter((t) => types.has(t));
  }

  /**
   * Whether the user has a passkey or security key that counts as a second
   * factor in their realm.
   */
  private async hasWebAuthnFactor(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        realmId: true,
        realm: { select: { webAuthnEnabled: true, webAuthnMfaEnabled: true } },
      },
    });
    if (!user || !webAuthnCountsAsSecondFactor(user.realm)) return false;
    const count = await this.prisma.webAuthnCredential.count({
      where: { userId, realmId: user.realmId },
    });
    return count > 0;
  }

  /**
   * Whether the user has a factor a custom flow's `totp` step can check: an
   * authenticator app or a phone for texted codes. Passkeys have the flow's
   * `webauthn` step, email codes its `email_otp` step.
   */
  async hasFlowCodeFactor(userId: string): Promise<boolean> {
    const factors = await this.getEnrolledFactors(userId);
    return factors.includes('totp') || factors.includes('sms');
  }

  /** Whether the user has an authenticator app set up. */
  async isTotpEnabled(userId: string): Promise<boolean> {
    const credential = await this.prisma.userCredential.findUnique({
      where: { userId_type: { userId, type: 'totp' } },
    });
    return !!credential?.verified;
  }

  /**
   * Whether the user has *any* second factor. Every "must this sign-in pass
   * a second factor?" decision goes through here, so a newly added factor
   * type can never be skipped by a check that only knew about TOTP.
   */
  async isMfaEnabled(userId: string): Promise<boolean> {
    return (await this.getEnrolledFactors(userId)).length > 0;
  }

  /**
   * The one place a second-factor answer is checked. Every entry point (login
   * page, token API, step-up, auth flows) calls this, so they accept exactly
   * the same factors in the same way.
   */
  async verifySecondFactor(
    userId: string,
    input: SecondFactorInput,
  ): Promise<{ verified: boolean; factor?: VerifiedFactor }> {
    if (input.method === 'webauthn') {
      return this.verifyWebAuthnFactor(userId, input);
    }
    const code = typeof input.code === 'string' ? input.code.trim() : '';
    if (!code) return { verified: false };

    switch (input.method) {
      case 'totp':
        return (await this.verifyTotp(userId, code))
          ? { verified: true, factor: 'totp' }
          : { verified: false };
      case 'recovery':
        return (await this.verifyRecoveryCode(userId, code))
          ? { verified: true, factor: 'recovery' }
          : { verified: false };
      case 'otp':
        if (await this.verifyTotp(userId, code)) {
          return { verified: true, factor: 'totp' };
        }
        return (await this.verifyRecoveryCode(userId, code))
          ? { verified: true, factor: 'recovery' }
          : { verified: false };
      case 'email': {
        if (!this.emailOtp) return { verified: false };
        // Only for a user who turned email codes on: a code mailed some
        // other way never answers a second-factor check.
        if (!(await this.isEmailEnabled(userId))) return { verified: false };
        const result = await this.emailOtp.verify({
          realmId: input.realmId,
          userId,
          binding: input.binding,
          code,
        });
        return result.ok
          ? { verified: true, factor: 'email' }
          : { verified: false };
      }
      case 'sms': {
        if (!this.smsOtp) return { verified: false };
        const result = await this.smsOtp.verifyCode({
          realmId: input.realmId,
          userId,
          purpose: input.purpose,
          binding: input.binding,
          code,
        });
        return result.ok
          ? { verified: true, factor: 'sms' }
          : { verified: false };
      }
      default:
        return { verified: false };
    }
  }

  /**
   * A passkey or security key as the second factor: it must be one of this
   * user's, in a realm that counts it as a second factor, and answer the
   * challenge issued for `binding`. A wrong or foreign assertion is a
   * failed check (the caller records it like a wrong code).
   */
  private async verifyWebAuthnFactor(
    userId: string,
    input: Extract<SecondFactorInput, { method: 'webauthn' }>,
  ): Promise<{ verified: boolean; factor?: VerifiedFactor }> {
    if (!this.webAuthn || !webAuthnCountsAsSecondFactor(input.realm)) {
      return { verified: false };
    }
    try {
      const { user } = await this.webAuthn.verifyAuthentication(
        input.realm,
        input.response,
        input.binding,
        undefined,
        userId,
      );
      return user.id === userId
        ? { verified: true, factor: 'webauthn' }
        : { verified: false };
    } catch (err) {
      this.logger.warn(
        `WebAuthn second factor refused for user ${userId}: ${(err as Error).message}`,
      );
      return { verified: false };
    }
  }

  async isMfaRequired(realm: Realm, userId: string): Promise<boolean> {
    if (await this.isMfaPolicyRequired(realm, userId)) return true;
    return this.isMfaEnabled(userId);
  }

  /**
   * Whether a policy makes a second factor mandatory for the user, so a
   * user without one must enrol at sign-in and may not remove the last
   * one: the realm's `mfaRequired`, or an organization, group or effective
   * realm role with `requireMfa` on.
   */
  async isMfaPolicyRequired(realm: Realm, userId: string): Promise<boolean> {
    if (realm.mfaRequired) return true;
    return membershipRequiresMfa(this.prisma, realm.id, userId);
  }

  private static readonly MAX_MFA_ATTEMPTS = 5;

  async createMfaChallenge(
    userId: string,
    realmId: string,
    oauthParams?: Record<string, string>,
    clientId?: string,
    primaryAmr?: string[],
    rememberMe?: boolean,
    stepUpSessionId?: string,
  ): Promise<string> {
    const windowStart = new Date(
      Date.now() - MFA_CHALLENGE_RATE_LIMIT_WINDOW_SECONDS * 1000,
    );
    const recentChallenges = await this.prisma.pendingAction.count({
      where: {
        type: 'mfa_challenge',
        data: { path: ['userId'], equals: userId },
        createdAt: { gte: windowStart },
      },
    });

    if (recentChallenges >= MFA_CHALLENGE_RATE_LIMIT_MAX_REQUESTS) {
      throw new Error(
        `Rate limit exceeded: too many MFA challenge requests. Please try again later.`,
      );
    }

    const token = this.crypto.generateSecret(32);
    const tokenHash = this.crypto.sha256(token);

    const challengeData: MfaChallengeData = {
      userId,
      realmId,
      stepUpSessionId,
      clientId,
      oauthParams,
      primaryAmr,
      rememberMe,
    };
    await this.prisma.pendingAction.create({
      data: {
        tokenHash,
        type: 'mfa_challenge',
        data: challengeData as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000), // 5 min TTL
      },
    });

    return token;
  }

  async validateMfaChallenge(challengeToken: string): Promise<{
    userId: string;
    realmId: string;
    clientId?: string;
    oauthParams?: Record<string, string>;
    primaryAmr?: string[];
    rememberMe?: boolean;
  } | null> {
    const tokenHash = this.crypto.sha256(challengeToken);

    const action = await this.prisma.pendingAction.findUnique({
      where: { tokenHash },
    });

    if (!action || action.type !== 'mfa_challenge') return null;
    if (action.expiresAt < new Date()) {
      await this.prisma.pendingAction.delete({ where: { id: action.id } });
      return null;
    }

    // Consume the challenge (one-time use)
    await this.prisma.pendingAction.delete({ where: { id: action.id } });

    const data = action.data as unknown as MfaChallengeData;
    return {
      userId: data.userId,
      realmId: data.realmId,
      clientId: data.clientId,
      oauthParams: data.oauthParams,
      primaryAmr: data.primaryAmr,
      rememberMe: data.rememberMe,
    };
  }

  /**
   * Reads a live challenge without spending an attempt — for showing the
   * second-factor page or sending an SMS code, never for accepting an answer.
   */
  async getMfaChallenge(challengeToken: string): Promise<{
    userId: string;
    realmId: string;
    clientId?: string;
    oauthParams?: Record<string, string>;
  } | null> {
    const action = await this.prisma.pendingAction.findUnique({
      where: { tokenHash: this.crypto.sha256(challengeToken) },
    });
    if (!action || action.type !== 'mfa_challenge') return null;
    if (action.expiresAt < new Date()) return null;
    if (action.attempts >= MfaService.MAX_MFA_ATTEMPTS) return null;
    const data = action.data as unknown as MfaChallengeData;
    return {
      userId: data.userId,
      realmId: data.realmId,
      clientId: data.clientId,
      oauthParams: data.oauthParams,
    };
  }

  /**
   * Validates the challenge without consuming it, increments attempt counter.
   * Returns null if challenge is invalid, expired, or max attempts exceeded.
   */
  async validateMfaChallengeWithAttemptCheck(
    challengeToken: string,
  ): Promise<MfaChallengeData | null> {
    const tokenHash = this.crypto.sha256(challengeToken);

    // Spend one attempt atomically before anything is checked. A
    // read-then-write counter would let parallel requests all read the same
    // count and get far more than MAX_MFA_ATTEMPTS guesses.
    const { count } = await this.prisma.pendingAction.updateMany({
      where: {
        tokenHash,
        type: 'mfa_challenge',
        expiresAt: { gt: new Date() },
        attempts: { lt: MfaService.MAX_MFA_ATTEMPTS },
      },
      data: { attempts: { increment: 1 } },
    });

    if (count === 0) {
      // Unknown, expired or out of attempts: drop it and force a new sign-in.
      const { count: deleted } = await this.prisma.pendingAction.deleteMany({
        where: { tokenHash, type: 'mfa_challenge' },
      });
      if (deleted > 0) {
        this.logger.warn(
          'MFA challenge expired or exceeded max attempts; discarded',
        );
      }
      return null;
    }

    const action = await this.prisma.pendingAction.findUnique({
      where: { tokenHash },
    });
    if (!action) return null;
    return action.data as unknown as MfaChallengeData;
  }

  /**
   * Consumes (deletes) a challenge token after successful verification.
   */
  /**
   * Claims the challenge after a correct answer. Returns false when another
   * request already claimed it (e.g. the same code submitted twice at once),
   * in which case the caller must not complete the sign-in a second time.
   */
  async consumeMfaChallenge(challengeToken: string): Promise<boolean> {
    const tokenHash = this.crypto.sha256(challengeToken);
    const { count } = await this.prisma.pendingAction.deleteMany({
      where: { tokenHash, type: 'mfa_challenge' },
    });
    return count === 1;
  }

  // ── Required-MFA enrolment ────────────────────────────────

  async createMfaEnrollment(
    data: Omit<MfaEnrollmentData, 'verified'>,
  ): Promise<string> {
    const token = this.crypto.generateSecret(32);
    await this.prisma.pendingAction.create({
      data: {
        tokenHash: this.crypto.sha256(token),
        type: 'mfa_enrollment',
        data: { ...data, verified: false },
        expiresAt: new Date(Date.now() + MFA_ENROLLMENT_TTL_SECONDS * 1000),
      },
    });
    return token;
  }

  /** The pending enrolment for `token`, or null if unknown or expired. */
  async getMfaEnrollment(token: string): Promise<MfaEnrollmentData | null> {
    const action = await this.prisma.pendingAction.findUnique({
      where: { tokenHash: this.crypto.sha256(token) },
    });
    if (!action || action.type !== 'mfa_enrollment') return null;
    if (action.expiresAt < new Date()) return null;
    return action.data as unknown as MfaEnrollmentData;
  }

  /** Cancel competes with Continue for the same single-use enrolment. */
  async cancelMfaEnrollment(
    token: string,
    realmId: string,
  ): Promise<MfaEnrollmentData | null> {
    const enrollment = await this.getMfaEnrollment(token);
    if (
      enrollment?.realmId !== realmId ||
      !hasPendingAuthorization(enrollment)
    ) {
      return null;
    }
    const { count } = await this.prisma.pendingAction.deleteMany({
      where: {
        tokenHash: this.crypto.sha256(token),
        type: 'mfa_enrollment',
        expiresAt: { gt: new Date() },
      },
    });
    return count === 1 ? enrollment : null;
  }

  /** Record that a second factor was activated through this enrolment. */
  async markMfaEnrollmentVerified(
    token: string,
    factor: SecondFactorType = 'totp',
  ): Promise<void> {
    const tokenHash = this.crypto.sha256(token);
    const action = await this.prisma.pendingAction.findUnique({
      where: { tokenHash },
    });
    if (!action || action.type !== 'mfa_enrollment') return;
    const data = action.data as unknown as MfaEnrollmentData;
    await this.prisma.pendingAction.update({
      where: { id: action.id },
      data: {
        data: { ...data, verified: true, factor },
      },
    });
  }

  /**
   * Single-use: delete the enrolment and return it, but only if TOTP was
   * activated through it and it has not expired. The delete is the claim, so
   * two concurrent requests cannot both complete the sign-in.
   */
  async consumeVerifiedMfaEnrollment(
    token: string,
  ): Promise<MfaEnrollmentData | null> {
    const action = await this.prisma.pendingAction
      .delete({ where: { tokenHash: this.crypto.sha256(token) } })
      .catch(() => null);
    if (!action || action.type !== 'mfa_enrollment') return null;
    if (action.expiresAt < new Date()) return null;
    const data = action.data as unknown as MfaEnrollmentData;
    return data.verified ? data : null;
  }

  @Interval(60_000)
  async cleanupExpiredActions(): Promise<void> {
    const { count } = await this.prisma.pendingAction.deleteMany({
      where: {
        type: {
          in: [
            'mfa_challenge',
            'mfa_enrollment',
            'sms_enrollment',
            'authn_txn',
          ],
        },
        expiresAt: { lt: new Date() },
      },
    });
    if (count > 0) {
      this.logger.debug(`Cleaned up ${count} expired MFA challenges`);
    }

    const { count: totpCount } = await this.prisma.usedTotpCode.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    if (totpCount > 0) {
      this.logger.debug(`Cleaned up ${totpCount} expired used TOTP codes`);
    }
  }
}
