import type { PrismaService } from '../prisma/prisma.service.js';
import { ADMIN_SESSION_MAX_AGE_SECONDS } from './admin-token-ttl.js';

/**
 * Ending every admin console token of one admin at once.
 *
 * Console tokens are stateless JWTs, revoked by their session proof's `jti` in
 * `admin_revoked_tokens`. When an admin's credentials change (a password set
 * or reset, a second-factor reset, the account disabled), every token they
 * hold must stop working, and their `jti`s are not known. A row keyed
 * `user:<id>` records when that happened: a password proof at or before
 * `revokedAt` is refused. The row stays until the maximum session age has
 * elapsed, including when a renewal or step-up raced with revocation.
 *
 * `validateAdminToken` reads the token's `jti` row and this one in the same
 * query, so the check costs no extra round trip.
 */
export function adminUserRevocationKey(userId: string): string {
  return `user:${userId}`;
}

/**
 * The write that ends every console token `userId` holds now. A Prisma
 * promise, so it can join the caller's transaction.
 */
export function revokeAdminTokensOfUser(
  prisma: Pick<PrismaService, 'adminRevokedToken'>,
  userId: string,
  now: Date = new Date(),
) {
  const jti = adminUserRevocationKey(userId);
  const expiresAt = new Date(
    now.getTime() + ADMIN_SESSION_MAX_AGE_SECONDS * 1000,
  );
  return prisma.adminRevokedToken.upsert({
    where: { jti },
    create: { jti, revokedAt: now, expiresAt },
    update: { revokedAt: now, expiresAt },
  });
}

/**
 * The private claim with the session start in milliseconds.
 * `iat` has whole-second precision, which cannot tell a token issued just
 * before a revocation from one issued just after it in the same second (an
 * admin signing in again right after their password was set).
 */
export const ADMIN_TOKEN_ISSUED_MS_CLAIM = 'iat_ms';

/** The replacement proof after a password change. Renewal and step-up
 * carry it forward without moving the session's absolute deadline. */
export const ADMIN_PASSWORD_PROOF_MS_CLAIM = 'pwd_iat_ms';

/**
 * Whether a token is ended by a user revocation recorded at `revokedAt`.
 * Use `pwd_iat_ms` after a password change, else `iat_ms`. Tokens from
 * before 0.12.0 have only `iat`, so a token from the same second as the
 * revocation is refused.
 */
export function issuedBeforeRevocation(
  issued: { iat?: unknown; iatMs?: unknown },
  revokedAt: Date,
): boolean {
  if (typeof issued.iatMs === 'number') {
    return issued.iatMs <= revokedAt.getTime();
  }
  if (typeof issued.iat !== 'number') return true;
  return issued.iat <= Math.floor(revokedAt.getTime() / 1000);
}
