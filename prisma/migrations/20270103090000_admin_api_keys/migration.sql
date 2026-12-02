-- Scoped admin API keys: named keys for the admin API limited to a set of
-- permissions, some realms or all, an optional expiry and optional client IP
-- ranges. A new table only: the static ADMIN_API_KEY is not stored here and
-- keeps its full access, so nothing changes for an existing install.

-- CreateTable
CREATE TABLE "admin_api_keys" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "all_realms" BOOLEAN NOT NULL DEFAULT false,
    "realm_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowed_ips" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expires_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    "revoked_by" TEXT,

    CONSTRAINT "admin_api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "admin_api_keys_key_prefix_key" ON "admin_api_keys"("key_prefix");

-- CreateIndex
CREATE INDEX "admin_api_keys_created_at_idx" ON "admin_api_keys"("created_at");
