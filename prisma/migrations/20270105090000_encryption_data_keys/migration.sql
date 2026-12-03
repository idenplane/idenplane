-- Secrets at rest with an external KMS (SECRETS_KMS_PROVIDER): the data keys
-- that encrypt the secrets, each stored wrapped by the KMS key. Only the KMS
-- can unwrap them. Empty unless a KMS is configured; nothing to migrate.

-- CreateTable
CREATE TABLE "encryption_data_keys" (
    "id" TEXT NOT NULL,
    "key_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "kms_key_ref" TEXT NOT NULL,
    "wrapped_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "encryption_data_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "encryption_data_keys_provider_kms_key_ref_created_at_idx" ON "encryption_data_keys"("provider", "kms_key_ref", "created_at");
