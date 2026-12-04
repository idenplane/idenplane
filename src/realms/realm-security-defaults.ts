/**
 * Security-relevant defaults for a NEW realm.
 *
 * Every path that creates a realm (admin API, realm import, the setup wizard,
 * the first-boot `master` seed) writes these values explicitly. The same
 * values are also the column defaults in prisma/schema.prisma, so a realm
 * inserted any other way gets them too. Keep the two in step:
 * realm-security-defaults.spec.ts reads the schema and fails when they drift.
 *
 * Existing realms are never changed by a new default. An upgrade only changes
 * the column default; the values stored on existing rows stay as they were.
 *
 * Brute-force protection: why these numbers
 * -----------------------------------------
 * A per-account lockout is a trade-off. It caps online password guessing,
 * but anyone who knows a username can also use it to keep that account
 * locked (a lockout denial of service). The defaults are chosen to keep both
 * sides small:
 *
 * - 10 failures (`maxLoginFailures`) inside 15 minutes (`failureResetTime`)
 *   lock the account. Ten is well under NIST SP 800-63B's limit of 100, and
 *   high enough that a user mistyping a password does not lock themselves out.
 * - The lock is temporary: 5 minutes (`lockoutDuration`). It ends by itself,
 *   so an attacker has to keep sending requests to keep a user out, and the
 *   user, an admin or the per-IP rate limits can see that happening.
 * - The lockout is progressive. The failures stay counted for the whole
 *   15-minute window, so a wrong password right after the lock ends locks the
 *   account again at once. After the first 10 guesses an attacker gets about
 *   one guess per 5 minutes per account (about 300 a day), not 10.
 * - There is no permanent lockout (`permanentLockoutAfter = 0`). Permanent
 *   lockout disables the account, which hands an attacker a way to switch off
 *   any account (including an administrator's) for good. It stays available
 *   as an opt-in.
 * - While an account is locked the password is not checked at all, and the
 *   response is the same whether the password was right or wrong, so a locked
 *   account cannot be used to test passwords.
 *
 * The per-account lockout does nothing against password spraying: one
 * client trying a common password against many usernames, a few guesses
 * each. The per-IP lockout counts the failures of one client IP across all
 * usernames, unknown ones included:
 *
 * - 50 failures (`ipLockoutMaxFailures`) within 15 minutes
 *   (`ipLockoutWindow`) block sign-in from that IP for 15 minutes
 *   (`ipLockoutDuration`). Fifty is far above what the users behind one
 *   office NAT mistype in a quarter of an hour, and far below a spraying
 *   run. No account is locked, so it cannot be used to lock a user out
 *   from elsewhere.
 * - The cost is that everyone behind the blocked IP is refused for the
 *   duration, which is why it is a separate switch (`ipLockoutEnabled`).
 */
export const REALM_BRUTE_FORCE_DEFAULTS = {
  bruteForceEnabled: true,
  maxLoginFailures: 10,
  lockoutDuration: 300,
  failureResetTime: 900,
  permanentLockoutAfter: 0,
  ipLockoutEnabled: true,
  ipLockoutMaxFailures: 50,
  ipLockoutWindow: 900,
  ipLockoutDuration: 900,
} as const;

/**
 * Audit events. Recording sign-in and admin events is what lets an operator
 * see an attack (and a lockout) at all; retention is bounded by
 * `loginEventRetentionDays` (30) and `adminEventRetentionDays` (90).
 */
export const REALM_EVENT_DEFAULTS = {
  eventsEnabled: true,
  adminEventsEnabled: true,
} as const;

/**
 * Scheduled signing key rotation (signing-key-schedule.ts). A new realm gets
 * a new signing key every 90 days, published a day before it signs; the
 * key it replaces stays published until every token it signed has expired
 * (`signingKeyRetainDays` 0 = computed from the realm's lifetimes). A
 * client that follows the JWKS by `kid`, as OpenID Connect requires, sees
 * nothing of it; a leaked key stops being useful within one period. Realms
 * that existed before keep rotating by hand (the migration adds 0).
 */
export const REALM_KEY_ROTATION_DEFAULTS = {
  signingKeyRotationDays: 90,
} as const;

/**
 * Second factors. A user's passkeys and security keys count as a second
 * factor after the password: a user who registered one is asked for it,
 * and it satisfies required MFA. Realms that existed before 0.27.0 keep it
 * off (the migration adds false). Email codes (`emailMfaEnabled`) are not a
 * security default: they are off for every realm.
 */
export const REALM_MFA_DEFAULTS = {
  webAuthnMfaEnabled: true,
} as const;

/** All security defaults a new realm is created with. */
export const NEW_REALM_SECURITY_DEFAULTS = {
  ...REALM_BRUTE_FORCE_DEFAULTS,
  ...REALM_EVENT_DEFAULTS,
  ...REALM_KEY_ROTATION_DEFAULTS,
  ...REALM_MFA_DEFAULTS,
} as const;
