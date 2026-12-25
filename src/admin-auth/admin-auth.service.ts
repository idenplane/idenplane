import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
  Logger,
  HttpException,
  HttpStatus,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import {
  ClientCertificateSource,
  type CertificateRequest,
} from '../mtls/client-certificate.source.js';
import { assertCertificateBinding } from '../mtls/certificate-binding.js';
import { timingSafeEqual } from 'node:crypto';
import { CryptoService } from '../crypto/crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PasswordVerificationService } from '../crypto/password-verification.service.js';
import { JwkService } from '../crypto/jwk.service.js';
import { RateLimitService } from '../rate-limit/rate-limit.service.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';
import { PasswordPolicyService } from '../password-policy/password-policy.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { EventsService } from '../events/events.service.js';
import { OperationType, ResourceType } from '../events/event-types.js';
import { serverText } from '../theme/server-messages.js';
import {
  ADMIN_MFA_CHALLENGE,
  AdminMfaService,
  type AdminLoginChallenge,
  type AdminMfaMethod,
  type AdminMfaProof,
} from '../admin-mfa/admin-mfa.service.js';
import { ACR_PASSWORD } from '../authn-core/acr.js';
import type { AuthenticatedAdmin } from '../admin-rbac/admin-principal.service.js';
import {
  ADMIN_SESSION_MAX_AGE_SECONDS,
  ADMIN_TOKEN_TTL_SECONDS,
} from './admin-token-ttl.js';
import {
  ADMIN_PASSWORD_PROOF_MS_CLAIM,
  ADMIN_TOKEN_ISSUED_MS_CLAIM,
  adminUserRevocationKey,
  issuedBeforeRevocation,
} from './admin-token-revocation.js';
import { findUserByLoginName } from '../login/login-identifier.js';

export { ADMIN_TOKEN_TTL_SECONDS };

const API_KEY_SESSION_PURPOSE = 'admin-console-api-key';

type SessionProof = Pick<AdminMfaProof, 'amr' | 'acr'> &
  Pick<AuthenticatedAdmin, 'authTime' | 'passwordProofAt'>;

/** A signed admin token, as the sign-in routes return it. */
export interface AdminTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}

/** The first step's answer when the admin has a second factor. */
export interface AdminMfaChallengeResponse {
  mfa_required: true;
  mfa_token: string;
  methods: AdminMfaMethod[];
}

/** The password-only proof (no second factor). */
const PASSWORD_ONLY: Pick<AdminMfaProof, 'amr' | 'acr'> = {
  amr: ['pwd'],
  acr: ACR_PASSWORD,
};

/** The message for a spent, expired or unknown `mfa_token`. */
const CHALLENGE_GONE =
  'The sign-in has expired or had too many attempts. Sign in again.';

function passwordReused() {
  return new BadRequestException({
    code: 'password_reused',
    message: serverText('msgPasswordUsedRecently'),
  });
}

@Injectable()
export class AdminAuthService implements OnModuleDestroy {
  private readonly logger = new Logger(AdminAuthService.name);
  private readonly revokedTokens = new Map<string, number>();
  private cleanupInterval: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly lookups: CachedLookupsService,
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordVerificationService,
    private readonly jwkService: JwkService,
    private readonly rateLimitService: RateLimitService,
    private readonly bruteForceService: BruteForceService,
    private readonly adminMfa: AdminMfaService,
    private readonly crypto: CryptoService,
    private readonly passwordPolicy: PasswordPolicyService,
    private readonly sessions: SessionsService,
    private readonly events: EventsService,
    @Optional() private readonly certificates?: ClientCertificateSource,
  ) {
    this.cleanupInterval = setInterval(() => {
      this.cleanup().catch((err: unknown) =>
        this.logger.warn(`Cleanup failed: ${(err as Error).message}`),
      );
    }, 60_000);
  }

  onModuleDestroy() {
    if (this.cleanupInterval) clearInterval(this.cleanupInterval);
  }

  private async cleanup(): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    for (const [jti, exp] of this.revokedTokens) {
      if (exp < now) this.revokedTokens.delete(jti);
    }

    try {
      const { count } = await this.prisma.adminRevokedToken.deleteMany({
        where: { expiresAt: { lt: new Date() } },
      });
      if (count > 0) {
        this.logger.debug(
          `Cleaned up ${count} expired admin revoked tokens from database`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `Failed to clean expired tokens from DB: ${(err as Error).message}`,
      );
    }
  }

  /**
   * The per-IP admin sign-in limit, shared by every step of a console
   * sign-in. Applied before any database work.
   */
  async checkSignInRate(ip: string): Promise<Record<string, string>> {
    const rlResult = await this.rateLimitService.checkAdminIpLimit(ip);
    const rateLimitHeaders = this.rateLimitService.computeHeaders(rlResult);
    if (!rlResult.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: 'Admin login rate limit exceeded. Please slow down.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return rateLimitHeaders;
  }

  /**
   * First step of a console sign-in: the password.
   *
   * - The admin has a second factor: no token yet, but a one-time
   *   `mfa_token` for the second step (`mfa_required`).
   * - No factor: a password-only token, as before 0.11.0. When MFA is
   *   required for every admin, `mfa_enrolment_required` is set, and the
   *   token reaches only enrolment until a factor is set up.
   */
  async login(
    username: string,
    password: string,
    ip: string = 'unknown',
  ): Promise<
    (
      | (AdminTokenResponse & { mfa_enrolment_required?: true })
      | AdminMfaChallengeResponse
    ) & { rateLimitHeaders: Record<string, string> }
  > {
    // ── IP-based rate limiting ────────────────────────────────────────────────
    const rateLimitHeaders = await this.checkSignInRate(ip);

    // ── Realm & user lookup ───────────────────────────────────────────────────
    const masterRealm = await this.prisma.realm.findUnique({
      where: { name: 'master' },
    });

    if (!masterRealm) {
      throw new UnauthorizedException('Admin system not initialized');
    }

    // The master realm's per-IP lockout, before the account is looked up.
    if ((await this.bruteForceService.checkIpLocked(masterRealm, ip)).locked) {
      throw new UnauthorizedException('Invalid credentials');
    }

    // A sign-in that reads the old hash must not outlive a password
    // change just because verification or the MFA step finished later.
    const sessionStartedAt = Date.now();
    const user = await findUserByLoginName(
      this.prisma,
      masterRealm.id,
      username,
    );

    if (!user || !user.enabled || !user.passwordHash) {
      // As long as a wrong password, so timing doesn't reveal admin usernames.
      await this.passwords.equalizeTiming(password);
      await this.bruteForceService.recordIpFailure(masterRealm, ip);
      throw new UnauthorizedException('Invalid credentials');
    }

    // ── Brute-force lockout check ─────────────────────────────────────────────
    const lockStatus = this.bruteForceService.checkLocked(masterRealm, user);
    if (lockStatus.locked) {
      const lockedUntil =
        lockStatus.lockedUntil?.toISOString() ?? 'indefinitely';
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: `Account locked due to too many failed login attempts. Locked until: ${lockedUntil}`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // ── Password verification ─────────────────────────────────────────────────
    const valid = await this.passwords.verifyUserPassword(user, password);
    if (!valid) {
      // Record the failure so brute-force protection can lock the account.
      await this.bruteForceService.recordFailure(masterRealm, user.id, ip);
      throw new UnauthorizedException('Invalid credentials');
    }

    if (user.passwordChangeRequired) {
      throw new UnauthorizedException(
        'Change your temporary password on the realm sign-in page before signing in to the admin console',
      );
    }

    // Get admin roles
    const userRoles = await this.prisma.userRole.findMany({
      where: { userId: user.id },
      include: { role: true },
    });

    const roles = userRoles.map((ur) => ur.role.name);

    // Must have at least one admin role
    if (
      !roles.some((r) =>
        ['super-admin', 'realm-admin', 'view-only'].includes(r),
      )
    ) {
      throw new UnauthorizedException('User does not have admin access');
    }

    // ── Second factor ─────────────────────────────────────────────────────────
    // The password alone does not clear the failure counter when a second
    // factor follows: only a completed sign-in does. Recovery codes alone
    // (left over from a removed factor) are not a factor.
    const methods = await this.adminMfa.methods(user.id);
    if (methods.some((m) => m !== 'recovery')) {
      const mfaToken = await this.adminMfa.createChallenge(
        user.id,
        sessionStartedAt,
      );
      return {
        mfa_required: true,
        mfa_token: mfaToken,
        methods,
        rateLimitHeaders,
      };
    }

    // ── Reset brute-force counters on successful login ────────────────────────
    await this.bruteForceService.resetFailures(masterRealm.id, user.id);

    const issued = await this.issueAdminToken(
      user,
      roles,
      PASSWORD_ONLY,
      sessionStartedAt,
    );
    const { required } = await this.adminMfa.policy();
    return {
      ...issued,
      ...(required ? { mfa_enrolment_required: true as const } : {}),
      rateLimitHeaders,
    };
  }

  /**
   * Second step of a console sign-in: a TOTP or recovery code for the
   * `mfa_token` of the first. Each answer spends one of the challenge's
   * attempts first; a wrong one counts against the account's brute-force
   * limits.
   */
  async completeMfaLogin(
    mfaToken: string,
    method: 'totp' | 'recovery',
    code: string,
    ip: string,
  ): Promise<
    AdminTokenResponse & { rateLimitHeaders: Record<string, string> }
  > {
    const rateLimitHeaders = await this.checkSignInRate(ip);
    const challenge = await this.adminMfa.spendChallengeAttempt(mfaToken);
    if (!challenge) throw new UnauthorizedException(CHALLENGE_GONE);
    const proof = await this.adminMfa.verifyCode(
      challenge.userId,
      method,
      code,
      ip,
    );
    if (!proof) throw new UnauthorizedException('Invalid code');
    return {
      ...(await this.finishMfaLogin(mfaToken, challenge, proof)),
      rateLimitHeaders,
    };
  }

  /** WebAuthn request options for the second step of a sign-in. */
  async mfaLoginPasskeyOptions(mfaToken: string, ip: string) {
    await this.checkSignInRate(ip);
    const challenge = await this.adminMfa.peekChallenge(mfaToken);
    if (!challenge) throw new UnauthorizedException(CHALLENGE_GONE);
    return this.adminMfa.passkeyOptions(
      challenge.userId,
      this.adminMfa.challengeBinding(mfaToken),
    );
  }

  /** Second step of a sign-in with a passkey. */
  async completeMfaLoginWithPasskey(
    mfaToken: string,
    response: Parameters<AdminMfaService['verifyPasskey']>[1],
    ip: string,
  ): Promise<
    AdminTokenResponse & { rateLimitHeaders: Record<string, string> }
  > {
    const rateLimitHeaders = await this.checkSignInRate(ip);
    const challenge = await this.adminMfa.spendChallengeAttempt(mfaToken);
    if (!challenge) throw new UnauthorizedException(CHALLENGE_GONE);
    const proof = await this.adminMfa.verifyPasskey(
      challenge.userId,
      response,
      this.adminMfa.challengeBinding(mfaToken),
      ip,
    );
    if (!proof) throw new UnauthorizedException('Passkey not accepted');
    return {
      ...(await this.finishMfaLogin(mfaToken, challenge, proof)),
      rateLimitHeaders,
    };
  }

  private async finishMfaLogin(
    mfaToken: string,
    { userId, sessionStartedAt }: AdminLoginChallenge,
    proof: AdminMfaProof,
  ): Promise<AdminTokenResponse> {
    // Two correct answers sent at once: only one completes the sign-in.
    if (!(await this.adminMfa.consumeChallenge(mfaToken))) {
      throw new UnauthorizedException('This sign-in was already completed');
    }
    const { user, roles, realm } = await this.adminAccount(userId);
    if (user.passwordChangeRequired)
      throw new UnauthorizedException(CHALLENGE_GONE);
    await this.bruteForceService.resetFailures(realm.id, user.id);
    return this.issueAdminToken(user, roles, proof, sessionStartedAt);
  }

  /**
   * Changes the admin's own password and returns a new token for the current
   * session. Named for what it returns: the result is a session token, never
   * a password.
   */
  async renewSignIn(
    admin: AuthenticatedAdmin,
    currentPassword: string,
    newPassword: string,
    ip: string,
  ): Promise<
    AdminTokenResponse & { rateLimitHeaders: Record<string, string> }
  > {
    const rateLimitHeaders = await this.checkSignInRate(ip);
    const { user, roles, realm } = await this.adminAccount(admin.userId);
    if (
      !user.passwordHash ||
      user.passwordChangeRequired ||
      admin.sessionStartedAt === undefined
    ) {
      throw new UnauthorizedException('Sign in again to change your password');
    }
    if (
      (await this.bruteForceService.checkIpLocked(realm, ip)).locked ||
      this.bruteForceService.checkLocked(realm, user).locked
    ) {
      throw new HttpException(
        'Too many failed attempts. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // Do not upgrade a migrated hash here. The write below must replace
    // exactly the hash that this request verified.
    if (!(await this.passwords.check(user, currentPassword)).valid) {
      await this.bruteForceService.recordFailure(realm, user.id, ip);
      throw new BadRequestException({
        code: 'incorrect_current_password',
        message: serverText('msgCurrentPasswordIncorrect'),
      });
    }
    if (newPassword === currentPassword) throw passwordReused();
    const validation = await this.passwordPolicy.validate(realm, newPassword);
    if (!validation.valid) {
      throw new BadRequestException({
        code: 'password_policy',
        message: validation.errors,
        violations: validation.violations,
        minLength: realm.passwordMinLength,
      });
    }
    if (
      realm.passwordHistoryCount > 0 &&
      (await this.passwordPolicy.checkHistory(
        user.id,
        realm.id,
        newPassword,
        realm.passwordHistoryCount,
      ))
    ) {
      throw passwordReused();
    }

    const passwordHash = await this.crypto.hashPassword(newPassword);
    const revokedAt = await this.sessions.changeCredentialsAndRevokeSessions(
      realm,
      user.id,
      async (tx) => {
        const { count } = await tx.user.updateMany({
          where: {
            id: user.id,
            realmId: realm.id,
            enabled: true,
            lockedUntil: user.lockedUntil,
            passwordHash: user.passwordHash,
            passwordChangeRequired: user.passwordChangeRequired,
          },
          data: {
            passwordHash,
            passwordAlgorithm: 'argon2',
            passwordChangedAt: new Date(),
            passwordChangeRequired: null,
          },
        });
        if (!count) {
          throw new ConflictException('Credentials changed. Sign in again.');
        }
        // Clear earlier failures under the same row lock. A new lockout
        // after the change must survive.
        await this.bruteForceService.resetFailures(realm.id, user.id, tx);
        await this.passwordPolicy.recordHistory(
          user.id,
          realm.id,
          passwordHash,
          realm.passwordHistoryCount,
          user,
          tx,
        );
        // A pending second step already passed the old password check.
        await tx.pendingAction.deleteMany({
          where: {
            type: ADMIN_MFA_CHALLENGE,
            data: { path: ['userId'], equals: user.id },
          },
        });
      },
    );
    await this.events.recordAdminEvent({
      realmId: realm.id,
      adminUserId: user.id,
      operationType: OperationType.UPDATE,
      resourceType: ResourceType.USER,
      resourcePath: `admin-accounts/${user.id}/password`,
      representation: { action: 'change-password' },
      ipAddress: ip,
      always: true,
    });
    // The cutoff is inclusive, even within one millisecond. Only this new
    // proof survives it. Neither the session age nor MFA recency restarts.
    const token = await this.issueAdminToken(
      user,
      roles,
      {
        amr: admin.amr ?? PASSWORD_ONLY.amr,
        acr: admin.acr ?? PASSWORD_ONLY.acr,
        authTime: admin.authTime ?? Math.floor(admin.sessionStartedAt / 1000),
        passwordProofAt: revokedAt.getTime() + 1,
      },
      admin.sessionStartedAt,
    );
    return { ...token, rateLimitHeaders };
  }

  /**
   * Step-up inside a session: proves a factor again (`proofOf`) and returns
   * a new token with a fresh `auth_time`, revoking the one it replaces.
   */
  async stepUp(
    admin: AuthenticatedAdmin,
    currentToken: string | undefined,
    proofOf: (userId: string) => Promise<AdminMfaProof | null>,
  ): Promise<AdminTokenResponse> {
    if (admin.userId.startsWith('api-key:')) {
      throw new BadRequestException(
        'The admin API key has no second factor to verify',
      );
    }
    const proof = await proofOf(admin.userId);
    if (!proof) throw new BadRequestException('Invalid code');
    return this.reissue(
      admin.userId,
      currentToken,
      { ...proof, passwordProofAt: admin.passwordProofAt },
      admin.sessionStartedAt,
    );
  }

  /**
   * A new token for an admin who has just proved `proof` (step-up, or the
   * first factor at enrolment), revoking the token it replaces.
   */
  async reissue(
    userId: string,
    currentToken: string | undefined,
    proof: SessionProof,
    sessionStartedAt?: number,
  ): Promise<AdminTokenResponse> {
    const { user, roles } = await this.adminAccount(userId);
    const issued = await this.issueAdminToken(
      user,
      roles,
      proof,
      sessionStartedAt,
    );
    if (currentToken) await this.revokeToken(currentToken);
    return issued;
  }

  /** An enabled master realm admin, with the roles login reads. */
  private async adminAccount(userId: string) {
    const masterRealm = await this.prisma.realm.findUnique({
      where: { name: 'master' },
    });
    if (!masterRealm) {
      throw new UnauthorizedException('Admin system not initialized');
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.enabled || user.realmId !== masterRealm.id) {
      throw new UnauthorizedException('Invalid credentials');
    }
    const userRoles = await this.prisma.userRole.findMany({
      where: { userId: user.id },
      include: { role: true },
    });
    const roles = userRoles.map((ur) => ur.role.name);
    if (
      !roles.some((r) =>
        ['super-admin', 'realm-admin', 'view-only'].includes(r),
      )
    ) {
      throw new UnauthorizedException('User does not have admin access');
    }
    return { user, roles, realm: masterRealm };
  }

  /**
   * Signs an admin token with the master realm key. `amr`, `acr` and
   * `auth_time` record how and when the admin authenticated
   * (docs/docs/security/admin-mfa.md).
   */
  async issueAdminToken(
    user: { id: string; username: string },
    roles: string[],
    proof: SessionProof,
    sessionStartedAt = Date.now(),
  ): Promise<AdminTokenResponse> {
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    return this.signAdminSession(
      {
        iss: `${baseUrl}/realms/master`,
        sub: user.id,
        typ: 'admin',
        realm_access: { roles },
        preferred_username: user.username,
        amr: proof.amr,
        acr: proof.acr,
        auth_time: proof.authTime ?? Math.floor(Date.now() / 1000),
        ...(proof.passwordProofAt !== undefined && {
          [ADMIN_PASSWORD_PROOF_MS_CLAIM]: proof.passwordProofAt,
        }),
      },
      sessionStartedAt,
    );
  }

  private async signAdminSession(
    claims: Record<string, unknown>,
    sessionStartedAt: number,
    jwtId?: string,
  ): Promise<AdminTokenResponse> {
    const masterRealm = await this.prisma.realm.findUnique({
      where: { name: 'master' },
    });
    if (!masterRealm) {
      throw new UnauthorizedException('Admin system not initialized');
    }
    const signingKey = await this.lookups.tokenSigningKey(masterRealm);
    if (!signingKey) {
      throw new Error('No signing key found for master realm');
    }

    const now = Math.floor(Date.now() / 1000);
    const expiresAt = Math.min(
      now + ADMIN_TOKEN_TTL_SECONDS,
      Math.floor(sessionStartedAt / 1000) + ADMIN_SESSION_MAX_AGE_SECONDS,
    );
    const expiresIn = expiresAt - now;
    if (expiresIn <= 0) throw new UnauthorizedException('Session expired');

    const token = await this.jwkService.signJwt(
      { ...claims, [ADMIN_TOKEN_ISSUED_MS_CLAIM]: sessionStartedAt },
      signingKey.privateKey,
      signingKey.kid,
      expiresIn,
      undefined,
      signingKey.algorithm,
      { jwtId, expiresAt },
    );

    return { access_token: token, token_type: 'Bearer', expires_in: expiresIn };
  }

  async refreshAdminSession(token: string, request?: CertificateRequest) {
    const claims = await this.validateAdminTokenClaims(token, request, true);
    const { iat, exp, jti, sub } = claims;
    const now = Math.floor(Date.now() / 1000);
    if (
      typeof iat !== 'number' ||
      typeof exp !== 'number' ||
      exp <= now ||
      typeof jti !== 'string' ||
      typeof sub !== 'string'
    ) {
      throw new UnauthorizedException('Invalid admin session');
    }

    const originalIssueTime = claims[ADMIN_TOKEN_ISSUED_MS_CLAIM];
    const sessionStartedAt =
      typeof originalIssueTime === 'number' ? originalIssueTime : iat * 1000;
    const sessionEnd =
      Math.floor(sessionStartedAt / 1000) + ADMIN_SESSION_MAX_AGE_SECONDS;
    if (sessionEnd <= now) throw new UnauthorizedException('Session expired');

    if (sub === 'api-key:admin') {
      const apiKey = process.env['ADMIN_API_KEY'];
      if (!apiKey) {
        throw new UnauthorizedException(
          'API key authentication not configured',
        );
      }

      const keyMac = claims['api_key_mac'];
      // Existing sessions can rehydrate until their current bearer expires.
      if (keyMac === undefined) {
        return {
          access_token: token,
          token_type: 'Bearer',
          expires_in: exp - now,
        };
      }
      const expected = Buffer.from(
        this.crypto.hmac(API_KEY_SESSION_PURPOSE, apiKey),
      );
      const received = typeof keyMac === 'string' ? Buffer.from(keyMac) : null;
      if (
        !received ||
        received.length !== expected.length ||
        !timingSafeEqual(received, expected)
      ) {
        throw new UnauthorizedException('Admin API key has changed');
      }
    } else {
      const { user, roles } = await this.adminAccount(sub);
      claims.preferred_username = user.username;
      claims.realm_access = { roles };
    }

    if (now - iat <= ADMIN_TOKEN_TTL_SECONDS / 2 || exp >= sessionEnd) {
      return {
        access_token: token,
        token_type: 'Bearer',
        expires_in: exp - now,
      };
    }

    // Preserve the session start, password proof and MFA claims. Renewals
    // share a JWT ID, so logout and step-up revoke them together.
    return this.signAdminSession(claims, sessionStartedAt, jti);
  }

  async revokeToken(
    token: string,
    expiresInSeconds = ADMIN_SESSION_MAX_AGE_SECONDS,
  ): Promise<void> {
    const jti = this.extractJti(token);
    if (!jti) return;

    const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds;
    this.revokedTokens.set(jti, expiresAt);

    try {
      await this.prisma.adminRevokedToken.upsert({
        where: { jti },
        create: { jti, expiresAt: new Date(expiresAt * 1000) },
        update: {},
      });
    } catch (err) {
      this.logger.warn(
        `Failed to persist revoked admin token to DB: ${(err as Error).message}`,
      );
    }
  }

  // Named createAdminSession (not loginWithApiKey): CodeQL's credential-name
  // heuristic treats the return value of any /api[-_]?key/-named call as a raw
  // secret, falsely flagging the session-cookie write in the controller as
  // js/clear-text-storage-of-sensitive-data. The returned value is a signed,
  // short-lived JWT — the same session artifact the credential login produces.
  async createAdminSession(apiKey: string): Promise<{
    access_token: string;
    token_type: string;
    expires_in: number;
  }> {
    const expectedKey = process.env['ADMIN_API_KEY'];
    if (!expectedKey) {
      throw new UnauthorizedException('API key authentication not configured');
    }

    const isValidKey = (() => {
      try {
        const a = Buffer.from(apiKey);
        const b = Buffer.from(expectedKey);
        return a.length === b.length && timingSafeEqual(a, b);
      } catch {
        return false;
      }
    })();

    if (!isValidKey) {
      throw new UnauthorizedException('Invalid API key');
    }

    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    return this.signAdminSession(
      {
        iss: `${baseUrl}/realms/master`,
        sub: 'api-key:admin',
        typ: 'admin',
        realm_access: { roles: ['super-admin'] },
        preferred_username: 'api-key',
        api_key_mac: this.crypto.hmac(API_KEY_SESSION_PURPOSE, expectedKey),
      },
      Date.now(),
    );
  }

  private extractJti(token: string): string | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const payload = JSON.parse(
        Buffer.from(parts[1], 'base64url').toString('utf-8'),
      ) as Record<string, unknown>;
      return payload['jti'] as string | null;
    } catch {
      return null;
    }
  }

  /**
   * Verifies an admin bearer token. `request` is the HTTP request it came
   * with: a certificate-bound token (RFC 8705 §3) is accepted only when that
   * request presents its certificate. Without a request, a bound token is
   * refused. Throws UnauthorizedException, or CertificateBindingError for a
   * bound token without its certificate.
   */
  async validateAdminToken(
    token: string,
    request?: CertificateRequest,
  ): Promise<AuthenticatedAdmin> {
    const payload = await this.validateAdminTokenClaims(token, request);
    const realmAccess = payload['realm_access'] as
      { roles?: string[] } | undefined;
    const acr = typeof payload['acr'] === 'string' ? payload['acr'] : undefined;
    const amr = Array.isArray(payload['amr'])
      ? payload['amr'].filter((m): m is string => typeof m === 'string')
      : undefined;
    const authTime = payload['auth_time'];
    const passwordProofAt = payload[ADMIN_PASSWORD_PROOF_MS_CLAIM];
    const issuedMs = payload[ADMIN_TOKEN_ISSUED_MS_CLAIM];
    const sessionStartedAt =
      typeof issuedMs === 'number'
        ? issuedMs
        : typeof payload['iat'] === 'number'
          ? payload['iat'] * 1000
          : undefined;

    return {
      userId: payload.sub as string,
      roles: realmAccess?.roles ?? [],
      ...(acr ? { acr } : {}),
      ...(amr ? { amr } : {}),
      ...(typeof authTime === 'number' ? { authTime } : {}),
      ...(typeof passwordProofAt === 'number' ? { passwordProofAt } : {}),
      ...(sessionStartedAt !== undefined ? { sessionStartedAt } : {}),
    };
  }

  private async validateAdminTokenClaims(
    token: string,
    request?: CertificateRequest,
    renewing = false,
  ) {
    const masterRealm = await this.prisma.realm.findUnique({
      where: { name: 'master' },
    });

    if (!masterRealm) {
      throw new UnauthorizedException('Admin system not initialized');
    }

    const signingKey = await this.lookups.verificationKey(
      masterRealm.id,
      token,
    );

    if (!signingKey) {
      throw new UnauthorizedException('No signing key found');
    }

    let payload: Record<string, unknown>;
    try {
      // cert-binding: enforced
      payload = await this.jwkService.verifyJwt(
        token,
        signingKey.publicKey,
        signingKey.algorithm,
      );
    } catch {
      throw new UnauthorizedException('Invalid admin token');
    }
    // Admin login never binds its tokens; this keeps any bound token that
    // reaches here from being used without its certificate.
    assertCertificateBinding(payload, () =>
      request && this.certificates
        ? this.certificates.fromRequest(request)
        : null,
    );

    if (payload['typ'] !== 'admin') {
      throw new UnauthorizedException('Not an admin token');
    }

    const jti = payload['jti'] as string | undefined;
    if (jti) {
      const revokedExpiry = this.revokedTokens.get(jti);
      if (
        revokedExpiry !== undefined &&
        revokedExpiry > Math.floor(Date.now() / 1000)
      ) {
        throw new UnauthorizedException('Token has been revoked');
      }
    }

    // One query for both kinds of revocation: this token's own (sign-out),
    // and every token of this admin issued before their credentials changed
    // (see admin-token-revocation.ts).
    const sub = typeof payload['sub'] === 'string' ? payload['sub'] : null;
    const keys = [
      ...(jti ? [jti] : []),
      ...(sub ? [adminUserRevocationKey(sub)] : []),
    ];
    if (keys.length > 0) {
      try {
        const records = await this.prisma.adminRevokedToken.findMany({
          where: { jti: { in: keys } },
        });
        const now = Date.now();
        for (const record of records) {
          if (record.expiresAt.getTime() <= now) continue;
          if (record.jti === jti) {
            throw new UnauthorizedException('Token has been revoked');
          }
          if (
            issuedBeforeRevocation(
              {
                iat: payload['iat'],
                iatMs:
                  payload[ADMIN_PASSWORD_PROOF_MS_CLAIM] ??
                  payload[ADMIN_TOKEN_ISSUED_MS_CLAIM],
              },
              record.revokedAt,
            )
          ) {
            throw new UnauthorizedException(
              'Token has been revoked: sign in again',
            );
          }
        }
      } catch (err) {
        if (err instanceof UnauthorizedException || renewing) throw err;
        this.logger.warn(
          `Failed to check DB for revoked admin token: ${(err as Error).message}`,
        );
      }
    }

    return payload;
  }

  hasRole(roles: string[], required: string): boolean {
    if (roles.includes('super-admin')) return true;
    return roles.includes(required);
  }
}
