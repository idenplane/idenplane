import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmailService } from '../email/email.service.js';
import type { Realm, User } from '@prisma/client';
import { escapeHtml } from '../common/utils/html-escape.util.js';

/**
 * PostgreSQL aborted a transaction as a serialization conflict (SQLSTATE
 * 40001) or a deadlock (40P01). Prisma reports both as P2034 ("write conflict
 * or a deadlock"); through the pg driver adapter it arrives as a
 * DriverAdapterError whose cause is a TransactionWriteConflict.
 */
function isSerializationConflict(err: unknown): boolean {
  const e = err as {
    code?: string;
    name?: string;
    message?: string;
    cause?: { kind?: string; originalCode?: string; code?: string };
  };
  return (
    e?.code === 'P2034' ||
    e?.code === '40001' ||
    e?.code === '40P01' ||
    e?.cause?.kind === 'TransactionWriteConflict' ||
    e?.cause?.originalCode === '40001' ||
    e?.cause?.originalCode === '40P01' ||
    e?.cause?.code === '40001' ||
    e?.cause?.code === '40P01' ||
    /TransactionWriteConflict|could not serialize access|write conflict or a deadlock|deadlock detected/.test(
      e?.message ?? '',
    )
  );
}

@Injectable()
export class BruteForceService {
  private readonly logger = new Logger(BruteForceService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly emailService?: EmailService,
  ) {}

  checkLocked(
    realm: Realm,
    user: User,
  ): { locked: boolean; lockedUntil?: Date } {
    if (!realm.bruteForceEnabled) return { locked: false };
    if (!user.lockedUntil) return { locked: false };

    if (user.lockedUntil > new Date()) {
      return { locked: true, lockedUntil: user.lockedUntil };
    }

    return { locked: false };
  }

  async recordFailure(
    realm: Realm,
    userId: string,
    ipAddress?: string | null,
  ): Promise<void> {
    if (!realm.bruteForceEnabled) {
      // No lockout, but the failure still counts towards the sign-in
      // CAPTCHA (captchaOnLogin), which reads these records.
      if (realm.captchaOnLogin) {
        await this.prisma.loginFailure.create({
          data: { realmId: realm.id, userId, ipAddress: ipAddress ?? null },
        });
      }
      return;
    }

    const maxFailures = Math.max(realm.maxLoginFailures, 1);
    const resetTime = Math.max(realm.failureResetTime, 1);
    const lockoutDuration = realm.lockoutDuration;
    const permanentLockoutAfter = realm.permanentLockoutAfter;

    // Concurrent failures for one user are counted one after another: the
    // transaction first locks the user's row, so the next one waits for it
    // to commit and then sees its failure (READ COMMITTED takes a new
    // snapshot per statement). Serializable isolation aborted transactions
    // under a burst of simultaneous guesses, and a burst is exactly what an
    // attack produces. A conflict or deadlock that still happens is retried,
    // so no failure goes uncounted. The notification goes out once the
    // lockout has committed, never from inside a transaction that may rerun.
    const outcome = await this.withSerializationRetry(() =>
      this.prisma.$transaction(
        async (tx): Promise<'none' | 'locked' | 'permanent'> => {
          await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${userId} FOR UPDATE`;
          await tx.loginFailure.create({
            data: { realmId: realm.id, userId, ipAddress: ipAddress ?? null },
          });

          const windowStart = new Date(Date.now() - resetTime * 1000);
          const failureCount = await tx.loginFailure.count({
            where: {
              realmId: realm.id,
              userId,
              failedAt: { gte: windowStart },
            },
          });

          if (failureCount < maxFailures) return 'none';

          if (permanentLockoutAfter > 0) {
            const totalFailures = await tx.loginFailure.count({
              where: { realmId: realm.id, userId },
            });
            const lockoutCount = Math.floor(totalFailures / maxFailures);

            if (lockoutCount >= permanentLockoutAfter) {
              await tx.user.update({
                where: { id: userId },
                data: {
                  lockedUntil: new Date('2099-12-31T23:59:59Z'),
                  enabled: false,
                },
              });
              this.logger.warn(
                `User ${userId} in realm ${realm.id} permanently locked after ${lockoutCount} lockout cycles`,
              );
              return 'permanent';
            }
          }

          const lockedUntil = new Date(Date.now() + lockoutDuration * 1000);
          await tx.user.update({
            where: { id: userId },
            data: { lockedUntil },
          });
          // A security event (ASVS V16.3.3): logged on every lockout, not only
          // on the permanent one, whether or not realm events are recorded.
          this.logger.warn(
            `User ${userId} in realm ${realm.id} locked until ${lockedUntil.toISOString()} after ${failureCount} failed sign-ins`,
          );
          return 'locked';
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        },
      ),
    );
    if (outcome !== 'none') {
      await this.sendLockoutNotification(
        realm,
        userId,
        outcome === 'permanent',
      );
    }
    // The failure row above carries the IP, so it counts towards the
    // per-IP lockout as well.
    await this.logIpLockout(realm, ipAddress);
  }

  // ─── Per-IP lockout ──────────────────────────────────────────────────────
  //
  // The per-account lockout above does not stop password spraying: one
  // client trying a common password against many usernames, a few guesses
  // each. The per-IP lockout counts the failed sign-ins of one client IP in
  // the realm across all usernames (unknown ones too) and, after
  // `ipLockoutMaxFailures` of them within `ipLockoutWindow` seconds, refuses
  // sign-in from that IP for `ipLockoutDuration` seconds.
  //
  // - State is the `login_failures` table the per-account lockout uses, so
  //   every replica sees the same count. No lock row is written: the lock
  //   is derived from the failures, and ends by itself.
  // - No account is locked, so a sprayer cannot lock users out from
  //   elsewhere. Callers answer a blocked IP with their usual generic
  //   "Invalid credentials", so the block reveals nothing about accounts.
  // - It is part of brute-force protection: off when `bruteForceEnabled` is.
  // - The IP is the trusted client IP (resolveClientIp: X-Forwarded-For only
  //   from trusted proxies, IPv4-mapped IPv6 normalized).

  private ipLockoutActive(
    realm: Realm,
    ip: string | null | undefined,
  ): ip is string {
    return (
      realm.bruteForceEnabled &&
      realm.ipLockoutEnabled &&
      !!ip &&
      // resolveClientIp's answer when the socket has no address.
      ip !== 'unknown'
    );
  }

  /**
   * The most recent failures from `ip`, newest first: `extra` more than the
   * threshold, and none older than a window plus a lock, which is the
   * furthest back a lock still in force can reach.
   */
  private async recentIpFailures(
    realm: Realm,
    ip: string,
    extra: number,
  ): Promise<Date[]> {
    const { max, windowMs, durationMs } = this.ipLockoutLimits(realm);
    const rows = await this.prisma.loginFailure.findMany({
      where: {
        realmId: realm.id,
        ipAddress: ip,
        failedAt: { gte: new Date(Date.now() - windowMs - durationMs) },
      },
      orderBy: { failedAt: 'desc' },
      take: max + extra,
      select: { failedAt: true },
    });
    return rows.map((r) => r.failedAt);
  }

  private ipLockoutLimits(realm: Realm) {
    return {
      max: Math.max(realm.ipLockoutMaxFailures, 1),
      windowMs: Math.max(realm.ipLockoutWindow, 1) * 1000,
      durationMs: Math.max(realm.ipLockoutDuration, 1) * 1000,
    };
  }

  /**
   * When the lock set off by the newest of `failures` (newest first) ends:
   * `max` failures within one window lock the IP for the duration from the
   * last of them. `null` when the newest `max` do not fit in one window.
   * While an IP is locked its attempts are refused before they can fail,
   * so the newest failure is the one that set the lock off.
   */
  private ipLockedUntil(realm: Realm, failures: Date[]): Date | null {
    const { max, windowMs, durationMs } = this.ipLockoutLimits(realm);
    if (failures.length < max) return null;
    const newest = failures[0].getTime();
    if (newest - failures[max - 1].getTime() > windowMs) return null;
    return new Date(newest + durationMs);
  }

  /**
   * Whether sign-in from `ip` is currently blocked by the realm's per-IP
   * lockout. Check it before looking at the username or the password.
   */
  async checkIpLocked(
    realm: Realm,
    ip: string | null | undefined,
  ): Promise<{ locked: boolean; lockedUntil?: Date }> {
    if (!this.ipLockoutActive(realm, ip)) return { locked: false };
    const lockedUntil = this.ipLockedUntil(
      realm,
      await this.recentIpFailures(realm, ip, 0),
    );
    return lockedUntil && lockedUntil > new Date()
      ? { locked: true, lockedUntil }
      : { locked: false };
  }

  /**
   * The IPs currently blocked in the realm, the block that ends last first.
   * Only an IP with at least `ipLockoutMaxFailures` recent failures can be
   * blocked, so the database narrows the candidates down before each one is
   * checked like a sign-in would be.
   */
  async getBlockedIps(
    realm: Realm,
  ): Promise<Array<{ ipAddress: string; lockedUntil: Date }>> {
    if (!realm.bruteForceEnabled || !realm.ipLockoutEnabled) return [];
    const { max, windowMs, durationMs } = this.ipLockoutLimits(realm);
    const groups = await this.prisma.loginFailure.groupBy({
      by: ['ipAddress'],
      where: {
        realmId: realm.id,
        ipAddress: { not: null },
        failedAt: { gte: new Date(Date.now() - windowMs - durationMs) },
      },
      _count: { _all: true },
      having: { ipAddress: { _count: { gte: max } } },
    });
    const blocked: Array<{ ipAddress: string; lockedUntil: Date }> = [];
    for (const group of groups) {
      if (!group.ipAddress || group._count._all < max) continue;
      const status = await this.checkIpLocked(realm, group.ipAddress);
      if (status.locked && status.lockedUntil) {
        blocked.push({
          ipAddress: group.ipAddress,
          lockedUntil: status.lockedUntil,
        });
      }
    }
    return blocked.sort(
      (a, b) => b.lockedUntil.getTime() - a.lockedUntil.getTime(),
    );
  }

  /**
   * Lifts the block on `ip` before it ends by itself (an admin action).
   *
   * The lock is derived from the IP's failures, so lifting it means taking
   * the IP off the failures recorded so far. They are not deleted: a
   * failure against an account still counts towards that account's own
   * lockout, which an IP unblock must not reset. The login events keep the
   * IP for the record. Failures from now on count again from zero.
   *
   * Returns whether the IP was blocked.
   */
  async unblockIp(realm: Realm, ip: string): Promise<boolean> {
    const { locked } = await this.checkIpLocked(realm, ip);
    await this.prisma.loginFailure.updateMany({
      where: {
        realmId: realm.id,
        ipAddress: ip,
        failedAt: { lte: new Date() },
      },
      data: { ipAddress: null },
    });
    // A security event, logged like the lock itself (the admin event of the
    // request records who did it).
    this.logger.warn(
      `Sign-in from IP ${ip} in realm ${realm.id} unblocked by an admin${locked ? '' : ' (it was not blocked)'}`,
    );
    return locked;
  }

  /**
   * Counts a failed sign-in that has no account to count it against (an
   * unknown username, a disabled or password-less account) towards the
   * per-IP lockout only. Without it, spraying usernames that do not exist
   * would never be counted. With the sign-in CAPTCHA on (captchaOnLogin) it
   * is recorded even while the per-IP lockout is off, since the CAPTCHA
   * counts the IP's failures too.
   */
  async recordIpFailure(
    realm: Realm,
    ip: string | null | undefined,
  ): Promise<void> {
    if (!this.ipLockoutActive(realm, ip)) {
      if (realm.captchaOnLogin && ip && ip !== 'unknown') {
        await this.prisma.loginFailure.create({
          data: { realmId: realm.id, userId: null, ipAddress: ip },
        });
      }
      return;
    }
    await this.prisma.loginFailure.create({
      data: { realmId: realm.id, userId: null, ipAddress: ip },
    });
    await this.logIpLockout(realm, ip);
  }

  /**
   * Logs, once, the failure that locks an IP: a security event, at `warn`
   * like the account lockouts above (ASVS V16.3.3).
   */
  private async logIpLockout(
    realm: Realm,
    ip: string | null | undefined,
  ): Promise<void> {
    if (!this.ipLockoutActive(realm, ip)) return;
    const failures = await this.recentIpFailures(realm, ip, 1);
    const lockedUntil = this.ipLockedUntil(realm, failures);
    if (!lockedUntil) return;
    // Already locked before this failure (a request that was in flight when
    // the lock began): logged then.
    const before = this.ipLockedUntil(realm, failures.slice(1));
    if (before && before > failures[0]) return;
    this.logger.warn(
      `Sign-in from IP ${ip} in realm ${realm.id} blocked until ${lockedUntil.toISOString()} after ${realm.ipLockoutMaxFailures} failed sign-ins within ${realm.ipLockoutWindow}s`,
    );
  }

  /** Reruns `fn` when PostgreSQL aborts it as a serialization conflict. */
  private async withSerializationRetry<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (!isSerializationConflict(err) || attempt >= 10) throw err;
        // Spread the retries so the same transactions do not collide again.
        await new Promise((r) => setTimeout(r, Math.random() * 20 * attempt));
      }
    }
  }

  async resetFailures(realmId: string, userId: string): Promise<void> {
    await this.prisma.loginFailure.deleteMany({
      where: { realmId, userId },
    });
    await this.prisma.user.update({
      where: { id: userId },
      data: { lockedUntil: null },
    });
  }

  async resetTotpFailures(realmId: string, userId: string): Promise<void> {
    await this.prisma.totpFailureTracking.deleteMany({
      where: { userId },
    });
  }

  async recordWebAuthnFailure(
    realm: Realm,
    userId: string,
    ipAddress?: string | null,
  ): Promise<void> {
    if (!realm.bruteForceEnabled) return;

    await this.prisma.webAuthnFailureTracking.create({
      data: { realmId: realm.id, userId, ipAddress: ipAddress ?? null },
    });

    const maxFailures = Math.max(realm.maxLoginFailures, 1);
    const resetTime = Math.max(realm.failureResetTime, 1);
    const windowStart = new Date(Date.now() - resetTime * 1000);

    const failureCount = await this.prisma.webAuthnFailureTracking.count({
      where: {
        realmId: realm.id,
        userId,
        failedAt: { gte: windowStart },
      },
    });

    this.logger.debug(
      `WebAuthn brute force: user=${userId} failures=${failureCount}/${maxFailures} window=${resetTime}s`,
    );

    if (failureCount >= maxFailures) {
      const lockedUntil = new Date(Date.now() + realm.lockoutDuration * 1000);
      await this.prisma.user.update({
        where: { id: userId },
        data: { lockedUntil },
      });
      this.logger.warn(
        `User ${userId} in realm ${realm.id} locked due to WebAuthn brute-force attempts`,
      );
    }
  }

  async resetWebAuthnFailures(realmId: string, userId: string): Promise<void> {
    await this.prisma.webAuthnFailureTracking.deleteMany({
      where: { realmId, userId },
    });
  }

  async recordTotpFailure(
    realm: Realm,
    userId: string,
    ipAddress?: string | null,
  ): Promise<void> {
    if (!realm.bruteForceEnabled) return;

    await this.prisma.totpFailureTracking.create({
      data: { userId, ipAddress: ipAddress ?? null },
    });

    const maxFailures = Math.max(realm.maxLoginFailures, 1);
    const resetTime = Math.max(realm.failureResetTime, 1);
    const windowStart = new Date(Date.now() - resetTime * 1000);

    const failureCount = await this.prisma.totpFailureTracking.count({
      where: {
        userId,
        failedAt: { gte: windowStart },
      },
    });

    this.logger.debug(
      `TOTP brute force: user=${userId} failures=${failureCount}/${maxFailures} window=${resetTime}s`,
    );

    if (failureCount >= maxFailures) {
      const lockedUntil = new Date(Date.now() + realm.lockoutDuration * 1000);
      await this.prisma.user.update({
        where: { id: userId },
        data: { lockedUntil },
      });
      this.logger.warn(
        `User ${userId} in realm ${realm.id} locked due to TOTP brute-force attempts`,
      );
      await this.sendLockoutNotification(realm, userId, false);
    }
  }

  async checkTotpRateLimit(
    realm: Realm,
    userId: string,
  ): Promise<{
    blocked: boolean;
    remainingAttempts: number;
    retryAfterSeconds?: number;
  }> {
    if (!realm.bruteForceEnabled) {
      return { blocked: false, remainingAttempts: -1 };
    }

    const maxFailures = Math.max(realm.maxLoginFailures, 1);
    const resetTime = Math.max(realm.failureResetTime, 1);
    const windowStart = new Date(Date.now() - resetTime * 1000);

    const failureCount = await this.prisma.totpFailureTracking.count({
      where: {
        userId,
        failedAt: { gte: windowStart },
      },
    });

    if (failureCount >= maxFailures) {
      const oldestFailure = await this.prisma.totpFailureTracking.findFirst({
        where: { userId, failedAt: { gte: windowStart } },
        orderBy: { failedAt: 'asc' },
        select: { failedAt: true },
      });

      let retryAfterSeconds: number | undefined;
      if (oldestFailure) {
        const retryAfterMs =
          oldestFailure.failedAt.getTime() + resetTime * 1000 - Date.now();
        retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
      }

      return {
        blocked: true,
        remainingAttempts: 0,
        retryAfterSeconds,
      };
    }

    return {
      blocked: false,
      remainingAttempts: maxFailures - failureCount,
    };
  }

  private async sendLockoutNotification(
    realm: Realm,
    userId: string,
    permanent: boolean,
  ): Promise<void> {
    if (!this.emailService) return;

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, username: true },
    });

    if (!user?.email) return;

    // Usernames can come from SCIM, LDAP or an external IdP without any
    // character rules, so escape them like every other email body.
    const username = escapeHtml(user.username);
    const realmName = escapeHtml(realm.name);
    const html = permanent
      ? `
        <h2>Account Permanently Locked</h2>
        <p>Your account <strong>${username}</strong> in realm <strong>${realmName}</strong> has been permanently locked due to multiple failed login attempts.</p>
        <p>Please contact your administrator to regain access to your account.</p>
      `
      : `
        <h2>Account Temporarily Locked</h2>
        <p>Your account <strong>${username}</strong> in realm <strong>${realmName}</strong> has been temporarily locked due to multiple failed login attempts.</p>
        <p>The lockout will automatically expire after the configured duration. If you did not attempt to log in, please contact your administrator.</p>
      `;

    try {
      await this.emailService.sendEmail(
        realm.name,
        user.email,
        permanent ? 'Account Permanently Locked' : 'Account Temporarily Locked',
        html,
      );
    } catch (err) {
      this.logger.warn(
        `Failed to send lockout notification email to ${user.email}: ${(err as Error).message}`,
      );
    }
  }

  async unlockUser(realmId: string, userId: string): Promise<void> {
    // Verify the user exists and belongs to the specified realm before unlocking.
    // Without this check, a caller with access to realm A could unlock (or
    // manipulate) a user that lives in realm B simply by knowing their userId.
    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId },
      select: { id: true },
    });
    if (!user) {
      throw new NotFoundException(`User not found`);
    }

    // Clear the lock on the user record - update only affects this realm's user
    await this.prisma.user.update({
      where: { id: userId, realmId },
      data: { lockedUntil: null, enabled: true },
    });
    // Also delete all stored failure records for this user.  Without this,
    // recordFailure() would count the old failures on the very next login
    // attempt and immediately re-lock the account.
    await this.prisma.loginFailure.deleteMany({
      where: { realmId, userId },
    });
  }

  async getLockedUsers(realmId: string) {
    return this.prisma.user.findMany({
      where: {
        realmId,
        lockedUntil: { gt: new Date() },
      },
      select: {
        id: true,
        username: true,
        email: true,
        lockedUntil: true,
      },
    });
  }

  @Interval(300_000) // every 5 minutes
  async cleanupOldFailures(): Promise<void> {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const { count: loginCount } = await this.prisma.loginFailure.deleteMany({
      where: { failedAt: { lt: cutoff } },
    });
    if (loginCount > 0) {
      this.logger.debug(`Cleaned up ${loginCount} old login failure records`);
    }

    const { count: totpCount } =
      await this.prisma.totpFailureTracking.deleteMany({
        where: { failedAt: { lt: cutoff } },
      });
    if (totpCount > 0) {
      this.logger.debug(`Cleaned up ${totpCount} old TOTP failure records`);
    }

    const { count: webauthnCount } =
      await this.prisma.webAuthnFailureTracking.deleteMany({
        where: { failedAt: { lt: cutoff } },
      });
    if (webauthnCount > 0) {
      this.logger.debug(
        `Cleaned up ${webauthnCount} old WebAuthn failure records`,
      );
    }
  }
}
