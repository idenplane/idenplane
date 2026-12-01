-- AlterEnum
ALTER TYPE "TokenEndpointAuthMethod" ADD VALUE 'private_key_jwt';

-- AlterTable
ALTER TABLE "clients" ADD COLUMN     "jwks" JSONB,
ADD COLUMN     "jwks_uri" TEXT;

-- CreateTable
CREATE TABLE "client_assertion_jtis" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_assertion_jtis_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "client_assertion_jtis_expires_at_idx" ON "client_assertion_jtis"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "client_assertion_jtis_client_id_jti_key" ON "client_assertion_jtis"("client_id", "jti");

-- AddForeignKey
ALTER TABLE "client_assertion_jtis" ADD CONSTRAINT "client_assertion_jtis_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
