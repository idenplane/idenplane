-- LDAP write-back: create, delete and rename directory entries (0.26.0).
-- Off for every provider until an admin turns it on.
ALTER TABLE "user_federations" ADD COLUMN "sync_registrations" BOOLEAN NOT NULL DEFAULT false;
