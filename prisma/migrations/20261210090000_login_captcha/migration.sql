-- CAPTCHA on sign-in and on the forgot-password page.
--
-- captcha_on_login: the hosted sign-in page asks for the realm's CAPTCHA
--   once the client IP or the account has captcha_login_after_failures
--   failed sign-ins (login_failures) within failure_reset_time seconds.
-- captcha_login_after_failures: that threshold (default 3).
-- captcha_on_reset_password: the hosted forgot-password page always asks
--   for the CAPTCHA.
--
-- Both use the provider and keys already configured for registration.
-- Existing realms get both off. A realm created through the admin API
-- afterwards gets captcha_on_login on when it is created with a complete
-- CAPTCHA provider configuration (RealmsService); the column default stays
-- false for every other path (seeds, imports of an export without it).

-- AlterTable
ALTER TABLE "realms" ADD COLUMN "captcha_on_login" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "captcha_login_after_failures" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN "captcha_on_reset_password" BOOLEAN NOT NULL DEFAULT false;
