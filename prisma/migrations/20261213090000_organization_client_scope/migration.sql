-- The built-in `organization` client scope, with Keycloak's organization
-- membership mapper, for every realm that has no scope of that name yet.
-- It is assigned to no client: no token changes until an admin assigns it
-- to a client. New realms get it from the scope seed.
WITH created AS (
  INSERT INTO "client_scopes" ("id", "realm_id", "name", "description", "protocol", "built_in", "created_at", "updated_at")
  SELECT md5(random()::text || clock_timestamp()::text || r."id")::uuid::text,
         r."id",
         'organization',
         'Organization membership (the organization claim)',
         'openid-connect',
         true,
         now(),
         now()
  FROM "realms" r
  WHERE NOT EXISTS (
    SELECT 1 FROM "client_scopes" cs
    WHERE cs."realm_id" = r."id" AND cs."name" = 'organization'
  )
  RETURNING "id"
)
INSERT INTO "protocol_mappers" ("id", "client_scope_id", "name", "protocol", "mapper_type", "config", "created_at", "updated_at")
SELECT md5(random()::text || clock_timestamp()::text || c."id")::uuid::text,
       c."id",
       'organization',
       'openid-connect',
       'oidc-organization-membership-mapper',
       '{"claim.name": "organization", "access.token.claim": "true", "id.token.claim": "true", "userinfo.token.claim": "true", "addOrganizationId": "false", "addOrganizationAttributes": "false"}'::jsonb,
       now(),
       now()
FROM created c;
