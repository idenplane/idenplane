-- Breached-password check and per-IP lockout.
--
-- password_breach_check: refuse a new password found in the Pwned Passwords
--   corpus (k-anonymity range API). Off by default, as it calls an external
--   service.
-- password_breach_min_count: occurrences in the corpus from which a
--   password is refused (default 1).
-- ip_lockout_*: block sign-in from a client IP after ip_lockout_max_failures
--   failed sign-ins within ip_lockout_window seconds, for any usernames, for
--   ip_lockout_duration seconds. Part of brute-force protection.
--
-- A new default never changes an existing realm (realm-security-defaults.ts):
-- the realms that exist at the upgrade get the per-IP lockout off, and only
-- realms created afterwards get it on. An admin turns it on in the realm's
-- security settings.

-- AlterTable
ALTER TABLE "realms" ADD COLUMN "password_breach_check" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "password_breach_min_count" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "ip_lockout_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "ip_lockout_max_failures" INTEGER NOT NULL DEFAULT 50,
ADD COLUMN "ip_lockout_window" INTEGER NOT NULL DEFAULT 900,
ADD COLUMN "ip_lockout_duration" INTEGER NOT NULL DEFAULT 900;

-- New realms: on.
ALTER TABLE "realms" ALTER COLUMN "ip_lockout_enabled" SET DEFAULT true;

-- The per-IP count reads the failures of one IP in one realm by time.
-- CreateIndex
CREATE INDEX "login_failures_realm_id_ip_address_failed_at_idx" ON "login_failures"("realm_id", "ip_address", "failed_at");
