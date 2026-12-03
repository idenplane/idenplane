-- 0.26.0: NHI JWT credentials for workload tokens issued elsewhere
-- (Kubernetes projected service account tokens and the like).
--
-- nhi_credentials.jwt_subject: the `sub` the assertions carry when it is not
--   the identity's id. Null for every existing credential: they keep
--   requiring the identity's id.
-- nhi_credentials.jwt_max_assertion_lifetime: the latest `exp` accepted, in
--   seconds. Null for every existing credential: five minutes, as before.

-- AlterTable
ALTER TABLE "nhi_credentials" ADD COLUMN "jwt_subject" TEXT,
ADD COLUMN "jwt_max_assertion_lifetime" INTEGER;

-- CreateIndex
CREATE INDEX "nhi_credentials_realm_id_jwt_subject_idx" ON "nhi_credentials"("realm_id", "jwt_subject");
