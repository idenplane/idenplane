-- "Remember me" for browser SSO sessions.
--
-- Before, ticking "remember me" only gave the SSO cookie a 30-day Max-Age:
-- the session behind it still expired after refreshTokenLifespan, so the
-- cookie outlived the session. Two realm settings (Keycloak's names) now
-- give a remembered session its own lifetime and idle timeout:
--
-- sso_session_max_lifespan_remember_me: seconds a remembered session lives,
--   30 days by default. 0 turns remember-me off.
-- sso_session_idle_timeout_remember_me: seconds a remembered session may go
--   unused. 0 (the default) means the realm's sso_session_idle_timeout.
--
-- login_sessions.remember_me records whether a session is remembered.
-- Sessions that exist at the upgrade are not: they keep their expiry.

-- AlterTable
ALTER TABLE "realms" ADD COLUMN "sso_session_max_lifespan_remember_me" INTEGER NOT NULL DEFAULT 2592000,
ADD COLUMN "sso_session_idle_timeout_remember_me" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "login_sessions" ADD COLUMN "remember_me" BOOLEAN NOT NULL DEFAULT false;
