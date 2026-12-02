-- Authorization policies at token issuance: a client can require the
-- realm's policies to permit (ENFORCING) or not deny (PERMISSIVE) a user
-- before it gets tokens for them. Off (DISABLED) for every existing client,
-- and for new ones until an admin turns it on.
CREATE TYPE "PolicyEnforcementMode" AS ENUM ('DISABLED', 'PERMISSIVE', 'ENFORCING');

ALTER TABLE "clients" ADD COLUMN "policy_enforcement_mode" "PolicyEnforcementMode" NOT NULL DEFAULT 'DISABLED';
