-- Device authorization (RFC 8628): the verification page now signs the user
-- in through the hosted login, so an approval records how the user signed
-- in, for the tokens the device then gets (acr, amr, auth_time).

-- AlterTable
ALTER TABLE "device_codes" ADD COLUMN     "satisfied_acr" TEXT,
ADD COLUMN     "amr" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "auth_time" TIMESTAMP(3);
