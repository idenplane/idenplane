-- The application's home page (Keycloak's "Home URL"), for the launch links
-- of the account console's "My applications" page. Null for every existing
-- client: nothing is listed there until an admin sets it.

-- AlterTable
ALTER TABLE "clients" ADD COLUMN "base_url" TEXT;
