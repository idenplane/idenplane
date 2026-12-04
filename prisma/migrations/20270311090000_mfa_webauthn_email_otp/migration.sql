-- WebAuthn and email codes as second factors (0.27.0).
-- Passkeys and security keys count as a second factor in realms created
-- from now on. Existing realms keep today's behaviour (a password sign-in
-- is not asked for a passkey) until an admin turns it on: the column is
-- added with false, then the default becomes true.
ALTER TABLE "realms" ADD COLUMN "webauthn_mfa_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "realms" ALTER COLUMN "webauthn_mfa_enabled" SET DEFAULT true;

-- Email one-time codes as a second factor: off for every realm.
ALTER TABLE "realms" ADD COLUMN "email_mfa_enabled" BOOLEAN NOT NULL DEFAULT false;
