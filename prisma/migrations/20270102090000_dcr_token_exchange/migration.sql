-- Dynamic client registration (RFC 7591/7592) and token exchange (RFC 8693).
-- Registration is off for every realm (new and existing) until an admin
-- turns it on; no client may exchange tokens until an admin lists the
-- audiences it may exchange for.

-- AlterTable
ALTER TABLE "realms" ADD COLUMN     "client_registration_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "client_registration_open" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "client_registration_grant_types" TEXT[] DEFAULT ARRAY['authorization_code', 'refresh_token']::TEXT[],
ADD COLUMN     "client_registration_redirect_hosts" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "client_registration_scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "client_registration_auth_methods" TEXT[] DEFAULT ARRAY['private_key_jwt', 'client_secret_basic']::TEXT[];

-- AlterTable
ALTER TABLE "clients" ADD COLUMN     "token_exchange_audiences" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "dynamically_registered" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "registration_access_token_hash" TEXT,
ADD COLUMN     "registration_metadata" JSONB;

-- CreateTable
CREATE TABLE "client_initial_access_tokens" (
    "id" TEXT NOT NULL,
    "realm_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "max_uses" INTEGER NOT NULL,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_initial_access_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "client_initial_access_tokens_token_hash_key" ON "client_initial_access_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "client_initial_access_tokens_realm_id_idx" ON "client_initial_access_tokens"("realm_id");

-- CreateIndex
CREATE UNIQUE INDEX "clients_registration_access_token_hash_key" ON "clients"("registration_access_token_hash");

-- AddForeignKey
ALTER TABLE "client_initial_access_tokens" ADD CONSTRAINT "client_initial_access_tokens_realm_id_fkey" FOREIGN KEY ("realm_id") REFERENCES "realms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
