-- 0.24.0 follow-ups.
--
-- realms.org_admin_reauth_minutes: an organization owner or admin changes
--   the organization's SSO connection or MFA requirement in the portal only
--   within this many minutes of signing in. A new setting never changes an
--   existing realm: realms that exist at the upgrade get 0 (off), realms
--   created afterwards get 15.
-- admin_api_keys: a description, and what a rotation with a grace period
--   keeps (the previous secret's hash, accepted until a time).
-- secrets_reencrypt_jobs: the secrets re-encryption job's state, so every
--   instance reports the same job.

-- AlterTable
ALTER TABLE "realms" ADD COLUMN "org_admin_reauth_minutes" INTEGER NOT NULL DEFAULT 0;

-- New realms: 15 minutes.
ALTER TABLE "realms" ALTER COLUMN "org_admin_reauth_minutes" SET DEFAULT 15;

-- AlterTable
ALTER TABLE "admin_api_keys" ADD COLUMN "description" TEXT,
ADD COLUMN "previous_key_hash" TEXT,
ADD COLUMN "previous_key_expires_at" TIMESTAMP(3),
ADD COLUMN "rotated_at" TIMESTAMP(3),
ADD COLUMN "updated_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "secrets_reencrypt_jobs" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "state" JSONB NOT NULL,
    "heartbeat_at" TIMESTAMP(3) NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "secrets_reencrypt_jobs_pkey" PRIMARY KEY ("id")
);
