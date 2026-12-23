import { Injectable, UnauthorizedException, Optional } from '@nestjs/common';
import type { LoginSession, Realm, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';
import { UserFederationService } from '../user-federation/user-federation.service.js';
import { PasswordVerificationService } from '../crypto/password-verification.service.js';
import { ACR_MFA, acrStrength, strongestAcr } from '../authn-core/acr.js';
import type { AuthContext } from '../authn-core/auth-context.js';
import {
  activityWriteDue,
  activityWriteThreshold,
  isIdleExpired,
  loginSessionLifetime,
  notIdleWhere,
} from '../sessions/session-lifetime.js';
import { findUserByLoginName } from './login-identifier.js';
import { membershipRequiresMfa } from '../mfa/membership-mfa.js';
import { serverText } from '../theme/server-messages.js';

/** How an SSO session was established (OIDC acr / RFC 8176 amr). */
export type LoginSessionAuthContext = AuthContext;

/** What a failed sign-in answers, and a sign-in from a blocked IP. */
export const INVALID_CREDENTIALS_MESSAGE = serverText('msgInvalidCredentials');

/** What a sign-in to a brute-force-locked account answers. */
export const ACCOUNT_LOCKED_MESSAGE = serverText('msgAccountLockedTryLater');

@Injectable()
export class LoginService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly bruteForceService: BruteForceService,
    private readonly passwords: PasswordVerificationService,
    @Optional() private readonly federationService?: UserFederationService,
  ) {}

  async validateCredentials(
    realm: Realm,
    username: string,
    password: string,
    ip?: string,
    options: {
      /**
       * Runs once the account is looked up (null: unknown username), before
       * any lockout or password check. The hosted sign-in page checks its
       * CAPTCHA here; whatever it throws is the answer, and nothing is
       * counted as a failed sign-in.
       */
      beforePasswordCheck?: (user: User | null) => Promise<void>;
    } = {},
  ): Promise<User> {
    // Per-IP lockout: refused before the account is even looked up, with
    // the answer any failed sign-in gets.
    await this.assertIpNotLocked(realm, ip);

    const user = await findUserByLoginName(this.prisma, realm.id, username);
    await options.beforePasswordCheck?.(user);

    // If user exists with a federation link, authenticate via LDAP
    if (user && user.federationLink && this.federationService) {
      if (!user.enabled && !user.federationDisabled) {
        throw new UnauthorizedException(serverText('msgInvalidCredentials'));
      }

      this.assertAccountNotLocked(realm, user);

      // The directory knows the account by its username, not the address
      // the user may have typed.
      const result = await this.federationService.authenticateViaFederation(
        realm.id,
        user.username,
        password,
      );

      if (result.authenticated) {
        await this.bruteForceService.resetFailures(realm.id, user.id);
        return user.enabled
          ? user
          : { ...user, enabled: true, federationDisabled: null };
      }

      await this.bruteForceService.recordFailure(realm, user.id, ip);
      throw new UnauthorizedException(serverText('msgInvalidCredentials'));
    }

    // Local user with password hash
    if (user && user.enabled && user.passwordHash) {
      this.assertAccountNotLocked(realm, user);

      // Argon2, bcrypt or a migrated PBKDF2 hash; a migrated one is moved
      // to Argon2id on success. Never throws on a malformed hash.
      const valid = await this.passwords.verifyUserPassword(user, password);

      if (!valid) {
        await this.bruteForceService.recordFailure(realm, user.id, ip);
        throw new UnauthorizedException(serverText('msgInvalidCredentials'));
      }

      await this.bruteForceService.resetFailures(realm.id, user.id);
      return user;
    }

    // User not found locally — try LDAP federation (import on first login).
    // The name may be a new one an LDAP user was renamed to: their account
    // is found by the entry's UUID, and its lockout applies as above.
    if (!user && this.federationService) {
      const result = await this.federationService.authenticateViaFederation(
        realm.id,
        username,
        password,
        {
          beforePasswordCheck: (linked) =>
            this.assertAccountNotLocked(realm, linked),
          onWrongPassword: (linked) =>
            this.bruteForceService.recordFailure(realm, linked.id, ip),
        },
      );

      if (result.authenticated && result.userId) {
        const importedUser = await this.prisma.user.findUnique({
          where: { id: result.userId },
        });
        if (importedUser) {
          await this.bruteForceService.resetFailures(realm.id, importedUser.id);
          return importedUser;
        }
      }
    }

    // Unknown, disabled or password-less: take as long as a wrong password,
    // so the response time doesn't reveal which usernames exist. Counted
    // towards the per-IP lockout, which a username sprayer runs into.
    await this.passwords.equalizeTiming(password);
    await this.bruteForceService.recordIpFailure(realm, ip);
    throw new UnauthorizedException(serverText('msgInvalidCredentials'));
  }

  /**
   * The per-IP lockout (brute-force protection): a sign-in from a blocked
   * IP is refused with the answer any failed sign-in gets (401 "Invalid
   * credentials"). The password sign-in checks it first; a passkey sign-in
   * checks it before its assertion.
   */
  async assertIpNotLocked(realm: Realm, ip?: string | null): Promise<void> {
    if ((await this.bruteForceService.checkIpLocked(realm, ip)).locked) {
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }
  }

  /**
   * The per-account lockout (brute-force protection): a locked account is
   * refused with 401 "Account is temporarily locked", whatever proves the
   * user (a password or a passkey).
   */
  assertAccountNotLocked(realm: Realm, user: User): void {
    if (this.bruteForceService.checkLocked(realm, user).locked) {
      throw new UnauthorizedException(ACCOUNT_LOCKED_MESSAGE);
    }
  }

  async createLoginSession(
    realm: Realm,
    user: User,
    ip?: string,
    userAgent?: string,
    existingSessionToken?: string,
    authContext: LoginSessionAuthContext = {},
    options: {
      /**
       * The user ticked "remember me". The session is remembered only if the
       * realm has remember-me on (`ssoSessionMaxLifespanRememberMe` > 0).
       */
      rememberMe?: boolean;
    } = {},
  ): Promise<string> {
    if (
      user.federationLink &&
      !authContext.amr?.includes('pwd') &&
      this.federationService &&
      !(await this.federationService.accountEnabled(realm, user))
    ) {
      throw new UnauthorizedException(serverText('msgInvalidCredentials'));
    }

    // Session-fixation prevention: invalidate the pre-existing session cookie
    // before issuing a new one so an attacker cannot pre-plant a known token.
    if (existingSessionToken) {
      const oldTokenHash = this.crypto.sha256(existingSessionToken);
      await this.prisma.loginSession
        .delete({ where: { tokenHash: oldTokenHash } })
        .catch(() => {
          // Session may already be expired/absent — silently ignore.
        });
    }

    const token = this.crypto.generateSecret(32);
    const tokenHash = this.crypto.sha256(token);
    // Fixed here for the life of the session: nothing moves expiresAt later.
    const lifetime = loginSessionLifetime(realm, options.rememberMe ?? false);

    const created = await this.prisma.loginSession.create({
      data: {
        userId: user.id,
        realmId: realm.id,
        tokenHash,
        ipAddress: ip,
        userAgent,
        satisfiedAcr: authContext.acr ?? null,
        amr: authContext.amr ?? [],
        rememberMe: lifetime.rememberMe,
        expiresAt: new Date(Date.now() + lifetime.seconds * 1000),
        // Silent SSO reads auth_time from createdAt: keep it equal to the
        // auth_time of the code this sign-in issues.
        ...(authContext.authTime ? { createdAt: authContext.authTime } : {}),
      },
      select: { id: true, createdAt: true },
    });

    // FIFO eviction after the new session exists, against the user's older
    // sessions only: concurrent sign-ins never evict each other from both
    // sides (with a cap of 1 that would leave none), the newest survives,
    // and each newer sign-in trims what came before it.
    const maxSessions = realm.maxSessionsPerUser;
    if (maxSessions !== undefined && maxSessions > 0) {
      const now = new Date();
      const others = await this.prisma.loginSession.findMany({
        where: {
          userId: user.id,
          realmId: realm.id,
          expiresAt: { gt: now },
          // A session gone idle has ended: it takes no place under the cap.
          ...notIdleWhere(realm, now),
          OR: [
            { createdAt: { lt: created.createdAt } },
            { createdAt: created.createdAt, id: { lt: created.id } },
          ],
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (others.length >= maxSessions) {
        const toDelete = others.slice(0, others.length - maxSessions + 1);
        await this.prisma.loginSession.deleteMany({
          where: { id: { in: toDelete.map((s) => s.id) } },
        });
      }
    }

    return token;
  }

  private async liveSession(
    realm: Realm,
    sessionToken: string,
  ): Promise<(LoginSession & { user: User }) | null> {
    const tokenHash = this.crypto.sha256(sessionToken);

    const session = await this.prisma.loginSession.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    const now = new Date();
    if (!session || session.realmId !== realm.id || session.expiresAt < now) {
      return null;
    }

    // SSO idle timeout: a session unused for too long has ended. It is
    // deleted now rather than at the next clean-up, so that it stays ended
    // even if the realm's timeout is raised or turned off meanwhile.
    if (isIdleExpired(realm, session.lastActivityAt, now, session.rememberMe)) {
      await this.prisma.loginSession
        .deleteMany({ where: { id: session.id } })
        .catch(() => {
          // Already gone; nothing to do.
        });
      return null;
    }

    return session.user.enabled ? session : null;
  }

  /**
   * A live first factor for hosted authorization. The authorization endpoint
   * must enforce the current MFA policy before issuing a code. Other callers
   * need a fully authenticated user and use validateLoginSession.
   */
  async sessionForAuthorization(realm: Realm, sessionToken: string) {
    const session = await this.liveSession(realm, sessionToken);
    if (session) await this.recordActivity(realm, session, new Date());
    return session;
  }

  async validateLoginSession(
    realm: Realm,
    sessionToken: string,
  ): Promise<User | null> {
    const session = await this.liveSession(realm, sessionToken);
    if (!session) return null;

    // A password session can predate a membership or policy change.
    // Sessions established at MFA or higher need no membership lookup.
    const mfaRequired =
      realm.mfaRequired ||
      (acrStrength(session.satisfiedAcr) < acrStrength(ACR_MFA) &&
        (await membershipRequiresMfa(this.prisma, realm.id, session.userId)));
    if (mfaRequired && !(await this.sessionSatisfiesMfa(session))) {
      return null;
    }

    await this.recordActivity(realm, session, new Date());
    return session.user;
  }

  /**
   * Records that the SSO session was used, for the idle timeout. Throttled:
   * nothing is written while the stored time is recent, so most requests
   * cost no write at all; the conditional update lets only one of several
   * concurrent requests write. A failure only loses this one record, so it
   * never fails the request.
   */
  private async recordActivity(
    realm: Realm,
    session: { id: string; lastActivityAt: Date | null; rememberMe?: boolean },
    now: Date,
  ): Promise<void> {
    const remembered = session.rememberMe ?? false;
    if (!activityWriteDue(realm, session.lastActivityAt, now, remembered)) {
      return;
    }
    await this.prisma.loginSession
      .updateMany({
        where: {
          id: session.id,
          lastActivityAt: {
            lt: activityWriteThreshold(realm, now, remembered),
          },
        },
        data: { lastActivityAt: now },
      })
      .catch(() => {
        // The session may have just been deleted; the next use retries.
      });
  }

  /**
   * In a realm that requires MFA, an SSO session only counts once a second
   * factor is behind it: either it was established with one, or a step-up has
   * raised it since. This keeps the account pages, SAML and admin actions
   * closed to password sessions that predate an MFA requirement.
   */
  private async sessionSatisfiesMfa(session: {
    id: string;
    satisfiedAcr: string | null;
  }): Promise<boolean> {
    if (acrStrength(session.satisfiedAcr) >= acrStrength(ACR_MFA)) return true;
    const stepUps = await this.prisma.stepUpRecord.findMany({
      where: { sessionId: session.id, expiresAt: { gt: new Date() } },
      select: { acrLevel: true },
    });
    const acr = strongestAcr(
      session.satisfiedAcr,
      ...stepUps.map((s) => s.acrLevel),
    );
    return acrStrength(acr) >= acrStrength(ACR_MFA);
  }

  /**
   * The login session behind an SSO session token, as stored: no realm,
   * expiry or user checks (`validateLoginSession` does those).
   */
  async findLoginSession(sessionToken: string): Promise<LoginSession | null> {
    const tokenHash = this.crypto.sha256(sessionToken);
    return this.prisma.loginSession.findUnique({ where: { tokenHash } });
  }

  /** A pending step-up cannot outlive logout or switch accounts. */
  async validateStepUpSession(
    realm: Realm,
    token: string | undefined,
    sessionId: string,
    userId: string,
  ): Promise<LoginSession | null> {
    if (!token) return null;
    // The pending factor is what will satisfy the new MFA requirement.
    const session = await this.sessionForAuthorization(realm, token);
    return session?.id === sessionId && session.userId === userId
      ? session
      : null;
  }

  async findUserById(userId: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id: userId } });
  }

  /** By username, or by e-mail address (see findUserByLoginName). */
  async findUserByUsername(
    realm: Realm,
    username: string,
  ): Promise<User | null> {
    return findUserByLoginName(this.prisma, realm.id, username);
  }
}
