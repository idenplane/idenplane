-- LDAP federation: the linked entry's stable id (entryUUID, objectGUID...),
-- so a renamed DN or username keeps the same user.
ALTER TABLE "users" ADD COLUMN "federation_external_id" TEXT;

CREATE UNIQUE INDEX "users_federation_link_federation_external_id_key" ON "users"("federation_link", "federation_external_id");
