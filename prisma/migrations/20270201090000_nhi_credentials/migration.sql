-- NHI JWT credentials: the public keys their assertions are signed with.
ALTER TABLE "nhi_credentials" ADD COLUMN "jwks" JSONB,
ADD COLUMN "jwks_uri" TEXT;

-- CreateTable
CREATE TABLE "nhi_assertion_jtis" (
    "id" TEXT NOT NULL,
    "nhi_identity_id" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "nhi_assertion_jtis_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "nhi_assertion_jtis_expires_at_idx" ON "nhi_assertion_jtis"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "nhi_assertion_jtis_nhi_identity_id_jti_key" ON "nhi_assertion_jtis"("nhi_identity_id", "jti");

-- AddForeignKey
ALTER TABLE "nhi_assertion_jtis" ADD CONSTRAINT "nhi_assertion_jtis_nhi_identity_id_fkey" FOREIGN KEY ("nhi_identity_id") REFERENCES "nhi_identities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
