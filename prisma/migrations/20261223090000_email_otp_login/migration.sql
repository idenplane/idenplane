-- Passwordless sign-in on the hosted login page: "Email me a code" is
-- offered when this is on ("Email me a sign-in link" follows
-- magic_link_enabled). Off for every realm until an admin turns it on.
ALTER TABLE "realms" ADD COLUMN "email_otp_login_enabled" BOOLEAN NOT NULL DEFAULT false;
