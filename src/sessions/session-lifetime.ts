import type { Prisma } from '@prisma/client';

/**
 * How long an OAuth session and its refresh tokens live.
 *
 * A session is one of two kinds, fixed when it is created:
 *
 * - a normal session lives for the realm's `refreshTokenLifespan`, counted
 *   from sign-in;
 * - an offline session (one created by a grant that was given
 *   `offline_access`) lives for the realm's `offlineTokenLifespan`, counted
 *   from sign-in. The realm has no separate idle timeout for offline
 *   sessions: each rotated offline token is valid for the offline lifespan,
 *   capped at the session's own expiry.
 *
 * The kind is not stored on the session: the session's `expiresAt` already
 * carries the lifetime, and whether its tokens are offline is recorded on
 * each refresh token (`isOffline`). The refresh grant can never turn a normal
 * session into an offline one or back, because `offline_access` is only
 * granted when the session is created (or kept when an offline token is
 * refreshed).
 *
 * The hourly clean-up deletes sessions by `expiresAt` alone, so getting
 * `expiresAt` right here is what keeps an offline session alive for its
 * lifetime. The refresh grant also checks `expiresAt` itself, so a session
 * ends on time and not at the next clean-up run.
 *
 * ## Idle timeout
 *
 * The realm's `ssoSessionIdleTimeout` (seconds, 0 = off; Keycloak's setting
 * of the same name) ends a session that is not used for that long:
 *
 * - a normal OAuth session: each refresh token is issued for at most the
 *   idle timeout, so a session whose refresh token is not used in time
 *   cannot be refreshed again. Using it issues the next token, which is the
 *   activity. The refresh grant and introspection already refuse an expired
 *   refresh token, so nothing else has to check it. Offline sessions are
 *   exempt: they exist to be used rarely.
 * - a browser SSO session (`LoginSession`): its `lastActivityAt` is checked
 *   whenever the cookie is read (`LoginService.validateLoginSession`, used by
 *   every authorization request and hosted page), and moved forward when it
 *   is used. That write is throttled (`activityWriteDue`): at most once per
 *   `ACTIVITY_WRITE_INTERVAL_SECONDS`, so a session can end up to that much
 *   sooner than the exact idle timeout, never later. The clean-up deletes
 *   idle SSO sessions too.
 *
 * Activity is recorded even while the timeout is off, so that turning it on
 * judges each session by its real last use.
 *
 * ## Remember me
 *
 * A browser SSO session created with "remember me" in a realm whose
 * `ssoSessionMaxLifespanRememberMe` is above 0 is remembered
 * (`LoginSession.rememberMe`). It lives for that many seconds from sign-in,
 * never less than a normal session, and its cookie lasts as long. Its idle
 * timeout is the realm's `ssoSessionIdleTimeoutRememberMe` when that is
 * above 0, else `ssoSessionIdleTimeout` (as in Keycloak). A session's
 * `expiresAt` never moves after it is created, so a remembered session
 * keeps its own lifetime. OAuth sessions and refresh tokens are not affected:
 * remember-me is about the browser SSO session only.
 */
export interface SessionLifetimeSettings {
  /** Seconds a normal session and its refresh tokens live. */
  refreshTokenLifespan: number;
  /** Seconds an offline session and its offline tokens live. */
  offlineTokenLifespan: number;
  /**
   * Seconds a normal session may go unused before it ends; 0 or absent
   * turns the idle timeout off. Offline sessions are exempt.
   */
  ssoSessionIdleTimeout?: number;
}

/** The lifespan, in seconds, of a session of the given kind. */
export function sessionLifespanSeconds(
  realm: SessionLifetimeSettings,
  offline: boolean,
): number {
  return offline ? realm.offlineTokenLifespan : realm.refreshTokenLifespan;
}

/** When a session of the given kind, started at `createdAt`, expires. */
export function sessionExpiresAt(
  realm: SessionLifetimeSettings,
  offline: boolean,
  createdAt: Date,
): Date {
  return new Date(
    createdAt.getTime() + sessionLifespanSeconds(realm, offline) * 1000,
  );
}

/** The realm's idle timeout in seconds, or 0 when it is off. */
export function idleTimeoutSeconds(realm: {
  ssoSessionIdleTimeout?: number | null;
}): number {
  const idle = realm.ssoSessionIdleTimeout ?? 0;
  return idle > 0 ? idle : 0;
}

/** The realm settings that decide when a browser SSO session goes idle. */
export interface LoginSessionIdleSettings {
  ssoSessionIdleTimeout?: number | null;
  /** Seconds a remembered session may go unused; 0 or absent = the realm's. */
  ssoSessionIdleTimeoutRememberMe?: number | null;
}

/**
 * The idle timeout of a browser SSO session in seconds, or 0 when it is off:
 * a remembered session's own when the realm sets one, else the realm's.
 */
export function loginSessionIdleTimeoutSeconds(
  realm: LoginSessionIdleSettings,
  rememberMe = false,
): number {
  const own = realm.ssoSessionIdleTimeoutRememberMe ?? 0;
  if (rememberMe && own > 0) return own;
  return idleTimeoutSeconds(realm);
}

/** The realm settings that decide how long a browser SSO session lives. */
export interface LoginSessionLifetimeSettings {
  refreshTokenLifespan: number;
  /** Seconds a remembered session lives; 0 or absent turns remember-me off. */
  ssoSessionMaxLifespanRememberMe?: number | null;
}

/**
 * How long a new browser SSO session lives, in seconds, and whether it is
 * remembered: only when the user asked for it and the realm has remember-me
 * on. A remembered session never lives less than a normal one.
 */
export function loginSessionLifetime(
  realm: LoginSessionLifetimeSettings,
  rememberMe: boolean,
): { rememberMe: boolean; seconds: number } {
  const remembered = realm.ssoSessionMaxLifespanRememberMe ?? 0;
  if (rememberMe && remembered > 0) {
    return {
      rememberMe: true,
      seconds: Math.max(remembered, realm.refreshTokenLifespan),
    };
  }
  return { rememberMe: false, seconds: realm.refreshTokenLifespan };
}

/**
 * When a refresh token issued at `now` expires: its kind's lifespan from
 * now, but never after the session it belongs to. A token that outlived its
 * session could not be used anyway; capping it keeps introspection honest.
 * A normal token also expires once the idle timeout passes unused.
 */
export function refreshTokenExpiresAt(
  realm: SessionLifetimeSettings,
  offline: boolean,
  sessionExpiry: Date | null | undefined,
  now: Date = new Date(),
): Date {
  const idle = offline ? 0 : idleTimeoutSeconds(realm);
  const lifespan = sessionLifespanSeconds(realm, offline);
  const seconds = idle > 0 ? Math.min(lifespan, idle) : lifespan;
  const own = now.getTime() + seconds * 1000;
  return new Date(sessionExpiry ? Math.min(own, sessionExpiry.getTime()) : own);
}

/**
 * At most how often a session's `lastActivityAt` is written. Shorter for a
 * short idle timeout, so the write never lags by more than a quarter of it.
 */
export const ACTIVITY_WRITE_INTERVAL_SECONDS = 60;

function activityWriteIntervalMs(
  realm: LoginSessionIdleSettings,
  rememberMe: boolean,
): number {
  const idle = loginSessionIdleTimeoutSeconds(realm, rememberMe);
  const seconds =
    idle > 0
      ? Math.min(ACTIVITY_WRITE_INTERVAL_SECONDS, Math.max(1, idle / 4))
      : ACTIVITY_WRITE_INTERVAL_SECONDS;
  return seconds * 1000;
}

/**
 * Whether a browser SSO session last used at `lastActivityAt` has gone idle
 * by `now`. `rememberMe` is the session's own flag.
 */
export function isIdleExpired(
  realm: LoginSessionIdleSettings,
  lastActivityAt: Date | null | undefined,
  now: Date = new Date(),
  rememberMe = false,
): boolean {
  const idle = loginSessionIdleTimeoutSeconds(realm, rememberMe);
  if (idle === 0 || !lastActivityAt) return false;
  return now.getTime() - lastActivityAt.getTime() > idle * 1000;
}

/**
 * The part of a `LoginSession` filter that leaves out sessions gone idle by
 * `now`: nothing when the idle timeout is off. For listings, counts and the
 * per-user cap, so an idle session is never shown or counted as active
 * between its end and the clean-up that deletes it.
 *
 * Where remembered sessions have an idle timeout of their own, each session
 * is judged by its own timeout. That filter is an `AND`, so it can be spread
 * next to a caller's own `OR`.
 */
export function notIdleWhere(
  realm: LoginSessionIdleSettings,
  now: Date = new Date(),
): Prisma.LoginSessionWhereInput {
  const usedWithin = (idle: number): Prisma.LoginSessionWhereInput =>
    idle > 0
      ? { lastActivityAt: { gte: new Date(now.getTime() - idle * 1000) } }
      : {};
  const normal = loginSessionIdleTimeoutSeconds(realm, false);
  const remembered = loginSessionIdleTimeoutSeconds(realm, true);
  if (remembered === normal) return usedWithin(normal);
  return {
    AND: [
      {
        OR: [
          { rememberMe: false, ...usedWithin(normal) },
          { rememberMe: true, ...usedWithin(remembered) },
        ],
      },
    ],
  };
}

/**
 * Whether using a session at `now` should be written to `lastActivityAt`:
 * only when the stored value is older than the write interval, so a busy
 * session costs one write a minute, not one per request.
 */
export function activityWriteDue(
  realm: LoginSessionIdleSettings,
  lastActivityAt: Date | null | undefined,
  now: Date = new Date(),
  rememberMe = false,
): boolean {
  if (!lastActivityAt) return true;
  return (
    now.getTime() - lastActivityAt.getTime() >=
    activityWriteIntervalMs(realm, rememberMe)
  );
}

/**
 * The oldest `lastActivityAt` a session written at `now` may have before the
 * conditional write skips it: another request already recorded the use.
 */
export function activityWriteThreshold(
  realm: LoginSessionIdleSettings,
  now: Date = new Date(),
  rememberMe = false,
): Date {
  return new Date(now.getTime() - activityWriteIntervalMs(realm, rememberMe));
}
