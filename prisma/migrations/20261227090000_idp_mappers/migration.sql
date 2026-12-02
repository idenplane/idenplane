-- Identity provider mappers: what a sign-in through an identity provider
-- grants (a role, a group membership) or copies (an attribute), from the
-- claims or SAML attributes it sends. No provider has any until an admin
-- adds them, so nothing changes for existing realms.
CREATE TABLE "identity_provider_mappers" (
    "id" TEXT NOT NULL,
    "identity_provider_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mapper_type" TEXT NOT NULL,
    "sync_mode" TEXT NOT NULL DEFAULT 'FORCE',
    "claim" TEXT,
    "claim_value" TEXT,
    "target" TEXT NOT NULL,
    "target_client_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "identity_provider_mappers_pkey" PRIMARY KEY ("id")
);

-- What each mapper gave each user, so a FORCE mapper takes back only that.
CREATE TABLE "identity_provider_mapper_grants" (
    "id" TEXT NOT NULL,
    "mapper_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "identity_provider_mapper_grants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "identity_provider_mappers_identity_provider_id_name_key" ON "identity_provider_mappers"("identity_provider_id", "name");

CREATE UNIQUE INDEX "identity_provider_mapper_grants_mapper_id_user_id_target_id_key" ON "identity_provider_mapper_grants"("mapper_id", "user_id", "target_id");

CREATE INDEX "identity_provider_mapper_grants_user_id_target_id_idx" ON "identity_provider_mapper_grants"("user_id", "target_id");

ALTER TABLE "identity_provider_mappers" ADD CONSTRAINT "identity_provider_mappers_identity_provider_id_fkey" FOREIGN KEY ("identity_provider_id") REFERENCES "identity_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "identity_provider_mapper_grants" ADD CONSTRAINT "identity_provider_mapper_grants_mapper_id_fkey" FOREIGN KEY ("mapper_id") REFERENCES "identity_provider_mappers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "identity_provider_mapper_grants" ADD CONSTRAINT "identity_provider_mapper_grants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
