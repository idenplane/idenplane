-- LDAP sync: scheduled and changed-users sync, disabling users missing from
-- the directory, paged searches, mappers.

ALTER TABLE "user_federations"
    ADD COLUMN "remove_missing" TEXT NOT NULL DEFAULT 'ignore',
    ADD COLUMN "page_size" INTEGER NOT NULL DEFAULT 500,
    ADD COLUMN "last_sync_ok" BOOLEAN,
    ADD COLUMN "last_successful_sync_at" TIMESTAMP(3),
    ADD COLUMN "sync_started_at" TIMESTAMP(3);

-- WRITABLE was accepted but never written back to the directory; only
-- READ_ONLY is supported now. Nothing changes for these providers.
UPDATE "user_federations" SET "edit_mode" = 'READ_ONLY' WHERE "edit_mode" <> 'READ_ONLY';

-- A sync mode the scheduler does not know is "on demand", as before.
UPDATE "user_federations" SET "sync_mode" = 'on_demand'
WHERE "sync_mode" NOT IN ('on_demand', 'full', 'changed');

-- The attributes were hard-coded (mail, givenName, sn); they are now
-- attribute mappers. Existing providers get the same three, so their sync
-- and first-login import map exactly what they did before.
INSERT INTO "user_federation_mappers"
    ("id", "federation_id", "name", "mapper_type", "ldap_attribute", "user_attribute", "config", "created_at")
SELECT md5(f."id" || ':' || m."name")::uuid::text, f."id", m."name",
       'user-attribute-ldap-mapper', m."ldap", m."attr", '{}', CURRENT_TIMESTAMP
FROM "user_federations" f
CROSS JOIN (VALUES ('email', 'mail', 'email'),
                   ('first name', 'givenName', 'firstName'),
                   ('last name', 'sn', 'lastName')) AS m("name", "ldap", "attr")
WHERE NOT EXISTS (
    SELECT 1 FROM "user_federation_mappers" x
    WHERE x."federation_id" = f."id" AND x."name" = m."name"
);
