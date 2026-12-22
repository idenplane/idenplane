-- Only scopes inserted here receive the mapper. Existing client assignments
-- and administrator-defined groups scopes stay as they are.
WITH created AS (
  INSERT INTO "client_scopes" ("id", "realm_id", "name", "description", "protocol", "built_in", "created_at", "updated_at")
  SELECT gen_random_uuid()::text, r."id", 'groups', 'Group membership',
         'openid-connect', true, now(), now()
  FROM "realms" r
  ON CONFLICT ("realm_id", "name") DO NOTHING
  RETURNING "id"
)
INSERT INTO "protocol_mappers" ("id", "client_scope_id", "name", "protocol", "mapper_type", "config", "created_at", "updated_at")
SELECT gen_random_uuid()::text, c."id", 'group membership', 'openid-connect',
       'oidc-group-membership-mapper',
       '{"claim.name": "groups", "full.path": "false", "access.token.claim": "true", "id.token.claim": "true", "userinfo.token.claim": "true"}'::jsonb,
       now(), now()
FROM created c;
